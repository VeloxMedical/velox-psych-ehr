/**
 * Stedi clearinghouse: real-time eligibility (270/271), professional claims (837P), 277CA claim
 * acknowledgments, 835 ERAs and real-time claim status (276/277).
 *
 * STEDI_MODE
 *   simulate    built-in simulated payer responses. Used on staging, in training and in tests. Never production.
 *   test        Stedi with a TEST API key (Stedi mock responses).
 *   production  live payers.
 *
 * Endpoints used (confirm against Stedi's API reference before go-live; all are listed in the README):
 *   POST {STEDI_BASE_URL}/2026-06-01/eligibility-check                                   eligibility (JSON)
 *   POST {STEDI_CLAIMS_URL}/2025-03-07/professional-claim-submissions                      837P (CMS-1500 JSON)
 *   POST {STEDI_BASE_URL}/2024-04-01/change/medicalnetwork/claimstatus/v2                 276/277
 *   GET  {STEDI_BASE_URL}/2024-04-01/change/medicalnetwork/reports/v2/{transactionId}/277  277CA report
 *   GET  {STEDI_BASE_URL}/2024-04-01/change/medicalnetwork/reports/v2/{transactionId}/835  835 report
 *   GET  https://core.us.stedi.com/2023-08-01/polling/transactions?startDateTime=…          catch-up polling
 * Webhooks: Stedi "transaction processed" events → POST /api/stedi/webhook (shared secret header).
 */
import { createHash, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { cfg } from './config.js';
import { HttpError } from './db.js';
import type { Db } from './db.js';
import { DEFAULT_PAYER_MAP, PAYERS, payerKind, FEES, r2, today, addDays } from '../../shared/psych.js';

export type StediSettings = {
  name: string; npi: string; taxonomy: string; ein: string; phone: string;
  addr: { line1: string; city: string; state: string; zip: string };
  autoPost: boolean; payers: Record<string, { id: string; claims: string; era: string }>; fees: Record<string, number>;
};
export const DEFAULT_STEDI: StediSettings = {
  name: 'Velox Psychiatric Management, LLC', npi: '', taxonomy: '261QM0801X', ein: '88-3223635', phone: '8328020033',
  addr: { line1: '13625 Beechnut St, Suite C', city: 'Houston', state: 'TX', zip: '77083' }, autoPost: true, payers: DEFAULT_PAYER_MAP, fees: FEES,
};
export async function stediSettings(c: Db): Promise<StediSettings> {
  const r = await c.query("SELECT value FROM settings WHERE key = 'stedi'");
  const v = r.rows[0]?.value ?? {};
  return { ...DEFAULT_STEDI, ...v, addr: { ...DEFAULT_STEDI.addr, ...(v.addr ?? {}) }, payers: { ...DEFAULT_STEDI.payers, ...(v.payers ?? {}) }, fees: { ...FEES, ...(v.fees ?? {}) } };
}
export const simulated = () => cfg.STEDI_MODE === 'simulate';
const hash = (s: string) => { let h = 0; for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h; };
const upper = (s: string) => String(s || '').toUpperCase();

async function stediFetch(url: string, init: { method: string; body?: unknown; idem?: string }) {
  if (!cfg.STEDI_API_KEY) throw new HttpError(503, 'The Stedi API key is not configured on this server yet (Key Vault secret stedi-api-key).');
  const headers: Record<string, string> = { Authorization: `Key ${cfg.STEDI_API_KEY}`, 'Content-Type': 'application/json' };
  if (init.idem) headers['Idempotency-Key'] = init.idem;
  let r: Response;
  try { r = await fetch(url, { method: init.method, headers, body: init.body === undefined ? undefined : JSON.stringify(init.body), signal: AbortSignal.timeout(45_000) }); }
  catch { throw new HttpError(502, 'Could not reach Stedi. Try again in a minute.'); }
  const text = await r.text();
  let data: any = null; try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text.slice(0, 2000) }; }
  if (!r.ok) {
    const msg = data?.message || data?.errors?.[0]?.description || data?.errors?.[0]?.message || `Stedi returned ${r.status}`;
    throw new HttpError(r.status === 429 ? 429 : 502, `Stedi: ${String(msg).slice(0, 300)}`, { stediStatus: r.status });
  }
  return data;
}

