import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { BlobServiceClient, ContainerClient } from '@azure/storage-blob';
import { DefaultAzureCredential } from '@azure/identity';
import type pg from 'pg';
import { cfg } from './config.js';
import { HttpError } from './db.js';

/** PHI files (consent signatures, insurance cards, documents). Azure: private container reached with the app's managed identity. */
interface Driver { put(key: string, buf: Buffer, type: string): Promise<void>; get(key: string): Promise<Buffer>; del(key: string): Promise<void> }

let container: ContainerClient | null = null;
const azure: Driver = {
  async put(key, buf, type) {
    container ??= await openContainer();
    await container.getBlockBlobClient(key).uploadData(buf, { blobHTTPHeaders: { blobContentType: type } });
  },
  async get(key) {
    container ??= await openContainer();
    return container.getBlockBlobClient(key).downloadToBuffer();
  },
  async del(key) {
    container ??= await openContainer();
    await container.getBlockBlobClient(key).deleteIfExists({ deleteSnapshots: 'include' });
  },
};
async function openContainer() {
  const svc = cfg.STORAGE_CONNECTION_STRING
    ? BlobServiceClient.fromConnectionString(cfg.STORAGE_CONNECTION_STRING)
    : new BlobServiceClient(cfg.STORAGE_ACCOUNT_URL!, new DefaultAzureCredential());
  const c = svc.getContainerClient(cfg.STORAGE_CONTAINER);
  if (cfg.STORAGE_CONNECTION_STRING) await c.createIfNotExists();
  return c;
}
const localDir = resolve(cfg.LOCAL_FILE_DIR);
const local: Driver = {
  async put(key, buf) { await mkdir(localDir, { recursive: true }); await writeFile(join(localDir, key.replace(/\//g, '_')), buf); },
  async get(key) { return readFile(join(localDir, key.replace(/\//g, '_'))); },
  async del(key) { await rm(join(localDir, key.replace(/\//g, '_')), { force: true }); },
};
const driver = cfg.STORAGE_DRIVER === 'azure' ? azure : local;

const TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };
const MAX = 4 * 1024 * 1024;

/** Store a data: URL image and register it. Returns the file id. */
export async function saveDataUrl(c: pg.PoolClient, patientId: string, kind: 'card' | 'signature' | 'document', dataUrl: string, userId: string | null, meta: { title?: string; category?: string; docDate?: string } = {}) {
  const m = /^data:(image\/(?:jpeg|png|webp)|application\/pdf);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
  if (!m || (m[1] === 'application/pdf' && kind !== 'document')) throw new HttpError(400, kind === 'document' ? 'Documents must be PDF, JPEG, PNG or WebP' : 'Images must be JPEG, PNG or WebP');
  const buf = Buffer.from(m[2], 'base64');
  const max = kind === 'document' ? 10 * 1024 * 1024 : MAX;
  if (buf.length > max) throw new HttpError(413, `File is larger than ${max / 1024 / 1024} MB`);
  if (!sniff(buf, m[1])) throw new HttpError(400, 'File content does not match its image type');
  const id = randomUUID();
  const key = `${patientId}/${kind}/${id}.${TYPES[m[1]]}`;
  await driver.put(key, buf, m[1]);
  await c.query('INSERT INTO files(id,patient_id,kind,blob_key,content_type,size,sha256,created_by,title,category,doc_date) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
    [id, patientId, kind, key, m[1], buf.length, createHash('sha256').update(buf).digest('hex'), userId, meta.title ?? null, meta.category ?? null, meta.docDate || null]);
  return id;
}
export async function readFileById(c: pg.Pool | pg.PoolClient, id: string) {
  const r = await c.query('SELECT patient_id, blob_key, content_type FROM files WHERE id = $1', [id]);
  if (!r.rowCount) throw new HttpError(404, 'File not found');
  return { patientId: r.rows[0].patient_id as string, type: r.rows[0].content_type as string, body: await driver.get(r.rows[0].blob_key) };
}
function sniff(b: Buffer, type: string) {
  if (type === 'image/jpeg') return b[0] === 0xff && b[1] === 0xd8;
  if (type === 'image/png') return b.subarray(0, 4).toString('hex') === '89504e47';
  if (type === 'application/pdf') return b.subarray(0, 5).toString() === '%PDF-';
  return b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP';
}

/** Removes stored files (used only by the demo purge). Failures are logged by the caller, not fatal. */
export async function deleteBlobs(keys: string[]) {
  const failed: string[] = [];
  for (const k of keys) { try { await driver.del(k); } catch { failed.push(k); } }
  return failed;
}

/* Files received before there is a chart (referral attachments). */
export const DOC_TYPES = Object.keys(TYPES);
/** Validates a PDF or image and stores it under key. Returns its size and hash. */
export async function putDocument(key: string, buf: Buffer, type: string) {
  if (!TYPES[type]) throw new HttpError(400, 'Documents must be PDF, JPEG, PNG or WebP');
  if (buf.length > 10 * 1024 * 1024) throw new HttpError(413, 'Each document must be 10 MB or smaller');
  if (!sniff(buf, type)) throw new HttpError(400, "A document's content does not match its type");
  await driver.put(key, buf, type);
  return { size: buf.length, sha256: createHash('sha256').update(buf).digest('hex'), ext: TYPES[type] };
}
export const getBlob = (key: string) => driver.get(key);
/** Lists an already stored blob as a document on a chart. Returns the file id. */
export async function registerDocument(c: pg.PoolClient, patientId: string, f: { blobKey: string; type: string; size: number; sha256: string }, userId: string | null, meta: { title: string; category: string; docDate?: string }) {
  const id = randomUUID();
  await c.query('INSERT INTO files(id,patient_id,kind,blob_key,content_type,size,sha256,created_by,title,category,doc_date) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
    [id, patientId, 'document', f.blobKey, f.type, f.size, f.sha256, userId, meta.title, meta.category, meta.docDate || null]);
  return id;
}
