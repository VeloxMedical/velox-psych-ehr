/**
 * TherapyNotes patient-list import.
 *
 * TherapyNotes exports its patient list (Patients → Export to Excel) with the columns in
 * its import template: Last Name, First Name, …, Payer, Insured's ID, …, Clinicians,
 * Comments. This module reads that file (.xlsx or .csv), maps each row to a PEHR patient
 * and reports what would happen, so nothing is saved until an administrator confirms.
 * Details PEHR has no form field for go into patients.ext and show read-only on the chart.
 */
import ExcelJS from 'exceljs';
import { Readable } from 'node:stream';
import { PAYERS, LANGS, US_STATES, composeAddr, today } from '../../shared/psych.js';
import { HttpError, type Db } from './db.js';

export const SOURCE = 'TherapyNotes';
export const MAX_ROWS = 5000;
const norm = (s: unknown) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** TherapyNotes heading → key used here. Headings are matched without case, spaces or punctuation. */
const COLS: Record<string, string> = {
  lastname: 'last', firstname: 'first', middlename: 'middle', suffix: 'suffix', preferredname: 'preferred', pronouns: 'pronouns', dob: 'dob', dateofbirth: 'dob',
  addressline1: 'addr1', addressline2: 'addr2', city: 'city', state: 'state', postalcode: 'zip', zip: 'zip', zipcode: 'zip', country: 'country', email: 'email',
  preferredphone: 'prefPhone', homenumber: 'home', homemessages: 'homeMsg', mobilenumber: 'mobile', mobilemessages: 'mobileMsg', worknumber: 'work', workmessages: 'workMsg',
  othernumber: 'other', othermessages: 'otherMsg', administrativesex: 'sex', sex: 'sex', maritalstatus: 'marital', employmentstatus: 'employment',
  lastappt: 'lastAppt', nextappt: 'nextAppt', nextapptwith: 'nextApptWith', relationshiptoinsured: 'relToInsured',
  payer: 'payer1', insuredsid: 'id1', secondarypayer: 'payer2', secondaryinsuredsid: 'id2', tertiarypayer: 'payer3', tertiaryinsuredsid: 'id3', quaternarypayer: 'payer4', quaternaryinsuredsid: 'id4',
  clinicians: 'clinicians', genderidentity: 'genderIdentity', sexualorientation: 'sexualOrientation', race: 'race', ethnicity: 'ethnicity', languages: 'languages', language: 'languages',
  religiousaffiliation: 'religion', textmessages: 'textMessages', comments: 'comments',
};
const REQUIRED = [['last', 'Last Name'], ['first', 'First Name'], ['dob', 'DOB']] as const;

type Raw = Record<string, unknown>;
export type Clinician = { id: string; name: string; role: string };
export type Mapped = {
  unknownClinicians: string[];
  row: number; status: 'ready' | 'duplicate' | 'error'; problems: string[]; warnings: string[]; dupOf?: string;
  data: { first: string; last: string; dob: string; sex: string; pron: string; phone: string; email: string; addr: string; addrParts: any; lang: string; payer: string; member: string; prescriber: string | null; therapist: string | null; ext: Record<string, unknown> };
  view: { name: string; dob: string; payer: string; member: string; phone: string; addr: string; prescriber: string; therapist: string };
};

/* ---------- reading the file ---------- */
function cellText(v: any): string {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if ('result' in v) return cellText(v.result);
    if (Array.isArray(v.richText)) return v.richText.map((r: any) => r.text).join('');
    if ('text' in v) return cellText(v.text);
    if ('hyperlink' in v) return String(v.hyperlink).replace(/^mailto:/i, '');
    return '';
  }
  return String(v).trim();
}