/* ---------------- eligibility ---------------- */
type Pt = { id: string; mrn: string; first_name: string; last_name: string; dob: string; sex: string; payer: string; member: string };
export function eligRequest(p: Pt, dos: string, st: StediSettings) {
  return { payerId: st.payers[p.payer]?.id || '', provider: { npi: st.npi }, subscriber: { memberId: p.member, name: { person: { firstName: upper(p.first_name), lastName: upper(p.last_name) } }, dateOfBirth: p.dob },
    encounter: { services: [{ value: '30', system: 'STC' }, { value: 'MH', system: 'STC' }, { value: 'A6', system: 'STC' }], dates: { service: dos } } };
}
function simulateElig(p: Pt) {
  const k = payerKind(p.payer), h = hash(p.id + p.member), traceId = 'sim_' + (h % 1e8).toString(36);
  if (!p.member) return { meta: { traceId }, errors: [{ code: '72', description: 'Invalid/Missing Subscriber/Insured ID' }] };
  const plan = { medicare: 'Medicare Part B', medicaid: 'STAR Medicaid managed care', commercial: p.payer + (h % 2 ? ' PPO' : ' HMO'), self: '' }[k];
  return { meta: { traceId }, plans: [{ name: plan, statuses: [{ status: 'ACTIVE_COVERAGE', service: '30' }, { status: 'ACTIVE_COVERAGE', service: 'MH' }], coverageDates: { start: addDays(-300) },
    benefits: {
      coPayment: k === 'commercial' ? [{ amount: String([25, 30, 40][h % 3]) + '.00', service: 'MH', network: 'IN', timePeriod: 'VISIT' }] : [],
      coInsurance: k === 'medicare' ? [{ percent: '0.20', service: 'MH', network: 'IN' }] : [],
      deductible: k === 'commercial' ? [{ amount: '1500.00', remaining: String(h % 3 === 0 ? 0 : [350, 900][h % 2]) + '.00', timePeriod: 'CALENDAR_YEAR' }] : k === 'medicare' ? [{ amount: '283.00', remaining: '0.00', timePeriod: 'CALENDAR_YEAR' }] : [],
      outOfPocket: k === 'commercial' ? [{ amount: '6000.00', remaining: '4210.00', timePeriod: 'CALENDAR_YEAR' }] : [],
      limitations: k === 'commercial' && h % 4 === 1 ? [{ service: 'A6', description: 'Prior authorization required after 20 visits' }] : [] } }] };
}
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const MH = ['MH', 'A6', 'A4', 'A8', 'CF'];
/** Summarise a 271 JSON response. Reads both the current (plans[].benefits) and legacy (benefitsInformation[]) shapes. */
export function parseElig(r: any) {
  if (r?.errors?.length) return { status: 'Error' as const, msg: r.errors.map((x: any) => `${x.code ?? ''}: ${x.description ?? x.message ?? ''}`).join('; ').slice(0, 300), traceId: r?.meta?.traceId };
  const out: any = { traceId: r?.meta?.traceId };
  if (Array.isArray(r?.plans)) {
    const pl = r.plans[0] || {}; const act = (pl.statuses || []).some((s: any) => s.status === 'ACTIVE_COVERAGE');
    if (!act) return { status: 'Inactive' as const, msg: pl.coverageDates?.end ? `Coverage ended ${pl.coverageDates.end}` : 'No active coverage', traceId: out.traceId, plan: pl.name };
    const b = pl.benefits || {}; const pick = (a: any[]) => (a || []).find((x) => MH.includes(x.service)) || (a || [])[0];
    const cp = pick(b.coPayment), ci = pick(b.coInsurance), dd = (b.deductible || [])[0], oo = (b.outOfPocket || [])[0];
    return { status: 'Active' as const, plan: pl.name || '', copay: cp ? num(cp.amount) : 0, coins: ci ? num(ci.percent) : 0, ded: dd ? num(dd.amount) : 0, dedRem: dd ? num(dd.remaining) : 0, oopRem: oo ? num(oo.remaining) : null, limits: (b.limitations || []).map((x: any) => String(x.description || '')).slice(0, 5), traceId: out.traceId };
  }
  const bi: any[] = r?.benefitsInformation || [];
  const act = bi.some((x) => x.code === '1');
  if (!act) return { status: 'Inactive' as const, msg: 'No active coverage reported', traceId: out.traceId };
  const f = (code: string) => bi.find((x) => x.code === code && (x.serviceTypeCodes || []).some((s: string) => MH.includes(s))) || bi.find((x) => x.code === code);
  const cp = f('B'), ci = f('A'), dd = f('C');
  return { status: 'Active' as const, plan: r?.planInformation?.planDescription || r?.payer?.name || '', copay: cp ? num(cp.benefitAmount) : 0, coins: ci ? num(ci.benefitPercent) : 0, ded: dd ? num(dd.benefitAmount) : 0, dedRem: 0, oopRem: null, limits: [], traceId: out.traceId };
}
export async function checkEligibility(c: pg.PoolClient, p: Pt, dos: string, userId: string | null) {
  const st = await stediSettings(c);
  if (p.payer === 'Self-pay') throw new HttpError(400, 'Self-pay patient — nothing to verify');
  const req = eligRequest(p, dos, st);
  if (!req.payerId) throw new HttpError(400, `Map ${p.payer} to a Stedi payer ID in Admin → Clearinghouse first`);
  if (!st.npi && !simulated()) throw new HttpError(400, 'Enter the billing NPI in Admin → Clearinghouse first');
  const res = simulated() ? simulateElig(p) : await stediFetch(`${cfg.STEDI_BASE_URL}/2026-06-01/eligibility-check`, { method: 'POST', body: req });
  const sum = parseElig(res);
  await c.query('INSERT INTO eligibility_checks(patient_id,dos,payer,payer_id,status,summary,request,response,simulated,by_user) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
    [p.id, dos, p.payer, req.payerId, sum.status, sum, req, res, simulated(), userId]);
  return { summary: { ...sum, date: today(), dos, simulated: simulated() }, request: req, response: res };
}

