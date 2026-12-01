import type pg from 'pg';
import { createHash } from 'node:crypto';
import { audit, type Actor } from './audit.js';
import { deleteBlobs } from './storage.js';
import { hashPassword } from './localauth.js';
import { HttpError } from './db.js';
import { patientOut } from './chart.js';
import { codeHash } from './routes/patients.js';
import { ASSESS, POS, FEES, apptRef, cptFor, noteText, today, addDays, r2 } from '../../shared/psych.js';

/**
 * Demo data for training and evaluation: six fictional patients (MRNs start with DEMO-) and five demo staff,
 * flagged is_demo. An administrator purges all of it before go-live; after that it cannot be loaded again.
 */
export const DEMO_IDS = { md: '00000000-0000-4000-8000-000000000001', np: '00000000-0000-4000-8000-000000000002', ther: '00000000-0000-4000-8000-000000000003', front: '00000000-0000-4000-8000-000000000004', bill: '00000000-0000-4000-8000-000000000005' };
export const DEMO_PORTAL = { email: 'maria.delgado@example.com', password: 'VeloxPortal!2026', inviteCode: 'DEMO2026' };

export async function demoStatus(c: pg.PoolClient | pg.Pool) {
  const r = await c.query(`SELECT (SELECT count(*)::int FROM patients WHERE is_demo) demo, (SELECT count(*)::int FROM patients WHERE NOT is_demo) real,
    (SELECT value FROM settings WHERE key='golive') golive`);
  return { demoPatients: r.rows[0].demo, realPatients: r.rows[0].real, goLive: r.rows[0].golive ?? null };
}

const BASE = { mode: 'In person', mse_app: 'Casually dressed', mse_beh: 'Calm and cooperative', mse_eye: 'Good', mse_speech: 'Normal rate, volume, and tone', mse_mood: 'Euthymic', mse_affect: 'Full range, congruent', mse_proc: 'Linear and goal-directed', mse_cont: ['No abnormalities'], mse_perc: 'No hallucinations', mse_orient: 'Alert and oriented x4', mse_cog: 'Grossly intact', mse_ins: 'Good', mse_jud: 'Good', risk_si: 'Denies', risk_hi: 'Denies', risk_level: 'Low' };