export async function readRows(buf: Buffer, fileName: string): Promise<{ headings: string[]; rows: { row: number; v: Raw }[] }> {
  const wb = new ExcelJS.Workbook();
  const csv = /\.csv$/i.test(fileName);
  try {
    if (csv) await wb.csv.read(Readable.from(buf), { parserOptions: { trim: true } } as any);
    else await wb.xlsx.load(buf as any);
  } catch { throw new HttpError(400, csv ? 'This CSV file could not be read.' : 'This file could not be read as an Excel workbook (.xlsx). In Excel, use File → Save As → Excel Workbook, or save as CSV.'); }
  const ws = wb.worksheets.find((w) => w.rowCount > 0);
  if (!ws) throw new HttpError(400, 'The file has no rows.');
  const head: string[] = [];
  ws.getRow(1).eachCell({ includeEmpty: true }, (c, i) => { head[i] = cellText(c.value); });
  const keys = head.map((h) => COLS[norm(h)] || '');
  const missing = REQUIRED.filter(([k]) => !keys.includes(k)).map(([, l]) => l);
  if (missing.length) throw new HttpError(400, `This doesn't look like a TherapyNotes patient list. Missing column${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}. Export it from TherapyNotes with Patients → Export to Excel.`);
  const rows: { row: number; v: Raw }[] = [];
  ws.eachRow({ includeEmpty: false }, (r, n) => {
    if (n === 1) return;
    const v: Raw = {};
    r.eachCell({ includeEmpty: false }, (c, i) => { const k = keys[i]; if (k) v[k] = c.value instanceof Date ? c.value : cellText(c.value); });
    if (Object.values(v).some((x) => x instanceof Date || String(x ?? '').trim())) rows.push({ row: n, v });
  });
  if (rows.length > MAX_ROWS) throw new HttpError(400, `The file has ${rows.length} patients; import at most ${MAX_ROWS} at a time (split the active and inactive lists).`);
  return { headings: head.filter(Boolean), rows };
}

/* ---------- field rules ---------- */
const STATE_NAMES: Record<string, string> = { alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO', connecticut: 'CT', delaware: 'DE', districtofcolumbia: 'DC', florida: 'FL', georgia: 'GA', hawaii: 'HI', idaho: 'ID', illinois: 'IL', indiana: 'IN', iowa: 'IA', kansas: 'KS', kentucky: 'KY', louisiana: 'LA', maine: 'ME', maryland: 'MD', massachusetts: 'MA', michigan: 'MI', minnesota: 'MN', mississippi: 'MS', missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV', newhampshire: 'NH', newjersey: 'NJ', newmexico: 'NM', newyork: 'NY', northcarolina: 'NC', northdakota: 'ND', ohio: 'OH', oklahoma: 'OK', oregon: 'OR', pennsylvania: 'PA', rhodeisland: 'RI', southcarolina: 'SC', southdakota: 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT', vermont: 'VT', virginia: 'VA', washington: 'WA', westvirginia: 'WV', wisconsin: 'WI', wyoming: 'WY', puertorico: 'PR' };
export const stateCode = (s: string) => { const t = s.trim(); if (!t) return ''; const u = t.toUpperCase().replace(/\./g, ''); return US_STATES.includes(u) ? u : STATE_NAMES[norm(t)] || ''; };

/** Dates as Excel dates, YYYY-MM-DD, M/D/YYYY or M/D/YY. */
export function parseDate(v: unknown): string {
  if (v instanceof Date && !isNaN(+v)) return v.toISOString().slice(0, 10);
  const s = String(v ?? '').trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  let y: number, mo: number, d: number;
  if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else if ((m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})\b/))) {
    mo = +m[1]; d = +m[2]; y = +m[3];
    if (m[3].length === 2) { const cur = +today().slice(2, 4); y += y > cur ? 1900 : 2000; }
  } else if (/^\d{5}(\.\d+)?$/.test(s)) { // an Excel serial number that arrived as text
    return new Date(Date.UTC(1899, 11, 30) + Math.floor(+s) * 86400000).toISOString().slice(0, 10);
  } else return '';
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d ? dt.toISOString().slice(0, 10) : '';
}

export function phoneOf(s: string): string {
  let d = String(s ?? '').replace(/\D/g, '');
  if (d.length === 11 && d[0] === '1') d = d.slice(1);
  if (d.length === 10) return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
  return '';
}

