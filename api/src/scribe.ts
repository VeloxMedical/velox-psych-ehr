/**
 * AI scribe: turns a consented session transcript into suggested note fields.
 * The clinician reviews every field before signing. Suicide/homicide risk and diagnoses are never filled in:
 * they come back as separate, clearly-labelled suggestions. Requires a BAA with the AI vendor before real PHI is sent.
 */
import { cfg } from './config.js';
import { HttpError } from './db.js';
import { TPL, MSE, DX } from '../../shared/psych.js';

type Field = { k: string; l: string; t: string; o?: string[] | null; det?: number; x?: string };
const SKIP = new Set(['mode', 'dx', 'risk', 'medrev', 'psynote', 'evalcpt', 'ptype', 'mdm', 'addon', 'addon_min', 'ic', 'start', 'end', 'stype', 'pmp']);

export function fieldsFor(type: keyof typeof TPL) {
  const out: Field[] = [];
  for (const s of TPL[type].secs) for (const f of s.f as Field[]) {
    if (SKIP.has(f.k) || f.x === 'private' || f.t === 'chk') continue;
    if (f.t === 'mse') { for (const [k, l, o, m] of MSE as any[]) out.push({ k, l, t: m === 'multi' ? 'multi' : 'sel', o }); continue; }
    out.push(f);
  }
  return out;
}

/** Keeps only values that fit the template: listed options for choice fields, bounded text for free text. */
export function sanitize(type: keyof typeof TPL, raw: any) {
  const out: Record<string, unknown> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const f of fieldsFor(type)) {
    const v = raw[f.k];
    if (v == null || v === '') continue;
    if ((f.t === 'sel' || f.t === 'seg') && Array.isArray(f.o)) { if (typeof v === 'string' && f.o.includes(v)) out[f.k] = v; }
    else if (f.t === 'multi' && Array.isArray(f.o)) { const a = (Array.isArray(v) ? v : [v]).filter((x) => typeof x === 'string' && f.o!.includes(x) && x !== 'Other'); if (a.length) out[f.k] = [...new Set(a)]; }
    else if (f.t === 'num') { const n = Number(v); if (Number.isFinite(n) && n >= 0 && n < 1000) out[f.k] = String(n); }
    else if (['text', 'area'].includes(f.t) && typeof v === 'string') out[f.k] = v.trim().slice(0, f.t === 'area' ? 3000 : 300);
    if (f.det && typeof raw[f.k + '_d'] === 'string') out[f.k + '_d'] = raw[f.k + '_d'].trim().slice(0, 300);
  }
  if (typeof raw.mse_quote === 'string') out.mse_quote = raw.mse_quote.trim().slice(0, 200);
  return out;
}

function prompt(type: keyof typeof TPL) {
  const spec = fieldsFor(type).map((f) => {
    const kind = f.t === 'multi' ? `array, any of ${JSON.stringify(f.o)}` : (f.t === 'sel' || f.t === 'seg') ? `one of ${JSON.stringify(f.o)}` : f.t === 'num' ? 'number' : f.t === 'area' ? 'short paragraph' : 'short text';
    return `- "${f.k}" (${f.l || f.k}): ${kind}${f.det ? `; optional "${f.k}_d" free-text detail` : ''}`;
  }).join('\n');
  return `You are a clinical documentation assistant for a psychiatric outpatient practice. From the session transcript, draft the ${TPL[type].name} fields below.
Rules:
- Use only what the transcript supports. Omit a field when the transcript does not address it. Never invent symptoms, doses, history or quotes.
- Choice fields must use the listed option text exactly.
- Write narrative fields in neutral, professional clinical language, third person ("Patient reports…").
- Do NOT fill suicidal or homicidal ideation, risk level or diagnoses as fields. Instead put a one-sentence summary of anything the patient said about self-harm, suicide, violence or safety in "aiRisk", and possible ICD-10-CM codes from this list in "aiDx": ${JSON.stringify(DX.map((d) => d[0]))}.
- "mse_quote": the patient's own words describing their mood, if said.
Return only a JSON object with these keys:
${spec}
- "aiRisk": string
- "aiDx": array of codes`;
}

async function anthropic(type: keyof typeof TPL, transcript: string) {
  if (!cfg.ANTHROPIC_API_KEY) throw new HttpError(503, 'The AI service key is not configured on this server yet.');
  let r: Response;
  try {
    r = await fetch(`${cfg.ANTHROPIC_BASE_URL}/v1/messages`, {
      method: 'POST', signal: AbortSignal.timeout(90_000),
      headers: { 'x-api-key': cfg.ANTHROPIC_API_KEY!, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: cfg.AI_MODEL, max_tokens: 4000, temperature: 0, system: prompt(type), messages: [{ role: 'user', content: `<transcript>\n${transcript}\n</transcript>` }] }),
    });
  } catch { throw new HttpError(502, 'The AI service could not be reached. Complete the note manually or try again.'); }
  const j: any = await r.json().catch(() => null);
  if (!r.ok) throw new HttpError(502, `AI service error: ${String(j?.error?.message ?? r.status).slice(0, 200)}`);
  const text = (j?.content ?? []).filter((b: any) => b.type === 'text').map((b: any) => b.text).join('');
  const m = text.match(/\{[\s\S]*\}/);
  try { return JSON.parse(m ? m[0] : text); } catch { throw new HttpError(502, 'The AI draft could not be read. Try again.'); }
}