/* ---------------- claims ---------------- */
export const pcnFor = (claimId: string) => 'P' + claimId.replace(/-/g, '').slice(0, 19).toUpperCase();
export function validateClaim(cl: any, p: any, st: StediSettings, prov: any, elig: any) {
  const E: string[] = [], W: string[] = []; const pi = st.payers[cl.payer];
  if (cl.payer === 'Self-pay') E.push('Self-pay — bill the patient instead');
  else { if (!pi?.id) E.push(`No Stedi payer ID mapped for ${cl.payer}`); if (!p.member) E.push('Member ID missing'); }
  if (!cl.dx?.length) E.push('No diagnosis'); if (!cl.cpt?.length) E.push('No billable CPT code');
  if (!st.npi) E.push('Billing NPI missing (Admin → Clearinghouse)'); if (!st.ein) E.push('Billing EIN missing');
  if (!prov?.npi) W.push(`Rendering NPI missing for ${prov?.name ?? 'the clinician'}`);
  if (!elig || (Date.now() - new Date(elig.date).getTime()) / 864e5 > 30) W.push('Eligibility not verified in the last 30 days'); else if (elig.status !== 'Active') W.push('Last eligibility check: ' + elig.status);
  if (pi && (pi.claims === 'Not started' || pi.claims === 'Submitted')) W.push(`${cl.payer} requires claims enrollment (${pi.claims.toLowerCase()})`);
  return { E, W };
}
export function claimPayload(cl: any, p: any, st: StediSettings, prov: any, dos: string) {
  const pi = st.payers[cl.payer];
  return {
    payer: { id: pi?.id, name: { organization: cl.payer } },
    insured: { memberId: p.member, name: { person: { firstName: upper(p.first_name), lastName: upper(p.last_name) } }, dateOfBirth: p.dob, gender: p.sex === 'Female' ? 'F' : p.sex === 'Male' ? 'M' : 'U' },
    patient: { relationshipToInsured: 'SELF' },
    encounter: { primaryDiagnosisCode: cl.dx[0] },
    serviceLines: cl.cpt.map((code: string, i: number) => ({ procedureCode: { code, modifiers: cl.modifier && code !== '90785' ? [cl.modifier] : [] }, lineItemChargeAmount: (st.fees[code] ?? 0).toFixed(2), placeOfService: cl.pos, datesOfService: { start: dos }, diagnosisCodes: cl.dx.slice(0, 4), units: 1, lineItemControlNumber: `${pcnFor(cl.id)}-${i + 1}` })),
    renderingProvider: prov?.npi ? { npi: prov.npi, name: prov.name, taxonomyCode: prov.taxonomy || undefined } : undefined,
    authorization: { providerSignature: true, providerAcceptsAssignment: true, insuredAuthorizesAssignment: true, patientReleasesMedicalInfo: true },
    submitter: { name: { organization: st.name }, contact: { phoneNumber: st.phone } },
    billing: { billingProvider: { name: { organization: st.name }, identifiers: { npi: st.npi, taxonomyCode: st.taxonomy }, address: { line1: st.addr.line1, city: st.addr.city, state: st.addr.state, postalCode: st.addr.zip } }, taxId: { ein: st.ein.replace('-', '') }, patientControlNumber: pcnFor(cl.id), totalCharge: Number(cl.charge).toFixed(2) },
  };
}
export async function submitClaim(cl: any, payload: any) {
  const idem = cl.stedi?.idem || randomUUID();
  if (simulated()) return { idem, id: 'sim_clm_' + createHash('sha256').update(cl.id + idem).digest('hex').slice(0, 16), at: new Date().toISOString(), simulated: true };
  const r = await stediFetch(`${cfg.STEDI_CLAIMS_URL}/2025-03-07/professional-claim-submissions`, { method: 'POST', body: payload, idem });
  return { idem, id: r?.id ?? r?.claimId ?? r?.claimReference?.correlationId ?? r?.correlationId ?? null, at: new Date().toISOString(), response: r };
}
export async function claimStatusCheck(cl: any, p: any, st: StediSettings, dos: string) {
  if (simulated()) {
    const m: Record<string, [string, string]> = { Submitted: ['A1:20', 'Acknowledgement/Receipt — claim received'], Accepted: ['P1:20', 'Pending — in adjudication'], 'ERA received': ['F1:65', 'Finalized/Payment'], Paid: ['F1:65', 'Finalized/Payment'], Denied: ['F2:65', 'Finalized/Denial'], Rejected: ['A3:21', 'Returned as unprocessable — not in payer system'] };
    const [code, text] = m[cl.status] ?? ['—', 'No status available']; return { code, text, simulated: true };
  }
  const body = { tradingPartnerServiceId: st.payers[cl.payer]?.id, providers: [{ organizationName: st.name, npi: st.npi, providerType: 'BillingProvider' }],
    subscriber: { memberId: p.member, firstName: upper(p.first_name), lastName: upper(p.last_name), dateOfBirth: String(p.dob).replace(/-/g, '') }, encounter: { beginningDateOfService: dos.replace(/-/g, ''), endDateOfService: dos.replace(/-/g, '') } };
  const r = await stediFetch(`${cfg.STEDI_BASE_URL}/2024-04-01/change/medicalnetwork/claimstatus/v2`, { method: 'POST', body });
  const s = r?.claims?.[0]?.claimStatus ?? r?.claims?.[0]?.claimStatusDetails?.[0] ?? {};
  return { code: [s.statusCategoryCode, s.statusCode].filter(Boolean).join(':') || '—', text: s.statusCategoryCodeValue || s.statusCodeValue || 'See payer response', raw: r };
}