/** TherapyNotes payer names → PEHR's payer list. Unknown names return ''. */
export function payerOf(name: string): string {
  const n = name.toLowerCase();
  if (!n.trim()) return '';
  if (/self.?pay|private pay|cash|none/.test(n)) return 'Self-pay';
  if (/superior/.test(n)) return 'Superior HealthPlan (Medicaid)';
  if (/medicaid|tmhp|chip/.test(n)) return 'Texas Medicaid (TMHP)';
  if (/medicare|novitas/.test(n)) return 'Medicare (Novitas)';
  if (/bcbs|blue ?cross|blue ?shield|anthem/.test(n)) return 'BCBS of Texas';
  if (/aetna/.test(n)) return 'Aetna';
  if (/united|uhc|optum|umr/.test(n)) return 'UnitedHealthcare';
  if (/cigna|evernorth/.test(n)) return 'Cigna';
  return PAYERS.find((p) => norm(p) === norm(name)) || '';
}

const UNIT_RE = /^(.*?)[,\s]+((?:apt|apartment|ste|suite|unit|bldg|building|rm|room|fl|floor|lot|trlr|spc|space)\.?\s*#?\s*[\w-]+|#\s*[\w-]+)$/i;
export function splitStreet(line: string): { line1: string; unit: string } {
  const s = line.trim().replace(/\s+/g, ' ');
  const m = s.match(UNIT_RE);
  return m && m[1].trim() ? { line1: m[1].trim().replace(/,$/, ''), unit: m[2].trim() } : { line1: s, unit: '' };
}

const CRED = /\b(md|do|np|aprn|pmhnp|bc|fnp|lcsw|lpc|lmft|lmsw|phd|psyd|lcdc|ncc|associate|intern|dr|mr|mrs|ms)\b\.?/gi;
const nameTokens = (s: string) => s.replace(CRED, ' ').toLowerCase().split(/[^a-z'-]+/).filter((t) => t.length > 1);
/** Names in the Clinicians column ("Jane Smith, LPC; Amara Okafor, MD" or "Smith, Jane") → active PEHR users. */
export const nameKey = (s: string) => nameTokens(s).join(' ');
export function matchClinicians(cell: string, users: Clinician[], map: Record<string, string> = {}): { found: Clinician[]; unknown: string[] } {
  const found: Clinician[] = [], unknown: string[] = [];
  const hit = (s: string) => { const t = nameTokens(s); if (t.length < 2) return null; const m = map[t.join(' ')]; if (m) return users.find((u) => u.id === m) || null; return users.find((u) => { const ut = nameTokens(u.name); return t.every((x) => ut.includes(x)); }) || null; };
  for (const chunk of cell.split(/[;\n|]+/).map((x) => x.trim()).filter(Boolean)) {
    const whole = hit(chunk);
    const parts = chunk.split(',').map((x) => x.trim()).filter((x) => nameTokens(x).length);
    const each = parts.map((p) => [p, hit(p)] as const);
    const list = whole && !each.some(([, u]) => u) ? [[chunk, whole] as const] : each.length ? each : [[chunk, whole] as const];
    for (const [label, u] of list) { if (u) { if (!found.includes(u)) found.push(u); } else if (nameTokens(label).length >= 2 || (!whole && label === chunk)) unknown.push(label); }
  }
  return { found, unknown };
}

const s = (v: unknown, n = 200) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? '').trim()).slice(0, n);
const clean = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== '' && v != null && !(Array.isArray(v) && !v.length) && !(typeof v === 'object' && !Array.isArray(v) && !Object.keys(v as object).length)));