/** Keyword stand-in used on staging and in tests (AI_PROVIDER=simulate). Never sends data anywhere. */
function simulate(type: keyof typeof TPL, t: string) {
  const s = t.toLowerCase(), has = (...w: string[]) => w.some((x) => s.includes(x));
  const o: any = {};
  if (type === 'MED') {
    o.response = has('much better') ? 'Much improved' : has('better', 'improv') ? 'Improved' : has('worse') ? 'Worse' : 'No change';
    o.adher = has('missed', 'forgot') ? 'Occasional missed doses' : 'Taking as prescribed';
    o.sleep = has("can't fall asleep", 'trouble falling') ? 'Poor — initial insomnia' : has('waking up', 'wake up at') ? 'Poor — middle insomnia' : has('sleep') ? 'Fair' : undefined;
    o.se = [has('nausea', 'stomach') && 'GI upset', has('tired', 'drowsy', 'sleepy') && 'Sedation', has('weight') && 'Weight gain', has('headache') && 'Headache'].filter(Boolean);
    if (!o.se.length) o.se = ['None reported'];
    o.targets = [has('depress', 'down', 'sad') && 'Depressed mood', has('anxi', 'worr', 'nervous') && 'Anxiety', has('sleep') && 'Sleep', has('panic') && 'Panic'].filter(Boolean);
    o.interval = 'Patient reports ' + (o.response === 'No change' ? 'no significant change' : o.response.toLowerCase().replace('much ', 'marked ')) + ' since the last visit. (Simulated AI draft — verify against the session.)';
  }
  if (type === 'THER') {
    o.focus = [has('depress', 'down') && 'Depression', has('anxi', 'worr') && 'Anxiety', has('work', 'job', 'boss') && 'Work / school', has('partner', 'wife', 'husband', 'relationship') && 'Relationships', has('sleep') && 'Sleep'].filter(Boolean);
    o.data = 'Patient discussed ' + (o.focus.length ? o.focus.join(', ').toLowerCase() : 'current stressors') + '. (Simulated AI draft — verify against the session.)';
    o.engage = 'Engaged and receptive'; o.present = has('new', 'happened') ? 'New stressor' : 'Same concerns';
  }
  if (type === 'EVAL') { const m = t.match(/(?:here because|came in because|struggling with)([^.]{5,120})/i); if (m) o.cc = m[1].trim(); }
  o.mse_mood = has('anxi', 'nervous') ? 'Anxious' : has('depress', 'down', 'sad') ? 'Depressed' : 'Euthymic';
  const q = t.match(/(?:i feel|i've been feeling|feeling)\s+([^.,!?]{3,60})/i); if (q) o.mse_quote = q[1].trim();
  o.aiRisk = has('kill myself', 'suicid', 'end it', 'better off dead', 'hurt myself') ? 'Patient made statements about self-harm or suicide — assess directly.' : has('hurt someone', 'kill him', 'kill her') ? 'Patient made statements about harming others — assess directly.' : 'No statements about self-harm or harm to others were identified in the transcript.';
  o.aiDx = [has('depress') && 'F33.1', has('anxi', 'worr') && 'F41.1', has('panic') && 'F41.0', has('trauma', 'nightmare', 'flashback') && 'F43.10'].filter(Boolean);
  return o;
}

export async function draftFromTranscript(type: keyof typeof TPL, transcript: string) {
  if (cfg.AI_PROVIDER === 'off') throw new HttpError(404, 'AI drafting is not configured on this server.');
  const raw = cfg.AI_PROVIDER === 'anthropic' ? await anthropic(type, transcript) : simulate(type, transcript);
  const fields = sanitize(type, raw);
  return {
    fields, provider: cfg.AI_PROVIDER,
    suggestions: { risk: typeof raw.aiRisk === 'string' ? raw.aiRisk.slice(0, 500) : '', dx: (Array.isArray(raw.aiDx) ? raw.aiDx : []).filter((c: unknown) => typeof c === 'string' && DX.some((d) => d[0] === c)).slice(0, 4) },
  };
}

/** Short-lived Azure AI Speech token for live transcription in the browser (the key never leaves the server). */
export async function speechToken() {
  if (!cfg.SPEECH_KEY || !cfg.SPEECH_REGION) throw new HttpError(404, 'Live transcription is not configured. Type or paste the transcript instead.');
  const r = await fetch(`https://${cfg.SPEECH_REGION}.api.cognitive.microsoft.com/sts/v1.0/issueToken`, { method: 'POST', headers: { 'Ocp-Apim-Subscription-Key': cfg.SPEECH_KEY, 'Content-Length': '0' }, signal: AbortSignal.timeout(10_000) }).catch(() => null);
  if (!r?.ok) throw new HttpError(502, 'The speech service could not be reached.');
  return { token: await r.text(), region: cfg.SPEECH_REGION, expiresIn: 540 };
}
