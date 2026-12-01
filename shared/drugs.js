/* Pick lists and checks for the medication and allergy forms (browser and server).
   Drug names come from RxTerms (National Library of Medicine), searched through the EHR's server. */

export const ROUTES = ['By mouth', 'Topical', 'Under the tongue', 'Subcutaneous', 'Intramuscular', 'Intravenous', 'Injection', 'Inhaled', 'Nasal', 'Eye', 'Ear', 'Rectal', 'Vaginal', 'Transdermal (patch)', 'Feeding tube'];
export const FORMS = ['Tablet', 'Capsule', 'Liquid / solution', 'Suspension', 'Cream', 'Ointment', 'Gel', 'Lotion', 'Powder', 'Patch', 'Injection', 'Inhaler', 'Spray', 'Drops', 'Suppository', 'Dressing'];
export const FREQ = ['once daily', 'twice daily', '3 times daily', '4 times daily', 'every 4 hours', 'every 6 hours', 'every 8 hours', 'at bedtime', 'in the morning', 'as needed'];
export const REACTIONS = ['Hives', 'Rash', 'Itching', 'Swelling', 'Anaphylaxis', 'Shortness of breath', 'Nausea / vomiting', 'Diarrhea', 'Blisters', 'Dizziness'];

/** RxTerms route in "DRUG (Route)" → the form's route list. */
const RX_ROUTE = { 'oral pill': 'By mouth', 'oral liquid': 'By mouth', oral: 'By mouth', 'chewable': 'By mouth', topical: 'Topical', 'mucous membrane': 'Topical', dental: 'Topical', sublingual: 'Under the tongue', buccal: 'Under the tongue',
  injectable: 'Injection', subcutaneous: 'Subcutaneous', intramuscular: 'Intramuscular', intravenous: 'Intravenous', inhalant: 'Inhaled', 'oral inhalation': 'Inhaled', nasal: 'Nasal', ophthalmic: 'Eye', otic: 'Ear', rectal: 'Rectal', vaginal: 'Vaginal', transdermal: 'Transdermal (patch)', enteral: 'Feeding tube' };
export function splitDisplay(display) {
  const m = /^(.*?)\s*\(([^)]+)\)\s*$/.exec(String(display || ''));
  let name = m ? m[1] : String(display || '');
  if (name === name.toUpperCase()) name = name.toLowerCase(); // generic names come in capitals
  const r = m ? m[2].toLowerCase() : '';
  return { name: name.trim(), route: RX_ROUTE[r] || '' };
}
/** "500 mg Tab" → { strength: '500 mg', form: 'Tablet' }. */
const RX_FORM = [[/\b(tab|tablet|pill|odt)\b/i, 'Tablet'], [/\bcap(sule)?s?\b/i, 'Capsule'], [/\bsusp(ension)?\b/i, 'Suspension'], [/\b(soln|solution|liquid|syrup|elixir|conc)\b/i, 'Liquid / solution'],
  [/\bcream\b/i, 'Cream'], [/\boint(ment)?\b/i, 'Ointment'], [/\bgel\b/i, 'Gel'], [/\blotion\b/i, 'Lotion'], [/\bpowder|pwdr\b/i, 'Powder'], [/\bpatch\b/i, 'Patch'], [/\b(inj|injection|vial|syringe|pen)\b/i, 'Injection'],
  [/\b(inhaler|mdi|hfa|aero|inhal)\b/i, 'Inhaler'], [/\bspray\b/i, 'Spray'], [/\bdrops?\b/i, 'Drops'], [/\bsupp(ository)?\b/i, 'Suppository'], [/\b(dressing|pad|sheet)\b/i, 'Dressing']];
export function splitStrength(label) {
  const s = String(label || '').trim();
  const f = RX_FORM.find(([re]) => re.test(s));
  const strength = s.replace(/\b(tab|tablet|cap|capsule|susp|suspension|soln|solution|cream|oint|ointment|gel|lotion|powder|patch|inj|injection|spray|drops?|supp|dressing|odt|chewable|chew)\b\.?/gi, '').replace(/\s+/g, ' ').trim();
  return { strength, form: f ? f[1] : '' };
}
/** The RxTerms search answer [total, codes, {STRENGTHS_AND_FORMS, RXCUIS}, display] → drugs. */
export function parseRxterms(j) {
  if (!Array.isArray(j) || !Array.isArray(j[1])) return [];
  const sf = j[2]?.STRENGTHS_AND_FORMS ?? [], rc = j[2]?.RXCUIS ?? [];
  return j[1].map((code, i) => {
    const display = Array.isArray(j[3]?.[i]) ? j[3][i][0] : code;
    const { name, route } = splitDisplay(display);
    return { display, name, route, strengths: (sf[i] || []).map((label, k) => ({ label: String(label).trim(), rxcui: String(rc[i]?.[k] ?? ''), ...splitStrength(label) })) };
  });
}