/** One TherapyNotes row → a PEHR patient, with problems (row can't be imported) and warnings (imported, but check). */
export function mapRow(row: number, v: Raw, clinicians: Clinician[], map: Record<string, string> = {}): Mapped {
  const problems: string[] = [], warnings: string[] = [];
  const first = s(v.first, 60), last = s(v.last, 60);
  if (!first) problems.push('First name is missing');
  if (!last) problems.push('Last name is missing');
  const dob = parseDate(v.dob);
  if (!s(v.dob)) problems.push('Date of birth is missing');
  else if (!dob || dob > today() || dob < '1900-01-01') problems.push(`Date of birth “${s(v.dob, 30)}” is not a valid date`);

  const sx = norm(v.sex);
  const sex = ['f', 'female'].includes(sx) ? 'Female' : ['m', 'male'].includes(sx) ? 'Male' : !sx || sx === 'unknown' || sx === 'u' ? 'Unknown' : 'Other';

  /* phones: the preferred one becomes the chart phone; all are kept */
  const phones: Record<string, string> = {};
  for (const k of ['mobile', 'home', 'work', 'other']) { const raw = s(v[k], 40); if (raw) { const p = phoneOf(raw); if (p) phones[k] = p; else warnings.push(`${k[0].toUpperCase() + k.slice(1)} number “${raw}” isn't a 10-digit US number; left off`); } }
  const pref = s(v.prefPhone, 40), prefKey = ['mobile', 'home', 'work', 'other'].find((k) => norm(pref).startsWith(k) || (k === 'mobile' && /cell/i.test(pref)));
  const phone = (prefKey && phones[prefKey]) || phoneOf(pref) || phones.mobile || phones.home || phones.work || phones.other || '';

  let email = s(v.email, 120).replace(/^mailto:/i, '');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { warnings.push(`Email “${email}” isn't valid; left off`); email = ''; }

  /* address: street + unit split, C/O and other lines kept as line 2 */
  const country = s(v.country, 60), foreign = country && !/^(us|usa|united states|united states of america|u\.s\.a?\.?)$/i.test(country);
  const street = splitStreet(s(v.addr1, 120)), st = stateCode(s(v.state, 40));
  let zip = s(v.zip, 12).replace(/[^\d]/g, '');
  if (zip.length && zip.length < 5) zip = zip.padStart(5, '0');
  if (zip.length === 9) zip = zip.slice(0, 5) + '-' + zip.slice(5);
  else if (zip.length !== 5) zip = '';
  let addr = '', addrParts: any = null;
  if (street.line1 || s(v.city)) {
    if (foreign) { addr = [s(v.addr1), s(v.addr2), s(v.city), s(v.state), s(v.zip), country].filter(Boolean).join(', ').slice(0, 200); warnings.push('Address is outside the US; kept as typed'); }
    else {
      addrParts = { line1: street.line1, unit: street.unit, line2: s(v.addr2, 120), city: s(v.city, 60), state: st, zip, verified: false };
      if (s(v.state) && !st) warnings.push(`State “${s(v.state, 30)}” isn't recognized`);
      if (s(v.zip) && !zip) warnings.push(`ZIP “${s(v.zip, 12)}” isn't a valid ZIP code`);
      if (!addrParts.line1 || !addrParts.city || !st || !zip) warnings.push('Address is incomplete; finish it in the chart');
      addr = composeAddr(addrParts).slice(0, 200);
    }
  }

  /* insurance */
  const asListed = s(v.payer1, 80);
  let payer = payerOf(asListed), member = s(v.id1, 60).replace(/\s+/g, '');
  if (member && !/^[\w-]+$/.test(member)) { const m2 = member.replace(/[^\w-]/g, ''); warnings.push(`Member ID “${member}” had characters PEHR doesn't allow; saved as ${m2 || '(blank)'}`); member = m2; }
  member = member.slice(0, 40);
  let idAsListed = '';
  if (asListed && !payer) { warnings.push(`Payer “${asListed}” isn't in PEHR's payer list; saved as Self-pay. Set the payer in the chart`); payer = 'Self-pay'; idAsListed = member; member = ''; }
  if (!payer) payer = 'Self-pay';
  if (payer !== 'Self-pay' && !member) { warnings.push(`${payer} has no member ID; saved as Self-pay`); payer = 'Self-pay'; }
  const otherCoverage = ([['2', 'Secondary'], ['3', 'Tertiary'], ['4', 'Quaternary']] as const).map(([n, rank]) => ({ rank, payer: s(v['payer' + n], 80), id: s(v['id' + n], 60) })).filter((x) => x.payer || x.id);

  /* care team */
  const cl = matchClinicians(s(v.clinicians, 400), clinicians, map);
  const prescriber = cl.found.find((u) => ['MD', 'NP'].includes(u.role)) || null;
  const therapist = cl.found.find((u) => u.role === 'THER') || cl.found.find((u) => ['MD', 'NP'].includes(u.role) && u !== prescriber) || null;
  if (cl.unknown.length) warnings.push(`Clinician${cl.unknown.length > 1 ? 's' : ''} not matched to an active PEHR prescriber or therapist: ${cl.unknown.join(', ')}. Match below, or leave blank`);

  const langs = s(v.languages, 120), firstLang = langs.split(/[,;/]/)[0].trim();
  const lang = LANGS.find((l) => l.toLowerCase() === firstLang.toLowerCase()) || (firstLang ? 'Other' : 'English');

  const ext = clean({
    middleName: s(v.middle, 60), suffix: s(v.suffix, 20), preferredName: s(v.preferred, 60),
    phones: clean({ home: phones.home, homeMsg: s(v.homeMsg, 40), mobile: phones.mobile, mobileMsg: s(v.mobileMsg, 40), work: phones.work, workMsg: s(v.workMsg, 40), other: phones.other, otherMsg: s(v.otherMsg, 40), preferred: pref }),
    textMessages: s(v.textMessages, 40), maritalStatus: s(v.marital, 40), employmentStatus: s(v.employment, 60),
    relationshipToInsured: s(v.relToInsured, 40), payerAsListed: asListed && asListed !== payer ? asListed : '', insuredIdAsListed: idAsListed, otherCoverage,
    genderIdentity: s(v.genderIdentity, 80), sexualOrientation: s(v.sexualOrientation, 80), race: s(v.race, 120), ethnicity: s(v.ethnicity, 120), languages: langs, religion: s(v.religion, 80),
    clinicians: s(v.clinicians, 400), lastAppt: s(v.lastAppt, 40), nextAppt: s(v.nextAppt, 40), nextApptWith: s(v.nextApptWith, 120), country: foreign ? country : '',
    comments: s(v.comments, 4000),
  });
  if (ext.nextAppt) warnings.push(`Next appointment ${ext.nextAppt} isn't booked; add it to the schedule`);

  return {
    row, status: problems.length ? 'error' : 'ready', problems, warnings, unknownClinicians: cl.unknown,
    data: { first, last, dob, sex, pron: s(v.pronouns, 30), phone, email, addr, addrParts, lang, payer, member, prescriber: prescriber?.id ?? null, therapist: therapist?.id ?? null, ext },
    view: { name: `${last}, ${first}`.replace(/^, |, $/g, ''), dob, payer, member, phone, addr, prescriber: prescriber?.name ?? '', therapist: therapist?.name ?? '' },
  };
}