/* ---------------- simulated payer responses ---------------- */
export function simulateAck(p: any, elig: any) {
  if (!p.member) return { status: 'Rejected', code: 'A7:164', text: "Entity's contract/member number — invalid or missing" };
  if (elig && elig.status === 'Inactive') return { status: 'Rejected', code: 'A7:33', text: 'Subscriber and subscriber ID not found / coverage inactive' };
  return { status: 'Accepted', code: 'A2:20', text: 'Accepted for processing by payer' };
}
export function simulateAdjudication(cl: any, elig: any) {
  const k = payerKind(cl.payer), charge = Number(cl.charge); const e = elig && elig.status === 'Active' ? elig : null;
  if (cl.denial) return { charge, allowed: 0, paid: 0, pt: 0, adj: [{ group: 'CO', code: '16', amount: charge }], status: 'Denied' };
  const f = ({ medicare: 0.62, medicaid: 0.5, commercial: 0.74 } as any)[k] ?? 0.7;
  const allowed = r2(charge * f); let pt = 0; const adj = [{ group: 'CO', code: '45', amount: r2(charge - allowed) }];
  if (k === 'commercial') { const ded = Math.min(e ? e.dedRem : 0, allowed); if (ded > 0) { adj.push({ group: 'PR', code: '1', amount: ded }); pt += ded; } const cp = Math.min(e ? e.copay : 30, allowed - pt); if (cp > 0) { adj.push({ group: 'PR', code: '3', amount: cp }); pt += cp; } }
  else if (k === 'medicare') { const ci = r2(allowed * 0.2); adj.push({ group: 'PR', code: '2', amount: ci }); pt += ci; }
  pt = r2(pt); return { charge, allowed, paid: r2(allowed - pt), pt, adj, status: 'Processed as primary' };
}