/* ---------------------------------------------------------------- allergens and conflicts */

/** Drug classes people are commonly allergic to, with the ingredients they cover (lower case, matched as words or prefixes). */
export const DRUG_CLASSES = {
  Penicillins: ['penicillin', 'amoxicillin', 'ampicillin', 'dicloxacillin', 'nafcillin', 'oxacillin', 'piperacillin', 'augmentin'],
  Cephalosporins: ['cef', 'ceph', 'keflex'],
  'Sulfonamide antibiotics (sulfa)': ['sulfamethoxazole', 'sulfadiazine', 'sulfisoxazole', 'sulfacetamide', 'bactrim', 'septra', 'mafenide'],
  'NSAIDs (ibuprofen, naproxen…)': ['ibuprofen', 'naproxen', 'ketorolac', 'diclofenac', 'meloxicam', 'celecoxib', 'indomethacin', 'aspirin', 'etodolac', 'nabumetone', 'motrin', 'advil', 'aleve'],
  Opioids: ['morphine', 'oxycodone', 'hydrocodone', 'codeine', 'tramadol', 'fentanyl', 'hydromorphone', 'methadone', 'oxymorphone', 'tapentadol', 'percocet', 'norco', 'vicodin'],
  'Macrolides (azithromycin…)': ['azithromycin', 'clarithromycin', 'erythromycin'],
  'Fluoroquinolones (ciprofloxacin…)': ['ciprofloxacin', 'levofloxacin', 'moxifloxacin', 'ofloxacin'],
  Tetracyclines: ['doxycycline', 'minocycline', 'tetracycline'],
  'ACE inhibitors (lisinopril…)': ['-pril'],
  Statins: ['-statin'],
  'Iodine / povidone-iodine': ['iodine', 'povidone', 'betadine', 'cadexomer', 'iodosorb'],
  Chlorhexidine: ['chlorhexidine', 'hibiclens'],
  'Silver products': ['silver'],
  Bacitracin: ['bacitracin'],
  Neomycin: ['neomycin', 'neosporin'],
  'Local anesthetics (lidocaine…)': ['lidocaine', 'benzocaine', 'bupivacaine', 'xylocaine'],
};
export const OTHER_ALLERGENS = [['Latex', 'environment'], ['Adhesive tape', 'environment'], ['Adhesive remover', 'environment'], ['Shellfish', 'food'], ['Peanuts', 'food'], ['Tree nuts', 'food'], ['Eggs', 'food'], ['Milk', 'food'],
  ['Soy', 'food'], ['Wheat / gluten', 'food'], ['Bee / wasp stings', 'environment'], ['Nickel', 'environment'], ['Iodinated contrast dye', 'drug']];
/** Local allergen suggestions for what was typed: drug classes and common non-drug allergens. */
export function allergenSuggestions(q) {
  const t = String(q || '').trim().toLowerCase();
  if (t.length < 2) return [];
  const classes = Object.keys(DRUG_CLASSES).filter((c) => c.toLowerCase().includes(t) || (t.length >= 5 && DRUG_CLASSES[c].some((m) => !m.startsWith('-') && m.startsWith(t)))).map((c) => ({ name: c, kind: 'drug', code: 'class:' + c, group: 'Drug class' }));
  const other = OTHER_ALLERGENS.filter(([n]) => n.toLowerCase().includes(t)).map(([n, k]) => ({ name: n, kind: k, code: 'other:' + n, group: k === 'food' ? 'Food' : k === 'drug' ? 'Drug' : 'Environment' }));
  return [...classes, ...other];
}