/** Read and map a whole file, flagging patients already in PEHR and repeats within the file. */
export async function analyze(db: Db, buf: Buffer, fileName: string, map: Record<string, string> = {}) {
  const { rows } = await readRows(buf, fileName);
  const clinicians = (await db.query("SELECT id, name, role FROM users WHERE active AND role IN ('MD','NP','THER')")).rows as Clinician[];
  const mapped = rows.map((r) => mapRow(r.row, r.v, clinicians, map));
  const ok = mapped.filter((m) => m.status !== 'error');
  const existing = ok.length ? (await db.query(
    `SELECT lower(first_name) f, lower(last_name) l, to_char(dob,'YYYY-MM-DD') d, mrn FROM patients
      WHERE (lower(first_name), lower(last_name), dob) IN (SELECT * FROM unnest($1::text[], $2::text[], $3::date[]))`,
    [ok.map((m) => m.data.first.toLowerCase()), ok.map((m) => m.data.last.toLowerCase()), ok.map((m) => m.data.dob)])).rows : [];
  const inPehr = new Map(existing.map((e) => [`${e.f}|${e.l}|${e.d}`, e.mrn]));
  const seen = new Map<string, number>();
  for (const m of ok) {
    const k = `${m.data.first.toLowerCase()}|${m.data.last.toLowerCase()}|${m.data.dob}`;
    if (inPehr.has(k)) { m.status = 'duplicate'; m.dupOf = `Already in PEHR (MRN ${inPehr.get(k)})`; }
    else if (seen.has(k)) { m.status = 'duplicate'; m.dupOf = `Same name and date of birth as row ${seen.get(k)}`; }
    else seen.set(k, m.row);
  }
  const unknown = new Map<string, { name: string; rows: number }>();
  for (const m of mapped) for (const n of m.unknownClinicians) { const k = nameKey(n), e = unknown.get(k); if (e) e.rows++; else unknown.set(k, { name: n, rows: 1 }); }
  return { mapped, clinicians, unknown: [...unknown.entries()].map(([key, v]) => ({ key, ...v })) };
}
