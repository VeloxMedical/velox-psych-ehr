/* Address lookup through Azure Maps (covered by Microsoft's HIPAA BAA). The browser never talks to Azure
   Maps: the server forwards only the typed street text (no names), signed in with the app's managed
   identity, so there is no key to leak. Off (free text only) until MAPS_CLIENT_ID is set. */
import { DefaultAzureCredential } from '@azure/identity';
import { cfg } from './config.js';

export type AddrHit = { line1: string; city: string; state: string; zip: string; label: string };
let cred: DefaultAzureCredential | null = null;
const simulate = () => !cfg.MAPS_CLIENT_ID && cfg.NODE_ENV !== 'production';
export const addressLookupOn = () => !!cfg.MAPS_CLIENT_ID || simulate();

const SAMPLE: AddrHit[] = [
  { line1: '13625 Beechnut St', city: 'Houston', state: 'TX', zip: '77083', label: '13625 Beechnut St, Houston, TX 77083' },
  { line1: '1200 Main St', city: 'Houston', state: 'TX', zip: '77002', label: '1200 Main St, Houston, TX 77002' },
  { line1: '1200 McKinney St', city: 'Houston', state: 'TX', zip: '77010', label: '1200 McKinney St, Houston, TX 77010' },
  { line1: '9722 Gaston Rd', city: 'Katy', state: 'TX', zip: '77494', label: '9722 Gaston Rd, Katy, TX 77494' },
];

export async function suggestAddresses(q: string): Promise<AddrHit[]> {
  const text = q.replace(/[^\w\s#.,'-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (text.length < 4 || !/\d/.test(text)) return [];
  if (simulate()) { const t = text.toLowerCase(); return SAMPLE.filter((s) => s.label.toLowerCase().includes(t.split(' ')[0]) || s.label.toLowerCase().startsWith(t.slice(0, 4))); }
  if (!cfg.MAPS_CLIENT_ID) return [];
  cred ??= new DefaultAzureCredential();
  const tok = await cred.getToken('https://atlas.microsoft.com/.default');
  // Houston-area bias; US only; street addresses only
  const url = `https://atlas.microsoft.com/search/address/json?api-version=1.0&typeahead=true&limit=6&countrySet=US&language=en-US&lat=29.70&lon=-95.55&query=${encodeURIComponent(text)}`;
  const r = await fetch(url, { headers: { Authorization: `Bearer ${tok!.token}`, 'x-ms-client-id': cfg.MAPS_CLIENT_ID }, signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error(`Azure Maps ${r.status}`);
  const j: any = await r.json();
  const out: AddrHit[] = [];
  for (const x of j.results ?? []) {
    const a = x.address ?? {};
    if (!a.streetName || !['Point Address', 'Address Range'].includes(x.type)) continue;
    const line1 = [a.streetNumber, a.streetName].filter(Boolean).join(' ');
    const hit = { line1, city: a.municipality ?? '', state: (a.countrySubdivisionCode ?? a.countrySubdivision ?? '').slice(0, 2).toUpperCase(), zip: String(a.postalCode ?? '').slice(0, 5), label: a.freeformAddress ?? '' };
    if (!out.some((o) => o.label === hit.label)) out.push(hit);
  }
  return out;
}

/* a gentle per-session limit: 60 lookups a minute */
const hits = new Map<string, number[]>();
export function lookupAllowed(who: string) {
  const now = Date.now(), L = (hits.get(who) ?? []).filter((t) => now - t < 60_000);
  if (L.length >= 60) return false;
  L.push(now); hits.set(who, L); if (hits.size > 5000) hits.clear();
  return true;
}