const words = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
// '-x' suffix, '=x' the allergen's own word (whole word, or a longer word starting with it when 6+ letters), else prefix
const hit = (medWords, pat) => medWords.some((w) => (pat.startsWith('-') ? w.endsWith(pat.slice(1)) : pat.startsWith('=') ? w === pat.slice(1) || (pat.length > 6 && w.startsWith(pat.slice(1))) : w.startsWith(pat)));
/** Ingredient patterns an allergy covers: the class members, or the allergen's own words. */
function allergyPatterns(a) {
  const name = String(a.allergen || '');
  const cls = a.code?.startsWith('class:') ? a.code.slice(6) : Object.keys(DRUG_CLASSES).find((c) => {
    const n = name.toLowerCase();
    return c.toLowerCase().split(/[ (/…,]+/).filter((w) => w.length > 3).some((w) => n.includes(w.replace(/s$/, ''))) || (n.includes('sulfa') && c.startsWith('Sulfonamide'));
  });
  const own = words(name).filter((w) => w.length > 4 && !['allergy', 'drugs', 'products', 'antibiotics', 'medications'].includes(w));
  return { cls, pats: cls ? DRUG_CLASSES[cls] : own.map((w) => '=' + w) };
}
/** Active allergies a medication may conflict with: [{ allergen, why }]. */
export function allergyConflicts(allergies, med) {
  const mw = words(`${med.name} ${med.strength || ''}`);
  const out = [];
  for (const a of allergies) {
    if (a.status && a.status !== 'active') continue;
    if (a.kind && !['drug', 'other'].includes(a.kind) && !String(a.code || '').startsWith('class:') && !/iodine|chlorhex|silver|latex/i.test(a.allergen)) continue;
    const { cls, pats } = allergyPatterns(a);
    if (pats.some((p) => hit(mw, p))) out.push({ allergen: a.allergen, why: cls ? `${cls.replace(/ \(.*/, '')} allergy` : 'same ingredient' });
  }
  return out;
}
/** Active medications that look like the same drug (same RxNorm code, or the same first ingredient word). */
export function duplicates(meds, med) {
  const first = words(med.name)[0];
  return meds.filter((m) => m.status === 'active' && m.id !== med.id && ((med.rxcui && m.rxcui && m.rxcui === med.rxcui) || (first && first.length > 3 && words(m.name)[0] === first)));
}
/** Every conflict on the chart, for the Medications tab. */
export function chartAlerts(allergies, meds) {
  const out = [];
  const act = meds.filter((m) => m.status === 'active');
  for (const m of act) for (const c of allergyConflicts(allergies, m)) out.push({ kind: 'allergy', med: m.name, medId: m.id, text: `${m.name}: patient is allergic to ${c.allergen} (${c.why})` });
  const seen = new Set();
  for (const m of act) for (const d of duplicates(act, m)) { const k = [m.id, d.id].sort().join('|'); if (seen.has(k)) continue; seen.add(k); out.push({ kind: 'duplicate', med: m.name, medId: m.id, text: `${m.name} and ${d.name} may be the same drug listed twice` }); }
  return out;
}

/* ---------------------------------------------------------------- controlled substances
   Texas requires controlled-substance prescriptions to be electronic (EPCS), so they can't be faxed.
   This list catches the common ones by name; the prescriber also confirms the drug is not controlled. */
const CONTROLLED = {
  II: ['morphine', 'oxycodone', 'hydrocodone', 'hydromorphone', 'fentanyl', 'methadone', 'oxymorphone', 'tapentadol', 'meperidine', 'levorphanol', 'codeine sulfate',
    'sufentanil', 'remifentanil', 'alfentanil', 'opium', 'amphetamine', 'dextroamphetamine', 'lisdexamfetamine', 'methylphenidate', 'dexmethylphenidate', 'methamphetamine',
    'cocaine', 'nabilone', 'pentobarbital', 'secobarbital', 'percocet', 'norco', 'vicodin', 'dilaudid', 'roxicodone', 'oxycontin', 'adderall', 'vyvanse', 'ritalin', 'concerta', 'focalin', 'duragesic', 'nucynta'],
  III: ['buprenorphine', 'suboxone', 'subutex', 'zubsolv', 'testosterone', 'nandrolone', 'oxandrolone', 'ketamine', 'dronabinol', 'marinol', 'butalbital', 'fiorinal', 'benzphetamine', 'perampanel', 'tylenol with codeine', 'acetaminophen-codeine', 'acetaminophen and codeine'],
  IV: ['tramadol', 'ultram', 'alprazolam', 'lorazepam', 'diazepam', 'clonazepam', 'midazolam', 'temazepam', 'chlordiazepoxide', 'clorazepate', 'oxazepam', 'triazolam', 'estazolam', 'flurazepam', 'clobazam',
    'remimazolam', 'xanax', 'ativan', 'valium', 'klonopin', 'restoril', 'zolpidem', 'zaleplon', 'eszopiclone', 'ambien', 'lunesta', 'phenobarbital', 'carisoprodol', 'soma', 'modafinil', 'armodafinil',
    'phentermine', 'diethylpropion', 'phendimetrazine', 'suvorexant', 'lemborexant', 'daridorexant', 'butorphanol', 'pentazocine', 'eluxadoline', 'solriamfetol', 'sodium oxybate', 'xyrem', 'esketamine'],
  V: ['pregabalin', 'lyrica', 'lacosamide', 'vimpat', 'brivaracetam', 'cenobamate', 'diphenoxylate', 'lomotil', 'promethazine with codeine', 'promethazine-codeine', 'guaifenesin-codeine', 'codeine'],
};
/** Texas: the prescriber must check the PMP before prescribing these (Health & Safety Code §481.0764(a)). */
const PMP_REQUIRED = ['morphine', 'oxycodone', 'hydrocodone', 'hydromorphone', 'fentanyl', 'methadone', 'oxymorphone', 'tapentadol', 'meperidine', 'levorphanol', 'codeine', 'tramadol',
  'buprenorphine', 'butorphanol', 'pentazocine', 'alprazolam', 'lorazepam', 'diazepam', 'clonazepam', 'midazolam', 'temazepam', 'chlordiazepoxide', 'clorazepate', 'oxazepam', 'triazolam',
  'estazolam', 'flurazepam', 'clobazam', 'xanax', 'ativan', 'valium', 'klonopin', 'restoril', 'phenobarbital', 'butalbital', 'pentobarbital', 'secobarbital', 'carisoprodol', 'soma',
  'percocet', 'norco', 'vicodin', 'suboxone', 'subutex', 'zubsolv', 'ultram', 'fiorinal'];
export const pmpRequired = (name) => { const n = ' ' + String(name || '').toLowerCase().replace(/[^a-z0-9 -]/g, ' ') + ' '; return PMP_REQUIRED.some((d) => n.includes(' ' + d)); };
/** Why a Texas controlled-substance prescription is written on paper (Health & Safety Code §481.0755(a)); only the ones a psychiatric clinic would use. */
export const CS_BASIS = [
  ['waiver', 'Prescriber has a Texas e-prescribing waiver (§481.0755(a)(9))'],
  ['outage', 'Temporary technological or electronic failure of e-prescribing (§481.0755(a)(2))'],
  ['outofstate', 'To be dispensed by a pharmacy outside Texas (§481.0755(a)(3))'],
  ['harm', 'E-prescribing possible, but the patient could not get the drug promptly and delay would harm them (§481.0755(a)(10))'],
];
/** DEA registration number: 2 letters + 7 digits with the DEA check digit. */
export function deaValid(dea) {
  const m = /^[A-Z][A-Z9](\d{7})$/.exec(String(dea || '').toUpperCase().trim()); if (!m) return false;
  const d = m[1].split('').map(Number), sum = d[0] + d[2] + d[4] + 2 * (d[1] + d[3] + d[5]);
  return sum % 10 === d[6];
}
/** The DEA schedule ('II'…'V') when the name looks like a controlled substance, else ''. */
export function controlledSchedule(name) {
  const n = ' ' + String(name || '').toLowerCase().replace(/[^a-z0-9 -]/g, ' ').replace(/\s+/g, ' ') + ' ';
  for (const [sch, list] of Object.entries(CONTROLLED)) if (list.some((d) => n.includes(' ' + d))) return sch;
  return '';
}

/** Quantity in figures and words, as on a paper prescription ("30 (thirty)"). */
export function qtyWords(q) {
  const s = String(q || '').trim();
  if (!/^\d{1,4}$/.test(s)) return s;
  const one = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
  const ten = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
  const w = (n) => n < 20 ? one[n] : n < 100 ? ten[Math.floor(n / 10)] + (n % 10 ? '-' + one[n % 10] : '') : n < 1000 ? one[Math.floor(n / 100)] + ' hundred' + (n % 100 ? ' ' + w(n % 100) : '') : w(Math.floor(n / 1000)) + ' thousand' + (n % 1000 ? ' ' + w(n % 1000) : '');
  return `${Number(s)} (${w(Number(s))})`;
}

/** A US fax or phone number as +1XXXXXXXXXX, or '' when it isn't one. */
export function e164(s) {
  const d = String(s || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  return /^[2-9]\d{9}$/.test(d) ? '+1' + d : '';
}
export const fmtPhone = (e) => (/^\+1\d{10}$/.test(e || '') ? `(${e.slice(2, 5)}) ${e.slice(5, 8)}-${e.slice(8)}` : e || '');