export async function loadDemo(c: pg.PoolClient, actor: Actor, { allowWithReal = false } = {}) {
  await c.query('SELECT pg_advisory_xact_lock(727004)');
  const st = await demoStatus(c);
  if (st.goLive) throw new HttpError(409, `Demo data was purged for go-live on ${String(st.goLive.at).slice(0, 10)} and cannot be loaded again.`);
  if (st.demoPatients) throw new HttpError(409, 'Demo data is already loaded.');
  if (st.realPatients && !allowWithReal) throw new HttpError(409, 'Real patients already exist. Demo data can only be loaded into an empty system so it never mixes with patient records.');
  const D = DEMO_IDS, d = (n: number) => addDays(n);

  const users: [string, string, string, string, string, string, string][] = [
    [D.md, 'Dr. Adaeze Rivera', 'MD', 'MD', 'arivera.demo', '1999999984', '2084P0800X'], [D.np, 'Grace Ellis', 'PMHNP-BC', 'NP', 'gellis.demo', '1999999976', '363LP0808X'],
    [D.ther, 'Marcus Hale', 'LCSW', 'THER', 'mhale.demo', '1999999968', '1041C0700X'], [D.front, 'Tina Nguyen', 'Office staff', 'FRONT', 'tnguyen.demo', '', ''], [D.bill, 'Joy Okafor', 'Billing', 'BILL', 'jokafor.demo', '', ''],
  ];
  for (const [id, name, cred, role, username, npi, tax] of users)
    await c.query(`INSERT INTO users(id,name,cred,role,is_admin,is_demo,username,npi,taxonomy,room_url) VALUES ($1,$2,$3,$4,false,true,$5,$6,$7,$8)
      ON CONFLICT (id) DO UPDATE SET active=true, is_demo=true`, [id, `${name} (demo)`, cred, role, username, npi, tax, ['MD', 'NP', 'THER'].includes(role) ? `https://doxy.me/veloxdemo${(username.split('.')[0]).replace(/[^a-z0-9]/gi, '')}` : '']);
  const provName = Object.fromEntries(users.map((u) => [u[0], `${u[1]} (demo), ${u[2]}`]));

  const P = [
    { k: 'p1', first: 'Maria', last: 'Delgado', dob: '1988-04-12', sex: 'Female', pron: 'she/her', phone: '(713) 555-0142', payer: 'BCBS of Texas', member: 'XJH884120771', lang: 'Spanish', allergy: ['Penicillin'], prescriber: D.md, therapist: D.ther, risk: 'Low', consents: { npp: -270, treat: -270, tele: -270, fin: -270, intake: -270, medc: -270 }, part2: false, email: DEMO_PORTAL.email },
    { k: 'p2', first: 'Darnell', last: 'Washington', dob: '1979-09-03', sex: 'Male', pron: 'he/him', phone: '(832) 555-0190', payer: 'Medicare (Novitas)', member: '1EG4TE5MK72', lang: 'English', allergy: [], prescriber: D.md, therapist: null, risk: 'Low', consents: { npp: -400, treat: -400, fin: -400, intake: -400, medc: -400 }, part2: false, email: '' },
    { k: 'p3', first: 'Aiden', last: 'Park', dob: '2006-02-20', sex: 'Male', pron: 'he/him', phone: '(281) 555-0117', payer: 'Aetna', member: 'W190388442', lang: 'English', allergy: [], prescriber: D.np, therapist: null, risk: 'Low', consents: { npp: -150, treat: -150, tele: -150, fin: -150, csa: -150, intake: -150, medc: -150 }, part2: false, email: '' },
    { k: 'p4', first: 'Keisha', last: 'Monroe', dob: '1995-11-30', sex: 'Female', pron: 'she/her', phone: '(346) 555-0168', payer: 'Superior HealthPlan (Medicaid)', member: '518823097', lang: 'English', allergy: ['Sulfa drugs'], prescriber: D.np, therapist: D.ther, risk: 'Moderate', consents: { npp: -200, treat: -200, fin: -200, csa: -200, part2c: -200, intake: -200 }, part2: true, email: '' },
    { k: 'p5', first: 'Thomas', last: 'Reyes', dob: '1962-07-08', sex: 'Male', pron: 'he/him', phone: '(713) 555-0185', payer: 'Medicare (Novitas)', member: '5TR2WK8NV31', lang: 'English', allergy: ['Haloperidol'], prescriber: D.md, therapist: null, risk: 'Low', consents: { npp: -600, treat: -600, fin: -600, roi: -600, intake: -600, medc: -600 }, part2: false, email: '' },
    { k: 'p6', first: 'Priya', last: 'Natarajan', dob: '2001-05-15', sex: 'Female', pron: 'she/her', phone: '(832) 555-0133', payer: 'UnitedHealthcare', member: 'UHC77124590', lang: 'English', allergy: [], prescriber: D.md, therapist: D.ther, risk: 'Low', consents: { npp: 0, treat: 0 }, part2: false, email: 'priya.n@example.com' },
  ];
  const id: Record<string, string> = {}, rows: Record<string, any> = {};
  for (const [i, p] of P.entries()) {
    const r = await c.query(`INSERT INTO patients(mrn,first_name,last_name,dob,sex,pronouns,phone,email,addr,lang,payer,member,prescriber,therapist,risk,part2,is_demo,med_list,nka,created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,true,true,$17,$18) RETURNING *`,
      [`DEMO-${10231 + i}`, p.first, p.last, p.dob, p.sex, p.pron, p.phone, p.email, `${100 + i * 7} Demo Ln, Houston, TX 77083`, p.lang, p.payer, p.member, p.prescriber, p.therapist, p.risk, p.part2, !p.allergy.length, D.front]);
    id[p.k] = r.rows[0].id; rows[p.k] = r.rows[0];
    for (const a of p.allergy) await c.query("INSERT INTO patient_allergies(patient_id,allergen,kind,source,created_by,updated_by) VALUES ($1,$2,'drug','admission',$3,$3)", [id[p.k], a, D.md]);
    await c.query('UPDATE patients SET allergy=$2 WHERE id=$1', [id[p.k], p.allergy.length ? p.allergy.join(', ') : 'NKA']);
    for (const [key, ago] of Object.entries(p.consents)) {
      const form = key === 'part2c' ? 'part2' : key;
      await c.query(`INSERT INTO forms(patient_id,form,key,data,signer,via,at,by_user,by_name) VALUES ($1,$2,$3,'{}',$4,'paper',$5,$6,$7)`,
        [id[p.k], form, key, { type: 'Patient', name: `${p.first} ${p.last}`, rel: '' }, `${d(ago)}T15:00:00Z`, D.front, 'Tina Nguyen (demo) — scanned paper copy']);
    }
  }
  const dx: [string, string][] = [['p1', 'F33.1'], ['p1', 'F41.1'], ['p2', 'F31.81'], ['p3', 'F90.2'], ['p3', 'F41.1'], ['p4', 'F43.10'], ['p4', 'F11.20'], ['p5', 'F25.0'], ['p6', 'F42.2']];
  for (const [i, [k, code]] of dx.entries()) await c.query('INSERT INTO diagnoses(patient_id,code,rank,added_by) VALUES ($1,$2,$3,$4)', [id[k], code, i + 1, D.md]);

  const meds: [string, string, string, string, string, number][] = [
    ['p1', 'Sertraline', '100 mg', 'Take 1 tablet by mouth daily', D.md, -180], ['p1', 'Trazodone', '50 mg', 'Take 1 tablet by mouth at bedtime', D.md, -90],
    ['p2', 'Lithium carbonate', '300 mg', 'Take 1 capsule by mouth twice daily', D.md, -500], ['p2', 'Quetiapine', '100 mg', 'Take 1 tablet by mouth at bedtime', D.md, -300],
    ['p3', 'Lisdexamfetamine', '40 mg', 'Take 1 capsule by mouth every morning', D.np, -120], ['p4', 'Buprenorphine/naloxone', '8/2 mg film', 'Dissolve 1 film under the tongue daily', D.np, -190],
    ['p4', 'Prazosin', '2 mg', 'Take 1 capsule by mouth at bedtime', D.np, -60], ['p5', 'Olanzapine', '15 mg', 'Take 1 tablet by mouth at bedtime', D.md, -700], ['p6', 'Fluoxetine', '20 mg', 'Take 1 capsule by mouth daily', D.md, -400],
  ];
  for (const [k, name, str, sig, by, ago] of meds)
    await c.query("INSERT INTO patient_medications(patient_id,name,strength,directions,prescriber,start_date,source,created_by,updated_by) VALUES ($1,$2,$3,$4,$5,$6,'admission',$7,$7)", [id[k], name, str, sig, provName[by], d(ago), by]);
  for (const k of Object.keys(id)) await c.query(`UPDATE patients p SET meds = coalesce((SELECT string_agg(name || ' ' || strength, ', ') FROM patient_medications WHERE patient_id=p.id),'') WHERE id=$1`, [id[k]]);

  const labs: [string, string, string, number][] = [['p2', 'Lithium level', '0.7 mEq/L', -200], ['p2', 'BMP / creatinine', 'Cr 0.9 mg/dL', -200], ['p2', 'TSH', '2.1 mIU/L', -200], ['p5', 'Weight / BMI', '212 lb / BMI 31.3', -40], ['p5', 'Hemoglobin A1c', '6.0%', -420], ['p5', 'Lipid panel', 'LDL 141', -420], ['p4', 'Urine drug screen', 'Bup +, otherwise negative', -20], ['p3', 'BP / HR', '124/78, HR 88', -60], ['p2', 'Weight / BMI', '188 lb / BMI 27.0', -30], ['p2', 'Hemoglobin A1c', '5.6%', -200], ['p2', 'Lipid panel', 'LDL 118', -200]];
  for (const [k, test, value, ago] of labs) await c.query('INSERT INTO labs(patient_id,test,value,date,by_user) VALUES ($1,$2,$3,$4,$5)', [id[k], test, value, d(ago), D.md]);

  // Assessments: answers chosen to land on the intended totals.
  const spread = (total: number, n: number, max: number) => { const a = Array(n).fill(0); let t = total; for (let i = 0; t > 0; i = (i + 1) % n) { if (i === 8 && n === 9) continue; if (a[i] < max) { a[i]++; t--; } } return a; };
  const asm: [string, keyof typeof ASSESS, number[], number][] = [
    ['p1', 'PHQ9', spread(18, 9, 3), -90], ['p1', 'PHQ9', spread(14, 9, 3), -60], ['p1', 'PHQ9', spread(11, 9, 3), -30], ['p1', 'GAD7', spread(15, 7, 3), -90], ['p1', 'GAD7', spread(12, 7, 3), -30],
    ['p4', 'CSSRS', [1, 1, 0, 0, 0, 0], -14], ['p4', 'PHQ9', spread(16, 9, 3), -14], ['p2', 'PHQ9', spread(7, 9, 3), -100], ['p2', 'AIMS', [0, 0, 0, 0, 0, 0, 0], -200], ['p5', 'AIMS', [1, 1, 0, 0, 0, 0, 0], -90], ['p3', 'GAD7', spread(9, 7, 3), -45], ['p5', 'PHQ9', spread(6, 9, 3), -21],
  ];
  for (const [k, type, ans, ago] of asm) {
    const s = (ASSESS[type] as any).score(ans, patientOut(rows[k]));
    await c.query('INSERT INTO assessments(patient_id,type,date,score,band,lvl,answers,via,by_user,by_name) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [id[k], type, d(ago), s.s, s.band, s.lvl, ans, 'staff', D.md, provName[D.md]]);
  }

  const appt = async (k: string, date: string, time: string, type: string, mode: string, prov: string, status = 'Scheduled', source = 'Staff') =>
    (await c.query('INSERT INTO appointments(patient_id,date,time,dur,type,mode,prov,status,source,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id', [id[k], date, time, Number(apptRef(type)[2]), type, mode, prov, status, source, D.front])).rows[0].id;
  const T = today();
  await appt('p2', T, '08:30', 'Medication management', 'In person', D.md); await appt('p1', T, '09:00', 'Individual therapy (53+ min)', 'Telehealth — video', D.ther);
  await appt('p6', T, '10:00', 'Initial psychiatric evaluation', 'In person', D.md); await appt('p3', T, '11:00', 'Medication management (brief)', 'Telehealth — video', D.np);
  await appt('p4', T, '13:00', 'Individual therapy (45 min)', 'In person', D.ther); await appt('p5', T, '14:30', 'Medication management', 'In person', D.md);
  await appt('p4', d(1), '10:00', 'Medication management', 'In person', D.np); await appt('p1', d(1), '15:00', 'Medication management', 'Telehealth — video', D.md);
  await appt('p6', d(3), '14:00', 'Therapy intake', 'Telehealth — video', D.ther, 'Requested', 'Portal');
  await appt('p3', d(-3), '11:00', 'Medication management (brief)', 'Telehealth — video', D.np, 'No-show');

  const sign = async (k: string, type: string, ago: number, prov: string, data: any, claim: { status: string; denial?: string; ack?: any }, apptType: string) => {
    const date = d(ago), full = { ...BASE, ...data };
    const ap = await appt(k, date, data.start || '09:00', apptType, full.mode, prov, 'Completed');
    const p = patientOut(rows[k], { consents: Object.fromEntries(Object.entries(P.find((x) => x.k === k)!.consents).map(([x, v]) => [x, d(v)])) });
    const cpt = cptFor({ type, data: full });
    const at = `${date}T22:00:00Z`;
    const text = noteText({ type, data: full, date }, { patient: p, meds: [], provName: provName[prov], signed: { by: provName[prov], at: `${date} 5:00 PM` } });
    const n = await c.query(`INSERT INTO notes(patient_id,appt_id,type,date,prov,data,status,cpt,signed_by,signed_at,note_text,note_sha256,created_by) VALUES ($1,$2,$3,$4,$5,$6,'signed',$7,$5,$8,$9,$10,$5) RETURNING id`,
      [id[k], ap, type, date, prov, full, cpt, at, text, createHash('sha256').update(text).digest('hex')]);
    const [pos, mod] = POS[full.mode as keyof typeof POS];
    const charge = r2(cpt.reduce((s: number, x: string) => s + (FEES[x as keyof typeof FEES] ?? 0), 0));
    const paid = claim.status === 'Paid';
    const allowed = paid ? r2(charge * 0.72) : null, pt = paid ? (rows[k].payer.startsWith('BCBS') ? 30 : r2((allowed as number) * 0.2)) : null;
    const cl = await c.query(`INSERT INTO claims(note_id,patient_id,payer,member,pos,modifier,cpt,dx,charge,status,denial,ack,allowed,paid,pt,adj,stedi) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING id`,
      [n.rows[0].id, id[k], rows[k].payer, rows[k].member, pos, mod, cpt, full.dx, charge, claim.status, claim.denial ?? '', claim.ack ?? null, allowed, paid ? r2((allowed as number) - (pt as number)) : null, pt,
        JSON.stringify(paid ? [{ group: 'CO', code: '45', amount: r2(charge - (allowed as number)) }, { group: 'PR', code: rows[k].payer.startsWith('BCBS') ? '3' : '2', amount: pt }] : claim.status === 'Denied' ? [{ group: 'CO', code: '16', amount: charge }] : []),
        claim.status === 'Ready' ? {} : { id: 'sim_demo_' + k + ago, at, simulated: true }]);
    if (paid && pt) await c.query("INSERT INTO ledger(patient_id,kind,amount,claim_id,ref,date,by_user) VALUES ($1,'patient_resp',$2,$3,'Demo ERA',$4,$5)", [id[k], pt, cl.rows[0].id, d(ago + 14), D.bill]);
    return n.rows[0].id;
  };
  const tele = { mode: 'Telehealth — video', tele_loc: 'Home — Houston, TX', tele_ec: true };
  await sign('p1', 'THER', -7, D.ther, { ...tele, stype: 'Individual', start: '09:00', end: '09:55', focus: ['Depression', 'Coping skills'], modality: ['CBT'], interv: ['Cognitive restructuring', 'Behavioral activation'], engage: 'Engaged and receptive', progress: 'Some progress', dx: ['F33.1', 'F41.1'], mse_mood: 'Depressed', mse_affect: 'Constricted', hw: 'Activity log, 3 pleasant activities' }, { status: 'Paid' }, 'Individual therapy (53+ min)');
  await sign('p2', 'MED', -30, D.md, { ptype: 'Established', mdm: 'Moderate', response: 'Improved', adher: 'Taking as prescribed', se: ['Tremor'], dx: ['F31.81'], plan: ['Continue current regimen', 'Labs ordered'], labs: ['Lithium level', 'BMP / creatinine'], fu: '4 weeks', start: '08:30' }, { status: 'Paid' }, 'Medication management');
  await sign('p4', 'THER', -14, D.ther, { stype: 'Individual', start: '13:00', end: '13:47', focus: ['Trauma'], modality: ['TF-CBT'], interv: ['Psychoeducation', 'Relaxation / breathing', 'Safety planning'], progress: 'Some progress', risk_si: 'Passive death wish', risk_level: 'Moderate', risk_sp: true, risk_988: true, dx: ['F43.10', 'F11.20'] }, { status: 'Accepted', ack: { status: 'Accepted', code: 'A2:20', text: 'Accepted for processing by payer', source: 'simulated' } }, 'Individual therapy (45 min)');
  await sign('p5', 'MED', -21, D.md, { ptype: 'Established', mdm: 'Moderate', addon: true, addon_min: '20', response: 'No change', se: ['Weight gain'], dx: ['F25.0'], start: '14:30' }, { status: 'Denied', denial: 'CO-16 Claim/service lacks information or has submission/billing errors' }, 'Medication management');
  await sign('p3', 'MED', -30, D.np, { ...tele, ptype: 'Established', mdm: 'Low', response: 'Improved', se: ['Decreased appetite'], dx: ['F90.2'], start: '11:00' }, { status: 'Ready' }, 'Medication management (brief)');
  await c.query('INSERT INTO notes(patient_id,type,date,prov,data,created_by) VALUES ($1,$2,$3,$4,$5,$4)', [id.p4, 'THER', d(-2), D.ther, { mode: 'In person', stype: 'Individual', start: '13:00', end: '13:50', focus: ['Trauma', 'Substance use'], dx: ['F43.10', 'F11.20'] }]);

  const plan = async (k: string, start: number, review: number, problems: any[]) => c.query('INSERT INTO treatment_plans(patient_id,start,review,problems,sig,updated_by) VALUES ($1,$2,$3,$4,$5,$6)', [id[k], d(start), d(review), JSON.stringify(problems), { pt: d(start), cl: d(start), part: true, clBy: provName[D.ther] }, D.ther]);
  await plan('p1', -80, 10, [{ id: 'pr1', dx: 'F33.1', goal: 'Reduce depressive symptoms (PHQ-9 below 10)', objs: ['Complete behavioral activation log 5 of 7 days', 'Identify and challenge 2 negative thoughts per week'], ints: ['CBT', 'Medication management'], freq: 'Weekly', target: d(10) }, { id: 'pr2', dx: 'F41.1', goal: 'Reduce anxiety (GAD-7 below 10)', objs: ['Practice breathing / relaxation daily'], ints: ['CBT', 'Mindfulness'], freq: 'Weekly', target: d(10) }]);
  await plan('p4', -100, -10, [{ id: 'pr3', dx: 'F43.10', goal: 'Reduce trauma symptoms and improve daily functioning', objs: ['Use grounding skills when triggered'], ints: ['TF-CBT'], freq: 'Weekly', target: d(-10) }, { id: 'pr4', dx: 'F11.20', goal: 'Maintain abstinence from non-prescribed opioids', objs: ['Attend all MAT visits', 'Negative UDS for non-prescribed substances'], ints: ['Medication management', 'Motivational interviewing'], freq: 'Every 2 weeks', target: d(-10) }]);

  const tasks: [string, string, string][] = [['Refill request', 'p1', 'Pharmacy request: Sertraline 100 mg #30 — H-E-B Pharmacy #412'], ['Lab result', 'p5', 'Hemoglobin A1c 6.1% received — review and acknowledge'], ['Prior authorization', 'p3', 'Aetna requires PA for Lisdexamfetamine 40 mg — submit with diagnosis and prior trials'], ['Portal message', 'p1', '“Can we move Thursday’s session to video?”'], ['Care coordination', 'p4', 'Request records from prior OTP — Part 2 consent on file'], ['Online booking request', 'p6', 'Therapy intake — confirm on the schedule']];
  for (const [type, k, text] of tasks) await c.query('INSERT INTO tasks(type,patient_id,text) VALUES ($1,$2,$3)', [type, id[k], text]);
  await c.query("INSERT INTO portal_messages(patient_id,sender,by_name,text,at) VALUES ($1,'patient','Maria Delgado','Can we move Thursday’s session to video?', now() - interval '1 day')", [id.p1]);
  await c.query("INSERT INTO portal_accounts(patient_id,email,password_hash,status,epoch,last_login_at,created_by) VALUES ($1,$2,$3,'active',1,now() - interval '7 days',$4)", [id.p1, DEMO_PORTAL.email, await hashPassword(DEMO_PORTAL.password), D.front]);
  await c.query("INSERT INTO portal_accounts(patient_id,email,status,code_hash,code_expires,created_by) VALUES ($1,$2,'invited',$3,$4,$5)", [id.p6, 'priya.n@example.com', codeHash(DEMO_PORTAL.inviteCode), d(14), D.front]);
  await c.query(`INSERT INTO eligibility_checks(patient_id,dos,payer,payer_id,status,summary,simulated,by_user,at) VALUES ($1,$2,'BCBS of Texas','84980','Active',$3,true,$4, now() - interval '9 days')`,
    [id.p1, d(-9), { status: 'Active', plan: 'BCBS of Texas PPO', copay: 30, coins: 0, ded: 1500, dedRem: 0, oopRem: 4210, limits: [] }, D.front]);
  await c.query("INSERT INTO pharmacies(name,street,city,state,zip,phone,fax,is_demo,created_by) VALUES ('H-E-B Pharmacy #412 (demo)','6055 S Gessner Rd','Houston','TX','77036','(713) 555-0400','+17135550401',true,$1)", [D.front]);

  // Training only: Stedi's documentation billing NPI so simulated claims can be submitted. Replace before go-live.
  await c.query("INSERT INTO settings(key,value) VALUES ('stedi', $1) ON CONFLICT (key) DO NOTHING", [{ npi: '1999999984' }]);
  await audit(c, actor, 'Demo data loaded', `${P.length} fictional patients (MRN DEMO-…), ${users.length} demo staff`);
  return { patients: P.length };
}

/** Deletes every demo patient and everything attached to them, then locks demo loading for go-live. */
export async function purgeDemo(c: pg.PoolClient, actor: Actor) {
  await c.query('SELECT pg_advisory_xact_lock(727004)');
  await c.query("SET LOCAL velox.purge_demo = 'on'");
  const ids = (await c.query('SELECT id FROM patients WHERE is_demo')).rows.map((r) => r.id);
  const keys = (await c.query('SELECT blob_key FROM files WHERE patient_id = ANY($1)', [ids])).rows.map((r) => r.blob_key);
  const del = async (sql: string) => (await c.query(sql, [ids])).rowCount ?? 0;
  const eraIds = (await c.query('SELECT DISTINCT era_id FROM claims WHERE patient_id = ANY($1) AND era_id IS NOT NULL', [ids])).rows.map((r) => r.era_id);
  const counts = {
    ledger: await del('DELETE FROM ledger WHERE patient_id = ANY($1)'),
    claims: await del('DELETE FROM claims WHERE patient_id = ANY($1)'),
    eras: (await c.query("DELETE FROM eras e WHERE id = ANY($1) AND NOT EXISTS (SELECT 1 FROM claims x WHERE x.era_id = e.id)", [eraIds])).rowCount ?? 0,
    eligibility: await del('DELETE FROM eligibility_checks WHERE patient_id = ANY($1)'),
    psychotherapyNotes: await del('DELETE FROM psychotherapy_notes WHERE note_id IN (SELECT id FROM notes WHERE patient_id = ANY($1))'),
    addenda: await del('DELETE FROM addenda WHERE note_id IN (SELECT id FROM notes WHERE patient_id = ANY($1))'),
    notes: await del('DELETE FROM notes WHERE patient_id = ANY($1)'),
    appointments: await del('DELETE FROM appointments WHERE patient_id = ANY($1)'),
    assessments: await del('DELETE FROM assessments WHERE patient_id = ANY($1)'),
    labs: await del('DELETE FROM labs WHERE patient_id = ANY($1)'),
    diagnoses: await del('DELETE FROM diagnoses WHERE patient_id = ANY($1)'),
    plans: await del('DELETE FROM treatment_plans WHERE patient_id = ANY($1)'),
    formRequests: await del('DELETE FROM form_requests WHERE patient_id = ANY($1)'),
    forms: await del('DELETE FROM forms WHERE patient_id = ANY($1)'),
    tasks: await del('DELETE FROM tasks WHERE patient_id = ANY($1)'),
    messages: await del('DELETE FROM portal_messages WHERE patient_id = ANY($1)'),
    portalAccounts: await del('DELETE FROM portal_accounts WHERE patient_id = ANY($1)'),
    medications: await del('DELETE FROM patient_medications WHERE patient_id = ANY($1)'),
    prescriptionPdfs: await del('DELETE FROM prescription_pdfs WHERE prescription_id IN (SELECT id FROM prescriptions WHERE patient_id = ANY($1))'),
    prescriptions: await del('DELETE FROM prescriptions WHERE patient_id = ANY($1)'),
    allergies: await del('DELETE FROM patient_allergies WHERE patient_id = ANY($1)'),
    cards: await del('UPDATE patients SET card_front=NULL, card_back=NULL WHERE id = ANY($1)'),
    files: await del('DELETE FROM files WHERE patient_id = ANY($1)'),
    patients: await del('DELETE FROM patients WHERE id = ANY($1)'),
    pharmacies: (await c.query('DELETE FROM pharmacies p WHERE is_demo AND NOT EXISTS (SELECT 1 FROM prescriptions r WHERE r.pharmacy_id=p.id) AND NOT EXISTS (SELECT 1 FROM patients x WHERE x.pharmacy_id=p.id)')).rowCount ?? 0,
  };
  const demoUsers = (await c.query('SELECT id FROM users WHERE is_demo')).rows.map((r) => r.id);
  await c.query('DELETE FROM erx_prescribers WHERE user_id = ANY($1)', [demoUsers]);
  let usersRemoved = 0, usersDeactivated = 0;
  for (const uid of demoUsers) {
    await c.query('SAVEPOINT du');
    try { await c.query('DELETE FROM passkeys WHERE user_id=$1', [uid]); await c.query('DELETE FROM users WHERE id=$1', [uid]); await c.query('RELEASE SAVEPOINT du'); usersRemoved++; }
    catch { await c.query('ROLLBACK TO SAVEPOINT du'); await c.query('UPDATE users SET active=false, session_epoch=session_epoch+1 WHERE id=$1', [uid]); usersDeactivated++; }
  }
  await c.query("UPDATE settings SET value = value - 'npi' WHERE key = 'stedi' AND value->>'npi' = '1999999984'");
  await c.query("INSERT INTO settings(key,value) VALUES ('golive',$1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", [{ at: new Date().toISOString(), by: actor.name }]);
  await audit(c, actor, 'Demo data purged for go-live', Object.entries({ ...counts, usersRemoved, usersDeactivated }).map(([k, v]) => `${k} ${v}`).join(', '));
  return { ...counts, usersRemoved, usersDeactivated, blobKeys: keys };
}

export async function removePurgedBlobs(keys: string[]) { return deleteBlobs(keys); }