/* ---------------- real payer responses ---------------- */
/** Finds the transaction id and type (277 / 835) in a Stedi "transaction processed" event, whatever its envelope. */
export function eventInfo(body: any): { transactionId: string | null; type: string | null } {
  const seen = new Set<any>(); let id: string | null = null, type: string | null = null;
  const walk = (o: any) => { if (!o || typeof o !== 'object' || seen.has(o)) return; seen.add(o);
    for (const [k, v] of Object.entries(o)) { if (k === 'transactionId' && typeof v === 'string' && !id) id = v; if (k === 'transactionSetIdentifier' && (typeof v === 'string' || typeof v === 'number') && !type) type = String(v); if (v && typeof v === 'object') walk(v); } };
  walk(body); return { transactionId: id, type };
}
export async function fetchReport(transactionId: string, type: '277' | '835') {
  return stediFetch(`${cfg.STEDI_BASE_URL}/2024-04-01/change/medicalnetwork/reports/v2/${encodeURIComponent(transactionId)}/${type}`, { method: 'GET' });
}
/** 277CA → [{ pcn, status: Accepted|Rejected, code, text }].
 *  Shape: transactions[].payers[].claimStatusTransactions[].claimStatusDetails[].patientClaimStatusDetails[].claims[].claimStatus
 *  { patientAccountNumber, informationClaimStatuses[{ statusInformationActionCode: WQ (accept) | U (reject), informationStatuses[{ healthCareClaimStatusCategoryCode, statusCode, statusCodeValue }] }] } */
export function parse277(r: any) {
  const out: { pcn: string; status: string; code: string; text: string }[] = [];
  const walk = (o: any) => { if (!o || typeof o !== 'object') return;
    if (o.patientAccountNumber && Array.isArray(o.informationClaimStatuses)) {
      const groups = o.informationClaimStatuses; const sts = groups.flatMap((g: any) => g.informationStatuses ?? []);
      const rejected = groups.some((g: any) => g.statusInformationActionCode === 'U') || sts.some((x: any) => /^A(3|4|6|7|8)$/.test(String(x.healthCareClaimStatusCategoryCode ?? '')));
      const main = sts.find((x: any) => rejected ? /^A[3-8]$/.test(String(x.healthCareClaimStatusCategoryCode)) : true) ?? sts[0] ?? {};
      out.push({ pcn: String(o.patientAccountNumber), status: rejected ? 'Rejected' : 'Accepted', code: [main.healthCareClaimStatusCategoryCode, main.statusCode].filter(Boolean).join(':'), text: String(main.statusCodeValue ?? main.healthCareClaimStatusCategoryCodeValue ?? '').slice(0, 200) });
      return;
    }
    for (const v of Object.values(o)) if (v && typeof v === 'object') walk(v); };
  walk(r); return out;
}
/** 835 → { payer, trace, total, lines: [{ pcn, charge, paid, pt, allowed, adj[], status }] } */
export function parse835(r: any) {
  const tr = r?.transactions?.[0] ?? r ?? {};
  const payer = tr.payer?.name ?? tr.payerIdentification?.name ?? '';
  const trace = tr.paymentAndRemitReassociationDetails?.checkOrEFTTraceNumber ?? tr.reassociationTraceNumber?.checkOrEftTraceNumber ?? '';
  const total = num(tr.financialInformation?.totalActualProviderPaymentAmount);
  const lines: any[] = [];
  const walk = (o: any) => { if (!o || typeof o !== 'object') return;
    const ci = o.claimPaymentInfo; if (ci && ci.patientControlNumber) {
      const adj: any[] = [];
      for (const a of o.claimAdjustments ?? []) for (let i = 1; i <= 6; i++) { const code = a[`adjustmentReasonCode${i}`]; if (code) adj.push({ group: a.claimAdjustmentGroupCode, code: String(code), amount: num(a[`adjustmentAmount${i}`]) }); }
      for (const sl of o.serviceLines ?? []) for (const a of sl.serviceAdjustments ?? []) for (let i = 1; i <= 6; i++) { const code = a[`adjustmentReasonCode${i}`]; if (code) adj.push({ group: a.claimAdjustmentGroupCode, code: String(code), amount: num(a[`adjustmentAmount${i}`]) }); }
      const charge = num(ci.totalClaimChargeAmount), paid = num(ci.claimPaymentAmount), pt = num(ci.patientResponsibilityAmount);
      const denied = ['4', '22', '23'].includes(String(ci.claimStatusCode)) || (paid === 0 && pt === 0);
      lines.push({ pcn: String(ci.patientControlNumber), charge, paid, pt, allowed: r2(paid + pt), adj, status: denied ? 'Denied' : 'Processed' });
    }
    for (const v of Object.values(o)) if (v && typeof v === 'object') walk(v); };
  walk(r); return { payer, trace, total: total || r2(lines.reduce((x, l) => x + l.paid, 0)), lines };
}
export async function pollTransactions(sinceIso: string) {
  const r = await stediFetch(`https://core.us.stedi.com/2023-08-01/polling/transactions?startDateTime=${encodeURIComponent(sinceIso)}`, { method: 'GET' });
  return (r?.items ?? r?.transactions ?? []).filter((t: any) => t.direction === 'INBOUND' && ['277', '835'].includes(String(t.x12?.transactionSetIdentifier ?? t.x12?.metadata?.transaction?.transactionSetIdentifier)))
    .map((t: any) => ({ transactionId: t.transactionId ?? t.id, type: String(t.x12?.transactionSetIdentifier ?? t.x12?.metadata?.transaction?.transactionSetIdentifier) }));
}
export { PAYERS };
