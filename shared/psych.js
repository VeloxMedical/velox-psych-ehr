/* Velox Psych EHR: clinical and billing rules shared by the browser and the API. No PHI is stored here. */
export const PRACTICE={legal:'Velox Psychiatric Management, LLC',dba:'Velox Psychiatric and Mental Health Clinic',addr:'13625 Beechnut St, Suite C, Houston, TX 77083',phone:'(832) 802-0033',fax:'(832) 743-1067'};
export const DX=[['F32.0','Major depressive disorder, single episode, mild'],['F32.1','Major depressive disorder, single episode, moderate'],['F32.2','Major depressive disorder, single episode, severe w/o psychotic features'],['F33.1','Major depressive disorder, recurrent, moderate'],['F33.2','Major depressive disorder, recurrent, severe w/o psychotic features'],['F34.1','Persistent depressive disorder (dysthymia)'],['F41.1','Generalized anxiety disorder'],['F41.0','Panic disorder'],['F40.10','Social anxiety disorder'],['F43.10','Post-traumatic stress disorder'],['F43.23','Adjustment disorder with mixed anxiety and depressed mood'],['F42.2','Obsessive-compulsive disorder, mixed obsessional thoughts and acts'],['F31.81','Bipolar II disorder'],['F31.32','Bipolar disorder, current episode depressed, moderate'],['F31.9','Bipolar disorder, unspecified'],['F25.0','Schizoaffective disorder, bipolar type'],['F20.9','Schizophrenia, unspecified'],['F90.2','ADHD, combined type'],['F90.0','ADHD, predominantly inattentive type'],['F60.3','Borderline personality disorder'],['F51.01','Primary insomnia'],['F10.20','Alcohol dependence, uncomplicated (AUD moderate/severe)'],['F11.20','Opioid dependence, uncomplicated (OUD moderate/severe)'],['F12.20','Cannabis dependence, uncomplicated'],['F84.0','Autistic disorder'],['Z63.0','Problems in relationship with spouse or partner']];
export const dxName=c=>(DX.find(d=>d[0]===c)||[c,c])[1];

export const MEDS=[['Sertraline','SSRI','',['25 mg','50 mg','100 mg']],['Escitalopram','SSRI','',['5 mg','10 mg','20 mg']],['Fluoxetine','SSRI','',['10 mg','20 mg','40 mg']],['Venlafaxine ER','SNRI','',['37.5 mg','75 mg','150 mg']],['Duloxetine','SNRI','',['20 mg','30 mg','60 mg']],['Bupropion XL','NDRI','',['150 mg','300 mg']],['Mirtazapine','NaSSA','',['7.5 mg','15 mg','30 mg']],['Trazodone','SARI','',['50 mg','100 mg','150 mg']],['Buspirone','Anxiolytic','',['5 mg','10 mg','15 mg']],['Hydroxyzine HCl','Antihistamine','',['10 mg','25 mg','50 mg']],['Aripiprazole','Antipsychotic','',['2 mg','5 mg','10 mg','15 mg']],['Quetiapine','Antipsychotic','',['25 mg','50 mg','100 mg','200 mg']],['Olanzapine','Antipsychotic','',['5 mg','10 mg','15 mg','20 mg']],['Risperidone','Antipsychotic','',['0.5 mg','1 mg','2 mg','3 mg']],['Lurasidone','Antipsychotic','',['20 mg','40 mg','80 mg']],['Clozapine','Clozapine','',['25 mg','100 mg']],['Lithium carbonate','Lithium','',['150 mg','300 mg','450 mg ER']],['Lamotrigine','Lamotrigine','',['25 mg','100 mg','200 mg']],['Divalproex ER','Valproate','',['250 mg','500 mg']],['Prazosin','Alpha-1 blocker','',['1 mg','2 mg','5 mg']],['Propranolol','Beta blocker','',['10 mg','20 mg']],['Guanfacine ER','Alpha-2 agonist','',['1 mg','2 mg','3 mg']],['Atomoxetine','Non-stimulant','',['18 mg','40 mg','60 mg']],['Methylphenidate ER','Stimulant','C-II',['18 mg','27 mg','36 mg','54 mg']],['Amphetamine salts ER','Stimulant','C-II',['10 mg','20 mg','30 mg']],['Lisdexamfetamine','Stimulant','C-II',['20 mg','30 mg','40 mg','50 mg']],['Clonazepam','Benzodiazepine','C-IV',['0.5 mg','1 mg'],1],['Lorazepam','Benzodiazepine','C-IV',['0.5 mg','1 mg'],1],['Alprazolam','Benzodiazepine','C-IV',['0.25 mg','0.5 mg','1 mg'],1],['Zolpidem','Hypnotic','C-IV',['5 mg','10 mg']],['Buprenorphine/naloxone','Opioid use disorder tx','C-III',['2/0.5 mg film','8/2 mg film'],1],['Naltrexone','Opioid antagonist','',['50 mg']]];

export const MON={Antipsychotic:[['Weight / BMI',90],['Hemoglobin A1c',365],['Lipid panel',365],['AIMS',180]],Clozapine:[['ANC (per labeling schedule)',30],['Weight / BMI',90],['Hemoglobin A1c',365],['Lipid panel',365],['AIMS',180]],Lithium:[['Lithium level',180],['BMP / creatinine',180],['TSH',365]],Valproate:[['Valproate level',365],['CBC with platelets',180],['LFTs',180]],Stimulant:[['BP / HR',90]],'Opioid use disorder tx':[['Urine drug screen',30]]};

export const LABTESTS=[...new Set(Object.values(MON).flat().map(x=>x[0]).filter(x=>x!=='AIMS'))].concat(['CMP','CBC','Urine pregnancy test','EKG (QTc)','Vitamin D','Other']);

export const MODES=['In person','Telehealth — video','Telehealth — audio only'];
export const POS={'In person':['11',''],'Telehealth — video':['10','95'],'Telehealth — audio only':['10','93']};
export const FEES={'90791':200,'90792':250,'90832':90,'90834':130,'90837':180,'90833':75,'90836':100,'90838':130,'99203':150,'99204':230,'99205':300,'99213':110,'99214':160,'99215':220,'90846':120,'90847':130,'90853':60,'90839':250,'90840':120,'90785':20};

export const APPT=[['Initial psychiatric evaluation','EVAL',60],['Medication management','MED',30],['Medication management (brief)','MED',20],['Therapy intake','EVAL',60],['Individual therapy (53+ min)','THER',53],['Individual therapy (45 min)','THER',45],['Family therapy','THER',50],['Group therapy','THER',90],['Crisis session','CRISIS',60]];
export const apptRef=t=>APPT.find(a=>a[0]===t)||APPT[1];

const O4=[['Not at all',0],['Several days',1],['More than half the days',2],['Nearly every day',3]];
const YN=[['No',0],['Yes',1]];
const AIM=[['None',0],['Minimal',1],['Mild',2],['Moderate',3],['Severe',4]];
export const ASSESS={
PHQ9:{name:'PHQ-9 Depression',max:27,opts:O4,head:'Over the last 2 weeks, how often have you been bothered by…',items:['Little interest or pleasure in doing things','Feeling down, depressed, or hopeless','Trouble falling or staying asleep, or sleeping too much','Feeling tired or having little energy','Poor appetite or overeating','Feeling bad about yourself — or that you are a failure or have let yourself or your family down','Trouble concentrating on things, such as reading or watching television','Moving or speaking so slowly that others could notice — or being so fidgety or restless that you move around more than usual','Thoughts that you would be better off dead, or of hurting yourself in some way'],
 score(a){const s=a.reduce((x,y)=>x+y,0);const b=s<5?['Minimal',0]:s<10?['Mild',1]:s<15?['Moderate',2]:s<20?['Moderately severe',3]:['Severe',3];return {s,band:b[0],lvl:b[1],flag:a[8]>0?'Item 9 positive — complete C-SSRS screen':''}}},
GAD7:{name:'GAD-7 Anxiety',max:21,opts:O4,head:'Over the last 2 weeks, how often have you been bothered by…',items:['Feeling nervous, anxious, or on edge','Not being able to stop or control worrying','Worrying too much about different things','Trouble relaxing','Being so restless that it is hard to sit still','Becoming easily annoyed or irritable','Feeling afraid, as if something awful might happen'],
 score(a){const s=a.reduce((x,y)=>x+y,0);const b=s<5?['Minimal',0]:s<10?['Mild',1]:s<15?['Moderate',2]:['Severe',3];return {s,band:b[0],lvl:b[1]}}},
CSSRS:{name:'C-SSRS Screener',max:3,opts:YN,head:'Columbia Suicide Severity Rating Scale — screen version. Past month unless noted.',items:['Have you wished you were dead or wished you could go to sleep and not wake up?','Have you had any actual thoughts of killing yourself?','Have you been thinking about how you might do this?','Have you had these thoughts and had some intention of acting on them?','Have you started to work out, or worked out, the details of how to kill yourself? Do you intend to carry out this plan?','Have you done anything, started to do anything, or prepared to do anything to end your life? (past 3 months)'],
 score(a){const l=(a[3]||a[4]||a[5])?3:a[2]?2:(a[0]||a[1])?1:0;return {s:l,band:['No risk identified','Low risk','Moderate risk','High risk'][l],lvl:l,flag:l===3?'High risk — immediate safety evaluation, consider ED / higher level of care':l===2?'Moderate risk — safety plan and close follow-up':''}}},
AUDITC:{name:'AUDIT-C Alcohol',max:12,head:'Alcohol use, past year.',items:[{q:'How often do you have a drink containing alcohol?',o:[['Never',0],['Monthly or less',1],['2–4 times a month',2],['2–3 times a week',3],['4+ times a week',4]]},{q:'How many standard drinks do you have on a typical day when drinking?',o:[['1–2',0],['3–4',1],['5–6',2],['7–9',3],['10+',4]]},{q:'How often do you have 6 or more drinks on one occasion?',o:[['Never',0],['Less than monthly',1],['Monthly',2],['Weekly',3],['Daily or almost daily',4]]}],
 score(a,p){const s=a.reduce((x,y)=>x+y,0);const t=p&&p.sex==='Female'?3:4;return {s,band:s>=t?'Positive screen':'Negative screen',lvl:s>=t?(s>=8?3:2):0}}},
AIMS:{name:'AIMS (tardive dyskinesia)',max:28,opts:AIM,head:'Abnormal Involuntary Movement Scale — rate highest severity observed.',items:['Muscles of facial expression','Lips and perioral area','Jaw','Tongue','Upper extremities (arms, wrists, hands, fingers)','Lower extremities (legs, knees, ankles, toes)','Neck, shoulders, hips'],
 score(a){const s=a.reduce((x,y)=>x+y,0);const pos=a.some(v=>v>=3)||a.filter(v=>v>=2).length>=2;return {s,band:pos?'Positive — possible TD':'Negative',lvl:pos?3:s>0?1:0,flag:pos?'Positive AIMS — evaluate for tardive dyskinesia':''}}}};
export const itemQ=it=>typeof it==='string'?it:it.q;

export const MSE=[['mse_app','Appearance',['Well-groomed','Casually dressed','Disheveled','Poor hygiene','Bizarre attire']],['mse_beh','Behavior',['Calm and cooperative','Restless','Agitated','Guarded','Withdrawn','Psychomotor retardation']],['mse_eye','Eye contact',['Good','Fair','Poor']],['mse_speech','Speech',['Normal rate, volume, and tone','Pressured','Slowed','Soft','Loud','Monotone']],['mse_mood','Mood',['Euthymic','Depressed','Anxious','Irritable','Euphoric','Angry']],['mse_affect','Affect',['Full range, congruent','Constricted','Blunted','Flat','Labile','Incongruent']],['mse_proc','Thought process',['Linear and goal-directed','Circumstantial','Tangential','Flight of ideas','Loose associations','Thought blocking']],['mse_cont','Thought content',['No abnormalities','Ruminations','Obsessions','Paranoid ideation','Delusions','Ideas of reference','Excessive guilt'],'multi'],['mse_perc','Perception',['No hallucinations','Auditory hallucinations','Visual hallucinations','Responding to internal stimuli']],['mse_orient','Orientation',['Alert and oriented x4','Oriented x3','Disoriented']],['mse_cog','Memory / cognition',['Grossly intact','Mildly impaired','Impaired']],['mse_ins','Insight',['Good','Fair','Poor']],['mse_jud','Judgment',['Good','Fair','Poor']]];
export const SI=['Denies','Passive death wish','Active, without plan','Active, with plan or intent'];
export const HI=['Denies','Present, without plan','Present, with plan'];
export const RF=['Prior attempt','Recent loss','Substance use','Firearm access','Chronic pain / illness','Social isolation','Hopelessness','Impulsivity','Recent psychiatric discharge','Family history of suicide'];
export const PF=['Supportive family / friends','Children at home','Future orientation','Religious / spiritual beliefs','Engaged in treatment','Reasons for living','Problem-solving skills'];
const F=(k,l,t,o,x={})=>({k,l,t,o,...x});
const VISIT=F('mode','Visit mode','seg',MODES,{req:1});
export const TPL={
EVAL:{name:'Psychiatric Diagnostic Evaluation',short:'Diagnostic eval',secs:[
 {t:'Visit',f:[VISIT,F('evalcpt','Evaluation type','seg',['90792 — with medical services','90791 — without medical services']),F('informant','Information obtained from','multi',['Patient','Family / caregiver','Prior records','Referral source']),F('ic','Interactive complexity present (+90785)','chk')]},
 {t:'Chief complaint & HPI',f:[F('referral','Referred by','sel',['Self','Primary care','Hospital discharge','Therapist','Court / legal','School','Insurance / EAP']),F('cc','Chief complaint (patient words)','text',null,{req:1}),F('ros','Psychiatric review of systems — current symptoms','multi',['Depressed mood','Anhedonia','Sleep disturbance','Appetite change','Low energy','Poor concentration','Hopelessness','Excessive worry','Panic attacks','Irritability','Elevated mood','Decreased need for sleep','Racing thoughts','Impulsivity','Hallucinations','Paranoia','Trauma re-experiencing','Avoidance','Hypervigilance','Obsessions','Compulsions','Inattention','Hyperactivity','Restrictive or binge eating']),F('dur','Duration','sel',['< 2 weeks','2 weeks – 3 months','3 – 12 months','1 – 5 years','> 5 years','Lifelong']),F('hpi','HPI details','area')]},
 {t:'Psychiatric history',f:[F('priordx','Prior diagnoses','multi',['None','Depression','Anxiety','Bipolar','Psychotic disorder','PTSD','ADHD','Substance use disorder','Personality disorder']),F('hosp','Psychiatric hospitalizations','seg',['None','1','2–3','4+']),F('attempts','Suicide attempts','seg',['None','1','2+']),F('selfharm','Self-harm','seg',['Never','Past','Within 6 months']),F('priormeds','Past medication trials','multi',['None','SSRI','SNRI','Bupropion','TCA / MAOI','Antipsychotic','Mood stabilizer','Benzodiazepine','Stimulant']),F('therapyhx','Prior therapy','seg',['None','Helpful','Not helpful','Currently in therapy'])]},
 {t:'Substance use',f:[F('alc','Alcohol','sel',['None','Social / occasional','Weekly','Daily','Binge pattern'],{det:1}),F('tob','Tobacco / nicotine','sel',['None','Former','Current — cigarettes','Current — vape','Current — smokeless'],{det:1}),F('thc','Cannabis','sel',['None','Past','Occasional','Daily'],{det:1}),F('stim','Stimulants / cocaine / methamphetamine','sel',['None','Past','Current'],{det:1}),F('opi','Opioids (non-prescribed)','sel',['None','Past','Current'],{det:1}),F('sed','Sedatives / benzodiazepines (non-prescribed)','sel',['None','Past','Current'],{det:1}),F('hall','Hallucinogens / other','sel',['None','Past','Current'],{det:1}),F('sudtx','Prior SUD treatment','seg',['None','Outpatient','Residential','MAT / OTP'],{det:1})]},
 {t:'Medical, social & family history',f:[F('medhx','Medical history','multi',['None','Hypertension','Diabetes','Thyroid disease','Seizures','Cardiac / arrhythmia','Chronic pain','Head injury / TBI','Pregnant or postpartum','Sleep apnea']),F('living','Living situation','sel',['Alone','With partner / spouse','With family','With roommates','Group home','Unhoused']),F('work','Employment / school','sel',['Employed full time','Employed part time','Student','Unemployed','Disabled','Retired']),F('trauma','Trauma history','seg',['Denies','Reports — not explored','Reports — explored']),F('support','Social support','seg',['Strong','Limited','None']),F('firearm','Firearm access','seg',['No','Yes — secured','Yes — unsecured']),F('famhx','Family psychiatric history','multi',['None known','Depression','Bipolar','Schizophrenia','Anxiety','Substance use','Suicide','ADHD'])]},
 {t:'Mental status exam',f:[F('mse','','mse')]},
 {t:'Risk assessment',f:[F('risk','','risk')]},
 {t:'Assessment & diagnosis',f:[F('dx','Diagnoses (ICD-10-CM / DSM-5-TR)','dx'),F('formulation','Clinical formulation','area')]},
 {t:'Plan',f:[F('plan','Plan','multi',['Start medication','Psychotherapy referral','Labs ordered','Safety plan completed','Informed consent for medication (risks, benefits, alternatives)','Patient education provided','Coordinate with PCP','Higher level of care discussed','Release of information obtained']),F('labs','Labs ordered','multi',['CBC','CMP','TSH','Lipid panel','Hemoglobin A1c','Urine drug screen','Lithium level','EKG (QTc)','Urine pregnancy test']),F('fu','Follow-up','sel',['1 week','2 weeks','4 weeks','6 weeks','8 weeks','12 weeks'])]}]},
MED:{name:'Medication Management',short:'Med management',secs:[
 {t:'Visit',f:[VISIT,F('ptype','Patient status','seg',['Established','New patient'],{req:1}),F('mdm','Medical decision making (E/M level)','seg',['Low','Moderate','High'],{req:1,help:'Low = stable chronic illness, low-risk management · Moderate = chronic illness with exacerbation or prescription drug management · High = severe exacerbation or decision about hospitalization / drug requiring intensive toxicity monitoring'}),F('addon','Psychotherapy performed with E/M (+add-on)','chk'),F('addon_min','Psychotherapy minutes (separate from E/M)','num'),F('ic','Interactive complexity present (+90785)','chk')]},
 {t:'Interval history',f:[F('response','Overall response since last visit','seg',['Much improved','Improved','No change','Worse','Much worse']),F('targets','Target symptoms','multi',['Depressed mood','Anxiety','Sleep','Mood swings','Irritability','Focus / attention','Psychosis','Cravings','Panic','Nightmares']),F('sleep','Sleep','sel',['Good','Fair','Poor — initial insomnia','Poor — middle insomnia','Hypersomnia']),F('appetite','Appetite','sel',['Normal','Decreased','Increased']),F('adher','Adherence','seg',['Taking as prescribed','Occasional missed doses','Frequently missing','Stopped on own']),F('se','Side effects','multi',['None reported','GI upset','Sedation','Weight gain','Sexual dysfunction','Activation / insomnia','Headache','Dizziness','Tremor','EPS / akathisia','Elevated BP / HR','Decreased appetite']),F('interval','Interval history details','area')]},
 {t:'Vitals',f:[F('bp','Blood pressure','text',null,{ph:'120/80'}),F('hr','Heart rate','num'),F('wt','Weight (lb)','num')]},
 {t:'Medication review',f:[F('medrev','','medrev'),F('pmp','Texas PMP (AwareRx) reviewed today','chk')]},
 {t:'Mental status exam',f:[F('mse','','mse')]},
 {t:'Risk assessment',f:[F('risk','','risk')]},
 {t:'Assessment & diagnosis',f:[F('dx','Diagnoses','dx'),F('assess','Assessment','area')]},
 {t:'Plan',f:[F('plan','Plan','multi',['Continue current regimen','Medication change as above','Labs ordered','Informed consent reviewed for changes','Side-effect counseling','Continue psychotherapy','Coordinate with therapist','Coordinate with PCP']),F('labs','Labs ordered','multi',['CBC','CMP','TSH','Lipid panel','Hemoglobin A1c','Urine drug screen','Lithium level','Valproate level','EKG (QTc)']),F('fu','Follow-up','sel',['1 week','2 weeks','4 weeks','6 weeks','8 weeks','12 weeks'])]}]},
THER:{name:'Psychotherapy Progress Note (DAP)',short:'Therapy note',secs:[
 {t:'Session',f:[VISIT,F('stype','Session type','seg',['Individual','Family (patient present)','Family (without patient)','Group']),F('start','Start time','time',null,{req:1}),F('end','End time','time',null,{req:1}),F('attend','Others present','text'),F('ic','Interactive complexity present (+90785)','chk')]},
 {t:'Data',f:[F('present','Presentation today','seg',['Same concerns','New stressor','Crisis / acute distress']),F('focus','Session focus','multi',['Depression','Anxiety','Trauma','Relationships','Grief / loss','Anger','Substance use','Work / school','Self-esteem','Coping skills','Parenting','Sleep']),F('data','Session content & observations','area')]},
 {t:'Interventions',f:[F('modality','Modality','multi',['CBT','DBT','ACT','Motivational interviewing','Psychodynamic','EMDR','Solution-focused','Supportive','TF-CBT','Exposure / ERP','Family systems'],{req:1}),F('interv','Interventions used','multi',['Cognitive restructuring','Behavioral activation','Exposure','Mindfulness','Distress tolerance skills','Emotion regulation skills','Psychoeducation','Role-play','Relaxation / breathing','Validation','Safety planning','Homework review'])]},
 {t:'Assessment',f:[F('engage','Patient response','seg',['Engaged and receptive','Partially engaged','Guarded','Resistant']),F('progress','Progress toward treatment plan goals','seg',['Significant progress','Some progress','No change','Regression'],{req:1}),F('assess','Assessment','area')]},
 {t:'Mental status exam',f:[F('mse','','mse')]},
 {t:'Risk assessment',f:[F('risk','','risk')]},
 {t:'Diagnosis',f:[F('dx','Diagnoses','dx')]},
 {t:'Plan',f:[F('hw','Homework assigned','text'),F('next','Next session','sel',['1 week','2 weeks','3 weeks','4 weeks','As scheduled']),F('plan','Plan','multi',['Continue current treatment plan','Update treatment plan','Refer for medication evaluation','Coordinate with psychiatrist','Increase session frequency','Group referral'])]},
 {t:'Psychotherapy notes (private)',f:[F('psynote','Process notes — kept separate from the record (HIPAA 45 CFR 164.501). Not released with the chart, not visible to billing.','area',null,{x:'private'})]}]},
CRISIS:{name:'Crisis Intervention Note',short:'Crisis note',secs:[
 {t:'Session',f:[VISIT,F('start','Start time','time',null,{req:1}),F('end','End time','time',null,{req:1}),F('precip','Precipitating event','area')]},
 {t:'Mental status exam',f:[F('mse','','mse')]},
 {t:'Risk assessment',f:[F('risk','','risk')]},
 {t:'Interventions',f:[F('cint','Crisis interventions','multi',['De-escalation','Safety plan created / updated','Lethal means counseling','Family / support contacted','988 Suicide & Crisis Lifeline information provided','Mobile crisis outreach contacted','Emergency department referral','Voluntary admission arranged','Emergency detention discussed']),F('dispo','Disposition','seg',['Safe to return home with safety plan','Released to family / support','Transferred to ED','Admitted inpatient','Emergency detention'])]},
 {t:'Diagnosis',f:[F('dx','Diagnoses','dx')]}]}};

export const fP=t=>({t:'p',x:t}),fK=(k,l)=>({t:'ack',k,l,req:1}),fTx=(k,l,req,pre)=>({t:'text',k,l,req,pre}),fA=(k,l,req)=>({t:'area',k,l,req}),fS=(k,l,o,req,pre)=>({t:'sel',k,l,o,req,pre}),fM=(k,l,o,req)=>({t:'multi',k,l,o,req}),fI=(k,l)=>({t:'init',k,l}),fY=(k,l,req)=>({t:'yn',k,l,req}),fDt=(k,l)=>({t:'date',k,l});
export const TMB='Texas Medical Board (physicians and physician assistants): P.O. Box 2018, Austin, TX 78768-2018 · 1-800-201-9353 · tmb.state.tx.us';
export const BHEC='Texas Behavioral Health Executive Council (counselors, social workers, psychologists, marriage and family therapists): 1801 Congress Ave., Suite 7.300, Austin, TX 78701 · 1-800-821-3205 · bhec.texas.gov';
export const BON='Texas Board of Nursing (nurse practitioners): bon.texas.gov';
export const FORMS=[
{id:'intake',key:'intake',title:'Patient Intake Questionnaire',basis:'Practice intake form',secs:[
 {h:'Contact & emergency',f:[fTx('emerg_name','Emergency contact name',1),fTx('emerg_rel','Relationship'),fTx('emerg_phone','Emergency contact phone',1),fTx('pcp','Primary care provider (name, phone)'),fTx('pharm','Preferred pharmacy'),fM('contact','It is OK to contact me by',['Voicemail','Text message','Email','Patient portal','Mail'])]},
 {h:'Reason for visit',f:[fA('reason','What brings you in today?',1),fM('concerns','Concerns',['Depression','Anxiety','Mood swings','Trauma','Sleep','Attention / focus','Substance use','Relationships','Grief','Hearing or seeing things others do not','Other']),fS('prior','Prior mental health treatment',['None','Therapy','Psychiatry','Both therapy and psychiatry','Psychiatric hospitalization'])]},
 {h:'Health',f:[fTx('meds','Current medications, including over-the-counter and supplements'),fTx('allergies','Allergies',0,p=>p.allergy||''),fM('medcond','Medical conditions',['None','High blood pressure','Diabetes','Thyroid','Seizures','Heart condition','Chronic pain','Head injury','Sleep apnea']),fS('preg','Pregnant or breastfeeding?',['No','Yes','Unsure','Not applicable'])]},
 {h:'Safety',f:[fY('safe','In the past month, have you had thoughts of harming yourself or someone else?',1),fY('firearm','Are there firearms in your home?',1)]},
 {h:'Legal representative & advance directives',f:[fY('lar','Do you have a guardian or legally authorized representative?'),fY('ad','Do you have a Declaration for Mental Health Treatment or Medical Power of Attorney?')]}]},
{id:'treat',key:'treat',title:'Consent to Treatment & Informed Consent for Services',basis:'Required elements of 22 TAC §681.35 (counselors), §465.11 (psychologists) and Texas social work rules; complaint notices per 22 TAC §177.2 (TMB) and BHEC',cosign:'clin',secs:[
 {h:'Services, goals and methods',f:[fP('Velox Psychiatric provides psychiatric evaluation, medication management, and individual, family and group psychotherapy, in person and by telehealth. Your goals and the methods used to reach them are set with you in a written treatment plan that is reviewed at least every 90 days.'),fK('a_svc','I understand the services offered, the goals of treatment, and the methods that may be used.')]},
 {h:'Fees and payment',f:[fP('Visits are billed to your health plan when you have coverage. Copays, deductibles and non-covered services are due at the time of service. Medicaid and CHIP members are not billed for covered services.'),fK('a_fee','I understand the costs of services and how payment will be handled.')]},
 {h:'Confidentiality and its limits',f:[fP('Your records are confidential under HIPAA and Texas Health & Safety Code Chapter 611. Information may be shared without your authorization only as the law allows, including: <b>suspected abuse or neglect</b> of a child, an elderly person, or a person with a disability, which we must report; <b>a probable risk of imminent physical injury</b> to you or others; a court order; treatment, payment and health care operations; and clinical supervision or consultation.'),fK('a_conf','I understand how my information is protected and the limits of confidentiality.')]},
 {h:'Supervision and who provides care',f:[fP('If your clinician is a provisionally licensed associate or works under delegation, their supervising professional is listed below. Some services may be delivered by another member of the care team.'),fTx('supervisor','Supervising clinician, if applicable (name, license, phone)')]},
 {h:'Records if a clinician leaves or is unable to practice',f:[fP(`Records are kept by ${'Velox Psychiatric Management, LLC'}, ${'13625 Beechnut St, Suite C, Houston, TX 77083'}. If a clinician dies, becomes incapacitated or stops practicing, the practice's custodian of records keeps your records and you may request copies at any time.`)]},
 {h:'Complaints',f:[fP(`${TMB}<br>${BHEC}<br>${BON}`),fK('a_comp','I received information on how to file a complaint with the state licensing boards.')]},
 {h:'Emergencies and your rights',f:[fP('This practice is not an emergency service. In a crisis call or text 988, call 911, or go to the nearest emergency room.'),fK('a_emerg','I understand this practice does not provide emergency services.'),fK('a_refuse','I may refuse or stop treatment at any time.'),fK('a_consent','I consent to psychiatric evaluation and treatment at Velox Psychiatric.')]}]},
{id:'npp',key:'npp',title:'Notice of Privacy Practices Acknowledgment',basis:'45 CFR §164.520; Texas Health & Safety Code §181.154 notice of electronic disclosure',secs:[
 {h:'Acknowledgment',f:[fP('Our Notice of Privacy Practices explains how your health information may be used and shared, and your rights. <b>Texas notice:</b> your protected health information may be disclosed electronically. Except for treatment, payment, health care operations, or as otherwise allowed by law, we will get your written authorization before disclosing it electronically.'),fS('copy','Copy provided by',['Paper','Email','Patient portal','Patient declined a copy'],1),fK('a_npp','I received or was offered a copy of the Notice of Privacy Practices.')]}]},
{id:'roi',key:'roi',title:'Authorization to Disclose Protected Health Information',basis:'Elements of the Texas Attorney General standard authorization, Health & Safety Code §181.154(d), and 45 CFR §164.508',link:['Official Texas AG form (PDF)','https://www.texasattorneygeneral.gov/files/agency/hb300_auth_form.pdf'],multi:1,secs:[
 {h:'Who and where',f:[fTx('from','Person or organization disclosing',1,()=> 'Velox Psychiatric Management, LLC'),fTx('to','Disclose to (name, address, phone or fax)',1),fS('dir','Direction',['Velox may send to the recipient','The recipient may send to Velox','Exchange both ways'],1)]},
 {h:'Information to release',f:[fM('info','Select the information',['All health information','Psychiatric evaluation','Progress notes (not psychotherapy notes)','Medication list','Lab results','Treatment plan','Diagnoses','Billing records'],1),fP('Specific authorization is needed for the sensitive information below. <b>Initial each item you authorize.</b> Psychotherapy notes are never released with this form.'),fI('i_mh','Mental health records'),fI('i_sud','Drug or alcohol / substance use treatment records'),fI('i_hiv','HIV / AIDS testing or treatment'),fI('i_gen','Genetic information')]},
 {h:'Purpose and expiration',f:[fM('purpose','Purpose',['Continuity of care','At my request','Insurance','Disability or benefits','Legal','School','Employment'],1),fS('exp','This authorization expires',['One year from signing','On the date below','When the stated purpose is complete'],1),fDt('expdate','Expiration date (if chosen above)')]},
 {h:'Your rights',f:[fP('You may revoke this authorization in writing at any time, except for information already released. Treatment, payment and eligibility do not depend on signing. Information released may be re-disclosed by the recipient and may no longer be protected by federal privacy law. You may receive a copy of this form.'),fK('a_rights','I have read and understand my rights.')]}]},
{id:'part2',key:'part2c',title:'Consent to Disclose Substance Use Disorder Records (42 CFR Part 2)',basis:'42 CFR Part 2, as amended by the 2024 final rule',multi:1,secs:[
 {h:'Disclosure',f:[fS('scope','Type of consent',['One-time disclosure to a named recipient','Treatment, payment and health care operations (TPO)','Other, described below'],1),fTx('to','Recipient(s) — name or class of recipients',1),fA('what','Description of SUD information to be disclosed (how much and what kind)',1),fTx('purpose','Purpose of the disclosure',1),fS('exp','Expires',['One year from signing','On a specific date or event','When I revoke it'],1)]},
 {h:'Your rights',f:[fP('You may revoke this consent at any time, in writing, except where action has already been taken. Treatment does not depend on signing. Part 2 records, and testimony about them, cannot be used in a civil, criminal, administrative or legislative proceeding against you without your specific consent or a court order.'),fK('a_rights','I understand this consent and my right to revoke it.')]}]},
{id:'medc',key:'medc',title:'Informed Consent for Psychoactive Medication',basis:'Elements of Texas Health & Safety Code §576.025 and 26 TAC §320.57. The HHSC form is mandatory in state hospitals, LMHA and crisis-unit settings; outpatient practices document the same elements.',multi:1,perMed:1,cosign:'rx',noPortal:1,secs:[
 {h:'Medication',f:[fS('med','Medication',(p,x)=>(x.meds||[]).map(m=>`${m.name}${m.strength?' '+m.strength:''}`).concat(['Other — enter below']),1),fTx('medother','Other medication (if not listed)'),fTx('dose','Dose range',0),fTx('cond','Specific condition to be treated',1,(p,x)=>{const d=(x.dx||[])[0];return d?`${d} ${dxName(d)}`:''})]},
 {h:'Information given to the patient',f:[fK('a_ben','The expected beneficial effects on my condition were explained.'),fK('a_not','The probable health and mental health consequences of not taking the medication were explained.'),fK('a_se','The probable clinically significant side effects and risks were explained.'),fM('risks','Specific risks reviewed',['Boxed warning','Weight / metabolic changes','Movement disorders / tardive dyskinesia','Sedation','Suicidal thoughts in young people','Dependence or withdrawal','Pregnancy / breastfeeding','Drug interactions','Lab monitoring needed']),fK('a_alt','Generally accepted alternatives, including no medication, were explained.'),fK('a_ref','I may refuse or withdraw consent at any time.'),fK('a_q','My questions were answered in language I understand.'),fS('lang','Information provided in',['English','Spanish','Through an interpreter'],1)]}]},
{id:'tele',key:'tele',title:'Telehealth Informed Consent',basis:'Texas Occupations Code ch. 111; Texas Medical Board rules, 22 TAC ch. 174; payer telehealth policies',secs:[
 {h:'About telehealth',f:[fP('Telehealth visits use secure video, or audio only when video is not possible, and follow the same standard of care as in-person visits. Risks include technology failure and privacy limits on your end. Sessions are not recorded without consent from everyone present.'),fTx('loc','Where you usually are during visits (address)',1),fTx('econtact','Local emergency contact and phone')]},
 {h:'Acknowledgments',f:[fK('a_risk','I understand the benefits and risks of telehealth.'),fK('a_priv','I will join from a private place and tell my clinician if anyone else is present.'),fK('a_loc','I will tell my clinician my location at the start of each visit so emergency help can be sent if needed.'),fK('a_ip','I may ask for an in-person visit instead.'),fK('a_audio','Audio-only visits may be used when video is not possible.')]}]},
{id:'minor',key:'minor',title:'Consent for Treatment of a Minor',basis:'Texas Family Code §§32.003–32.004 and §151.001; 22 TAC §681.35(c) (custody documents)',cosign:'clin',secs:[
 {h:'Consent',f:[fTx('child','Minor’s name',1,p=>`${p.first} ${p.last}`),fS('who','Consent given by',['Parent','Managing conservator','Guardian','DFPS medical consenter','Minor alone — Family Code §32.004 exception'],1),fM('basis','If the minor is consenting alone, the counseling is for',['Suicide prevention','Chemical addiction or dependency','Sexual, physical or emotional abuse']),fS('custody','Custody order or divorce decree',['Not applicable','Copy received and reviewed — kept in record','Requested, not yet received'],1)]},
 {h:'Records and medications',f:[fP('Parents and managing conservators generally may access a minor’s records unless a court order or law limits access. For a child in DFPS conservatorship, DFPS Form 4526 is required from the medical consenter for each new psychotropic medication.'),fK('a_auth','I have legal authority to consent to this minor’s treatment, or the minor is consenting under a Family Code exception.')]}]},
{id:'fin',key:'fin',title:'Financial Responsibility & Assignment of Benefits',basis:'Practice form; Medicaid and CHIP balance-billing rules',secs:[
 {h:'Coverage',f:[fTx('cov','Health plan',1,p=>p.payer),fTx('mem','Member ID',0,p=>p.member||'')]},
 {h:'Agreement',f:[fK('a_assign','I assign my insurance benefits for services to Velox Psychiatric Management, LLC.'),fK('a_release','I authorize release of the information needed to process my claims.'),fK('a_resp','I am responsible for copays, deductibles and non-covered services.'),fP('Late cancellations (under 24 hours) and missed visits may carry a fee. Medicaid and CHIP members are not charged for covered services or missed appointments.'),fK('a_policy','I understand the cancellation and missed-visit policy.')]}]},
{id:'csa',key:'csa',title:'Controlled Substance Agreement',basis:'Practice form; Texas Prescription Monitoring Program checks (Occupations Code §481.0764)',cosign:'rx',secs:[
 {h:'Agreement',f:[fTx('pharm','The one pharmacy I will use',1),fK('a_one','I will get controlled medications only from this practice and fill them only at the pharmacy above.'),fK('a_pmp','My prescription history in the Texas PMP will be reviewed.'),fK('a_uds','I will give urine drug screens when asked.'),fK('a_early','Early refills are not given, and lost or stolen medication may not be replaced.'),fK('a_store','I will store medication securely and never share or sell it.'),fK('a_drive','I will not drive or operate machinery if impaired.'),fK('a_end','Breaking this agreement may lead to tapering or stopping the medication.')]}]},
{id:'dmht',key:'dmht',title:'Declaration for Mental Health Treatment — status',basis:'Texas Civil Practice & Remedies Code ch. 137 (psychiatric advance directive)',link:['HHSC advance directive forms','https://www.hhs.texas.gov/regulations/forms/advance-directives'],staff:1,noPortal:1,secs:[
 {h:'Status',f:[fS('status','Status',['Has a declaration — copy in record','Has a declaration — copy requested','Information given — patient will complete','Information given — patient declined'],1),fP('A declaration must be signed by the patient before two qualifying witnesses (not the provider’s employees, relatives, or heirs). Providers must follow it, to the extent possible, if a court finds the patient lacks capacity.'),fA('notes','Notes (medication preferences, crisis contacts)')]}]},
{id:'mpoa',key:'mpoa',title:'Medical Power of Attorney — status',basis:'Texas Health & Safety Code §166.164',link:['HHSC Medical Power of Attorney form','https://www.hhs.texas.gov/regulations/forms/advance-directives/medical-power-attorney-mpoa'],staff:1,noPortal:1,secs:[
 {h:'Status',f:[fS('status','Status',['Copy in record','Copy requested','Information given — none'],1),fTx('agent','Agent name and phone')]}]}
,
/* ---------- additional patient forms ---------- */
{id:'rights',key:'rights',title:'Patient Rights & Responsibilities',basis:'45 CFR §§164.520–164.528 (HIPAA rights); Texas Health & Safety Code ch. 611 (mental health records); Section 1557 nondiscrimination notice (45 CFR §92.10)',secs:[
 {h:'Your rights',f:[fP('You have the right to: be treated with dignity and respect, free from discrimination based on race, color, national origin, sex, age, disability or religion; privacy and confidentiality within the limits explained in your consent to treatment; take part in planning your treatment and receive information about your diagnosis, treatment options, risks and alternatives in words you understand; free language assistance and auxiliary aids, including a qualified interpreter; refuse or stop any treatment, medication or service; ask for a second opinion or a different clinician; see and get a copy of your records and ask that they be corrected; know the name and credentials of everyone who treats you; and voice a complaint without fear of retaliation.'),fK('a_rights','I received a copy of my rights.')]},
 {h:'Your responsibilities',f:[fP('We ask that you: give complete and accurate information about your health, medications and other treatment; take part in your treatment plan and tell us if you do not understand or cannot follow it; take medication only as prescribed; keep appointments or cancel at least 24 hours ahead; pay the amounts you owe; and treat staff and other patients with respect. Threats, violence or weapons on the premises may end services.'),fK('a_resp','I understand my responsibilities as a patient.')]},
 {h:'Questions and complaints',f:[fP(`Talk with your clinician or call the practice at ${PRACTICE.phone}; ask for the practice manager if you are not satisfied. You may also contact the licensing boards:<br>${TMB}<br>${BHEC}<br>${BON}<br>Privacy complaints may also go to the U.S. Department of Health and Human Services, Office for Civil Rights (hhs.gov/ocr). Filing a complaint will not affect your care.`),fK('a_comp','I know how to raise a concern or file a complaint.')]}]},
{id:'attend',key:'attend',title:'Appointment, Cancellation & No-Show Policy',basis:'Practice policy; Texas Medicaid and CHIP members are not charged missed-appointment fees',secs:[
 {h:'Policy',f:[fP('Please cancel or reschedule at least <b>24 hours</b> before your appointment by phone or in the patient portal. If you arrive more than 15 minutes late, we may need to reschedule. A missed appointment or late cancellation may be charged the missed-appointment fee on our posted fee schedule; this fee is not billed to insurance. <b>Texas Medicaid and CHIP members are never charged a missed-appointment fee.</b> After three missed appointments in six months, we may ask to meet about whether our services still fit your needs, and may help you transfer care with referrals. Medication refills may need a visit if appointments are missed.'),fK('a_policy','I have read and agree to the appointment and cancellation policy.'),fM('remind','Send me appointment reminders by',['Text message','Phone call','Email','Patient portal'])]}]},
{id:'ecomm',key:'ecomm',title:'Consent to Electronic Communications (Email & Text)',basis:'45 CFR §164.522(b) (confidential communications) and HHS guidance on patient-requested unencrypted email and text',secs:[
 {h:'How we may contact you',f:[fM('ways','I agree to receive these by unencrypted email or text message',['Appointment reminders','Requests to complete forms','Billing notices','Brief clinical messages (lab ready, call the office)'],1),fTx('cell','Mobile number for texts'),fTx('email','Email address')]},
 {h:'Risks',f:[fP('Regular email and text messages are not encrypted and can be read, forwarded or stored by others, including on shared devices or by your phone carrier. We keep messages short and leave out sensitive details. Secure messages in the patient portal are the safer choice. <b>Do not use email or text for emergencies</b> — call or text 988, call 911, or go to the nearest emergency room.'),fK('a_risk','I understand the risks and choose to receive unencrypted messages.'),fK('a_revoke','I can change or withdraw this consent at any time by telling the office.')]}]},
{id:'psyn',key:'psyn',title:'Authorization to Release Psychotherapy Notes',basis:'45 CFR §164.508(a)(2) and (b)(3) — a separate authorization that cannot be combined with any other; Texas Health & Safety Code §611.004',multi:1,noPortal:1,secs:[
 {h:'Release',f:[fP('Psychotherapy notes are the therapist’s private session notes, kept separately from your medical record. They are released only with this specific authorization.'),fTx('therapist','Therapist whose notes will be released',1),fTx('to','Release to (name, address, phone or fax)',1),fA('purpose','Purpose of the release',1),fTx('range','Dates of notes to release',1)]},
 {h:'Expiration and rights',f:[fS('exp','This authorization expires',['90 days from signing','On the date below','When the stated purpose is complete'],1),fDt('expdate','Expiration date (if chosen above)'),fP('You may revoke this authorization in writing at any time, except for notes already released. Treatment, payment, enrollment and eligibility do not depend on signing. Information released may be re-disclosed and may no longer be protected by federal privacy law.'),fK('a_rights','I have read and understand my rights, and I may receive a copy of this form.')]}]},
{id:'group',key:'group',title:'Group Therapy Agreement & Confidentiality',basis:'Practice form; 22 TAC §681.43 (counselor group work)',secs:[
 {h:'Agreement',f:[fP('Group members share personal information in trust. The clinician is bound by confidentiality law; other members are not, so we ask everyone to make this promise.'),fTx('groupname','Group name',1),fK('a_conf','I will not share the names, identities or anything said by other group members outside the group.'),fK('a_limits','I understand that confidentiality among group members cannot be guaranteed by the practice.'),fK('a_contact','I will not record sessions and will tell the clinician about any outside relationship with another member.'),fK('a_attend','I will attend regularly, arrive sober, and tell the group or clinician if I decide to stop.')]}]},
{id:'aidoc',key:'aidoc',title:'Consent to AI-Assisted Documentation',basis:'Practice form; HIPAA business associate agreement with the AI vendor; Texas Penal Code §16.02 (consent to recording)',secs:[
 {h:'How it works',f:[fP('With your permission, your clinician may use a secure AI tool that listens to the visit and drafts the clinical note. Your clinician reviews, edits and signs every note — the tool does not make decisions about your care, and suicide-risk ratings and diagnoses are always entered by the clinician. The audio is not stored; the transcript is deleted when the note is signed. The vendor is bound by a HIPAA business associate agreement.'),fS('choice','My choice',['Yes — the AI tool may be used at my visits','No — do not use the AI tool'],1),fK('a_ask','I understand I will be asked again at each visit and can say no or ask to stop at any time, with no effect on my care.')]}]},
{id:'refusal',key:'refusal',title:'Informed Refusal of Recommended Treatment',basis:'Practice form documenting informed refusal; Texas Health & Safety Code §576.021 (right to refuse)',multi:1,noPortal:1,cosign:'clin',secs:[
 {h:'Recommendation',f:[fA('rec','Treatment, test, medication or level of care recommended',1),fA('why','Reasons for the recommendation',1),fA('risks','Risks of refusing, including possible worsening of symptoms, hospitalization, injury or death',1),fA('alts','Alternatives discussed')]},
 {h:'Patient statement',f:[fK('a_explained','The recommendation, its benefits, the risks of refusing, and alternatives were explained, and my questions were answered.'),fK('a_refuse','I choose to refuse the recommended treatment. I may change my mind and ask for it at any time.'),fA('reason','My reason (optional)')]}]},
{id:'recreq',key:'recreq',title:'Request for Access to or Copy of Health Records',basis:'45 CFR §164.524; Texas Health & Safety Code §611.0045 and §181.102 (electronic records within 15 business days)',multi:1,secs:[
 {h:'Records requested',f:[fM('what','Records',['Complete medical record','Visit notes','Medication list','Lab results','Treatment plan','Billing records','Signed forms'],1),fTx('range','Dates of service (or "all")',1),fP('Psychotherapy notes are not part of this request and are released only with a separate authorization.')]},
 {h:'Format and delivery',f:[fS('format','Format',['Electronic copy in the patient portal','Electronic copy by encrypted email','Paper copy — pick up','Paper copy — mail to my address on file','Send to a third party (attach an authorization)'],1),fTx('sendto','Third-party name and address, if selected')]},
 {h:'What to expect',f:[fP('We respond within 15 business days for electronic records and no later than 30 days as federal law allows. A reasonable, cost-based fee may apply as permitted by Texas law. In rare cases, a mental health professional may withhold part of a record if releasing it would harm your physical, mental or emotional health; if so, we will explain why in writing and you may ask that another professional of your choice receive it.'),fK('a_ok','I understand how my request will be handled.')]}]},
{id:'amend',key:'amend',title:'Request to Amend Health Record',basis:'45 CFR §164.526',multi:1,secs:[
 {h:'Requested change',f:[fTx('date','Date of the record or visit',1),fA('entry','Information you believe is incorrect or incomplete',1),fA('change','How it should read',1),fA('why','Why the change is needed')]},
 {h:'What happens next',f:[fP('We will act on your request within 60 days. If we deny it, we will tell you why in writing, and you may submit a statement of disagreement to be included with your record.'),fK('a_ok','I understand how my request will be handled.')]}]},
{id:'gfe',key:'gfe',title:'Good Faith Estimate — Receipt (Uninsured / Self-Pay)',basis:'No Surprises Act, 45 CFR §149.610',multi:1,secs:[
 {h:'Estimate',f:[fTx('amount','Total estimated charges for the period',1),fTx('period','Period or services covered',1),fP('You have the right to receive a Good Faith Estimate of the total expected cost of non-emergency services if you do not have insurance or are not using insurance. If you are billed for at least $400 more than this estimate, you may dispute the bill. Keep a copy of your estimate. For questions or more information, visit www.cms.gov/nosurprises or call 1-800-985-3059.'),fK('a_rcvd','I received a written Good Faith Estimate.')]}]},
/* ---------- provider documents (filled and e-signed by the clinician) ---------- */
{id:'dischg',key:'dischg',title:'Discharge / Termination of Services Summary',basis:'Practice record; 22 TAC §681.41(j) and §465.21 (termination of services); referrals offered',prov:1,multi:1,secs:[
 {h:'Episode of care',f:[fDt('admit','Date services began'),fDt('end','Date of discharge'),fS('reason','Reason for discharge',['Treatment goals met','Patient request','Transferred to another provider','Higher level of care needed','Moved out of area','Non-attendance','Insurance or payment','Practice decision — documented reason below','Patient deceased'],1),fA('services','Services provided',1)]},
 {h:'Status at discharge',f:[fTx('dx','Diagnoses at discharge',0,(p,x)=>(x.dx||[]).map((c)=>`${c} ${dxName(c)}`).join('; ')),fTx('meds','Medications at discharge',0,(p,x)=>(x.meds||[]).map((m)=>`${m.name} ${m.strength||''}`.trim()).join('; ')),fA('progress','Progress toward treatment goals',1),fS('risk','Suicide / violence risk at discharge',['Low','Moderate — safety plan reviewed','High — referred to higher level of care'],1)]},
 {h:'Aftercare',f:[fA('referrals','Referrals and aftercare recommendations (include crisis resources: 988, 911)',1),fS('notified','Patient notified by',['In session','Phone','Patient portal','Letter mailed'],1),fK('a_records','Patient told how to request records and how to return to care.')]}]},
{id:'excuse',key:'excuse',title:'Work / School Excuse Letter',basis:'Practice letter. Discloses no diagnosis unless the patient asks in writing.',prov:1,multi:1,secs:[
 {h:'Letter',f:[fS('to','Addressed to',['Employer','School','To whom it may concern'],1),fDt('seen','Date seen'),fS('kind','Statement',['Was seen in our office on the date above','Is under our care and unable to work / attend from the dates below','May return to work / school on the date below','May return with the limitations below'],1),fDt('from','From'),fDt('until','Until / return date'),fA('limits','Limitations or accommodations (no diagnosis)')]}]},
{id:'coc',key:'coc',title:'Coordination of Care Letter',basis:'45 CFR §164.506 (treatment disclosures); check the authorization on file before sending mental health or Part 2 information (Texas H&S §611.004; 42 CFR Part 2)',prov:1,multi:1,secs:[
 {h:'Recipient',f:[fTx('to','Recipient (name, practice, fax)',1),fS('role','Recipient is',['Primary care provider','Other psychiatrist / therapist','Specialist','Hospital / ED','School counselor (authorization required)'],1)]},
 {h:'Information shared',f:[fTx('dx','Diagnoses',0,(p,x)=>(x.dx||[]).map((c)=>`${c} ${dxName(c)}`).join('; ')),fTx('meds','Current psychiatric medications',0,(p,x)=>(x.meds||[]).map((m)=>`${m.name} ${m.strength||''}`.trim()).join('; ')),fA('summary','Clinical summary and reason for contact',1),fA('ask','Requests (labs, monitoring, records, follow-up)')]},
 {h:'Before sending',f:[fK('a_auth','I confirmed this disclosure is allowed: for treatment, or with a signed authorization on file. Substance use disorder treatment information is not included unless a Part 2 consent is on file.')]}]},
{id:'necessity',key:'necessity',title:'Letter of Medical Necessity',basis:'Practice letter for payers and prior authorization',prov:1,multi:1,secs:[
 {h:'Request',f:[fTx('payer','Health plan',1,(p)=>p.payer||''),fTx('member','Member ID',0,(p)=>p.member||''),fA('service','Service, medication or level of care requested (with CPT / HCPCS / NDC if known)',1),fTx('dx','Diagnoses (ICD-10)',1,(p,x)=>(x.dx||[]).map((c)=>`${c} ${dxName(c)}`).join('; '))]},
 {h:'Justification',f:[fA('history','Relevant history, symptoms and functional impairment',1),fA('tried','Treatments already tried, with dates and outcomes',1),fA('why','Why this is medically necessary and the expected benefit',1),fA('risk','Risks if not approved')]}]},
{id:'accom',key:'accom',title:'Accommodation Support Letter (Work / School)',basis:'ADA (42 U.S.C. §12112) and Section 504 support letter; discloses limitations, not diagnosis, unless the patient authorizes',prov:1,multi:1,secs:[
 {h:'Letter',f:[fS('to','Addressed to',['Employer','School / university disability services','Housing provider','To whom it may concern'],1),fS('since','Patient has been under my care since',['Less than 3 months','3–12 months','More than 1 year'],1),fA('limits','Functional limitations relevant to the request',1),fM('acc','Recommended accommodations',['Flexible schedule for appointments','Reduced or modified workload','Extra time on tests','Quiet or private workspace','Remote work / study','Breaks as needed','Leave of absence','Other — see below'],1),fA('other','Other accommodations or details'),fS('length','Expected duration',['Up to 3 months','3–6 months','6–12 months','Ongoing — reassess yearly'],1),fK('a_dx','No diagnosis is stated unless the patient asked in writing for it to be included.')]}]}];

/* ---------- utilities (time zone aware "today", no PHI) ---------- */
let TZ = 'America/Chicago';
export const setTimeZone = (tz) => { TZ = tz || TZ; };
const pad = (n) => String(n).padStart(2, '0');
export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
export const nowTime = () => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
export const addDays = (n, b = today()) => { const d = new Date(b + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export const since = (s, ref = today()) => Math.round((new Date(ref + 'T12:00:00Z') - new Date(String(s).slice(0, 10) + 'T12:00:00Z')) / 864e5);
export const ageOf = (dob, ref = today()) => { const [y, m, d] = String(dob).split('-').map(Number); const [Y, M, D] = ref.split('-').map(Number); return Y - y - (M < m || (M === m && D < d) ? 1 : 0); };
export const fmtD = (s) => { if (!s) return '—'; const [y, m, d] = String(s).slice(0, 10).split('-'); return `${+m}/${+d}/${y}`; };
export const fmtT = (t) => { if (!t) return ''; let [h, m] = t.split(':').map(Number); const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12; return `${h}:${pad(m)} ${ap}`; };
export const mins = (a, b) => { if (!a || !b) return 0; const [x, y] = a.split(':').map(Number), [p, q] = b.split(':').map(Number); return p * 60 + q - (x * 60 + y); };
export const plusMin = (t, m) => { const [x, y] = t.split(':').map(Number); const v = x * 60 + y + m; return `${pad(Math.floor(v / 60) % 24)}:${pad(v % 60)}`; };
export const money = (n) => '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const r2 = (n) => Math.round(n * 100) / 100;
export const TIMES = []; for (let h = 7; h < 19; h++) for (const m of [0, 15, 30, 45]) TIMES.push(`${pad(h)}:${pad(m)}`);

export const ROLES = { MD: 'Psychiatrist (MD / DO)', NP: 'Psychiatric nurse practitioner', THER: 'Therapist (LPC / LCSW / LMFT)', FRONT: 'Front desk', BILL: 'Billing' };
export const PRESCRIBER_ROLES = ['MD', 'NP'];
export const CLINICAL_ROLES = ['MD', 'NP', 'THER'];
export const PAYERS = ['Medicare (Novitas)', 'Texas Medicaid (TMHP)', 'Superior HealthPlan (Medicaid)', 'BCBS of Texas', 'Aetna', 'UnitedHealthcare', 'Cigna', 'Self-pay'];
export const LANGS = ['English', 'Spanish', 'Vietnamese', 'Chinese', 'Arabic', 'Other'];
export const CREDS = ['MD', 'DO', 'PMHNP-BC', 'APRN', 'LCSW', 'LPC', 'LMFT', 'LPC-Associate', 'LMSW', 'Psychologist', 'Office staff'];

/* ---------- medications: psychiatric class from the drug name ---------- */
export function medClass(name) {
  const n = String(name || '').toLowerCase();
  const hit = MEDS.find((m) => n.includes(m[0].toLowerCase().split(' ')[0].split('/')[0]));
  return hit ? hit[1] : 'Other';
}
export const medSchedule = (name) => { const n = String(name || '').toLowerCase(); const hit = MEDS.find((m) => n.includes(m[0].toLowerCase().split(' ')[0].split('/')[0])); return hit ? hit[2] : ''; };
/** Texas PMP check is required before prescribing opioids, benzodiazepines, barbiturates or carisoprodol. */
export const pmpRequired = (meds) => (meds || []).some((m) => { const n = String(m.name || '').toLowerCase(); const hit = MEDS.find((x) => n.includes(x[0].toLowerCase().split(' ')[0].split('/')[0])); return hit && hit[4]; });
export function interactions(names) {
  const W = []; const cls = names.map(medClass);
  const sero = cls.filter((c) => ['SSRI', 'SNRI', 'SARI', 'NaSSA'].includes(c)).length;
  if (sero >= 2) W.push('Two or more serotonergic agents — monitor for serotonin syndrome.');
  if (cls.includes('Benzodiazepine') && (cls.includes('Opioid use disorder tx') || cls.includes('Hypnotic'))) W.push('Boxed warning: benzodiazepine combined with opioid or sedative-hypnotic — respiratory depression risk.');
  const dup = cls.filter((c, i) => cls.indexOf(c) !== i && c !== 'Other'); if (dup.length) W.push(`Therapeutic duplication: ${[...new Set(dup)].join(', ')}.`);
  if (cls.includes('Clozapine')) W.push('Clozapine — confirm ANC monitoring per labeling.');
  return W;
}
/** Lab and AIMS monitoring due for the active medication list. */
export function monitoring(meds, labs, assess, ref = today()) {
  const out = [], seen = new Set();
  for (const m of meds || []) {
    for (const [test, days] of MON[medClass(m.name)] || []) {
      if (seen.has(test)) continue; seen.add(test);
      const last = test === 'AIMS' ? (assess || []).filter((a) => a.type === 'AIMS').map((a) => a.date).sort().pop() : (labs || []).filter((l) => l.test === test).map((l) => l.date).sort().pop();
      const d = last ? since(last, ref) : null;
      out.push({ test, days, last: last || null, st: d === null ? 'Never done' : d > days ? 'Overdue' : d > days - 21 ? 'Due soon' : 'Current', med: m.name });
    }
  }
  return out;
}

/* ---------- assessments ---------- */
export function scoreAssessment(type, answers, patient) {
  const A = ASSESS[type]; if (!A) throw new Error('Unknown assessment');
  if (!Array.isArray(answers) || answers.length !== A.items.length) throw new Error('Answer every item');
  answers.forEach((v, i) => { const opts = A.items[i].o || A.opts; if (!opts.some((o) => o[1] === v)) throw new Error(`Item ${i + 1}: invalid answer`); });
  return A.score(answers, patient);
}

/* ---------- notes: coding, validation, narrative ---------- */
export const elevated = (d) => ['Active, without plan', 'Active, with plan or intent'].includes(d.risk_si) || (!!d.risk_hi && d.risk_hi !== 'Denies');
export function cptFor(n) {
  const d = n.data || {}, c = []; const band = (m) => (m >= 53 ? 2 : m >= 38 ? 1 : m >= 16 ? 0 : -1);
  if (n.type === 'EVAL') c.push((d.evalcpt || '').startsWith('90791') ? '90791' : '90792');
  if (n.type === 'MED') { const t = d.ptype === 'New patient' ? { Low: '99203', Moderate: '99204', High: '99205' } : { Low: '99213', Moderate: '99214', High: '99215' }; if (d.mdm) c.push(t[d.mdm]); if (d.addon) { const b = band(+d.addon_min || 0); if (b >= 0) c.push(['90833', '90836', '90838'][b]); } }
  if (n.type === 'THER') { const m = mins(d.start, d.end), st = d.stype || 'Individual'; if (st === 'Group') { if (m > 0) c.push('90853'); } else if (st === 'Family (patient present)') { if (m >= 26) c.push('90847'); } else if (st === 'Family (without patient)') { if (m >= 26) c.push('90846'); } else { const b = band(m); if (b >= 0) c.push(['90832', '90834', '90837'][b]); } }
  if (n.type === 'CRISIS') { const m = mins(d.start, d.end); if (m >= 30) c.push('90839'); if (m >= 75) for (let i = 0; i < Math.floor((m - 75) / 30) + 1; i++) c.push('90840'); }
  if (d.ic && n.type !== 'CRISIS' && c.length) c.push('90785');
  return c;
}
/** ctx: { patient: {consents}, meds: [{name}], psyNoteAuthor? } */
export function noteIssues(n, ctx) {
  const d = n.data || {}, I = [];
  if (!TPL[n.type]) return ['Unknown note type'];
  if (!d.mode) I.push('Visit mode');
  if (!d.mse_app || !d.mse_mood || !d.mse_orient) I.push('Mental status exam (appearance, mood, orientation)');
  if (!d.risk_si) I.push('Suicidal ideation screen'); if (!d.risk_hi) I.push('Homicidal ideation screen'); if (!d.risk_level) I.push('Overall risk level');
  if (elevated(d) && !d.risk_sp) I.push('Safety plan reviewed — required when SI/HI is present');
  if (!(d.dx || []).length) I.push('At least one diagnosis');
  if (n.type === 'EVAL' && !d.cc) I.push('Chief complaint');
  if (n.type === 'MED') { if (!d.ptype) I.push('Patient status (new / established)'); if (!d.mdm) I.push('MDM level'); if (pmpRequired(ctx.meds) && !d.pmp) I.push('Texas PMP check — patient has an opioid or benzodiazepine on the med list'); if (d.addon && !(+d.addon_min >= 16)) I.push('Psychotherapy add-on needs ≥ 16 minutes'); }
  if (n.type === 'THER' || n.type === 'CRISIS') { const m = mins(d.start, d.end); if (m <= 0) I.push('Session start and end times'); else if (n.type === 'THER' && d.stype !== 'Group' && !cptFor(n).length) I.push(d.stype && d.stype.startsWith('Family') ? 'Family therapy needs ≥ 26 minutes' : 'Psychotherapy needs ≥ 16 minutes to bill'); else if (n.type === 'CRISIS' && m < 30) I.push('Crisis codes need ≥ 30 minutes — use a therapy note instead'); }
  if (n.type === 'THER') { if (!(d.modality || []).length) I.push('Therapy modality'); if (!d.progress) I.push('Progress toward goals'); }
  if (n.type === 'CRISIS' && !d.dispo) I.push('Disposition');
  if ((d.mode || '').startsWith('Telehealth')) { if (!d.tele_loc) I.push('Patient location for this telehealth visit'); if (!(ctx.patient?.consents || {}).tele && !d.tele_vc) I.push('Telehealth consent (on file or verbal today)'); }
  if (d.aiUsed && !d.aiReviewed) I.push('Confirm you reviewed and edited the AI-drafted content');
  const labs = {}; TPL[n.type].secs.forEach((s) => s.f.forEach((f) => (labs[f.k] = f.l))); MSE.forEach(([k, l]) => (labs[k] = l)); labs.risk_f = 'Risk factors'; labs.risk_p = 'Protective factors';
  for (const k of Object.keys(d)) { if (k.endsWith('_o')) continue; const v = d[k]; if ((v === 'Other' || (Array.isArray(v) && v.includes('Other'))) && !String(d[k + '_o'] || '').trim()) I.push(`Describe "Other" for ${labs[k] || (k.startsWith('mr_') ? 'medication decision' : k)}`); }
  return I;
}
const vstr = (v) => (Array.isArray(v) ? v.join(', ') : v === true ? 'Yes' : String(v));
export const ov = (d, k) => { const v = d[k], o = String(d[k + '_o'] || '').trim(); if (Array.isArray(v)) return v.map((x) => (x === 'Other' ? o || 'Other' : x)); return v === 'Other' ? o || 'Other' : v; };
function fieldText(f, d, ctx) {
  if (f.x === 'private') return '';
  if (f.t === 'mse') { const p = MSE.map(([k, l]) => { const v = ov(d, k); return v && (!Array.isArray(v) || v.length) ? `${l}: ${vstr(v)}` : ''; }).filter(Boolean); if (d.mse_quote) p.push(`Mood in patient's words: "${d.mse_quote}"`); return p.length ? p.join('. ') + '.' : ''; }
  if (f.t === 'risk') { const p = []; if (d.risk_si) p.push(`Suicidal ideation: ${d.risk_si}`); if (d.risk_hi) p.push(`Homicidal ideation: ${d.risk_hi}`); if ((d.risk_f || []).length) p.push(`Risk factors: ${ov(d, 'risk_f').join(', ')}`); if ((d.risk_p || []).length) p.push(`Protective factors: ${ov(d, 'risk_p').join(', ')}`); if (d.risk_level) p.push(`Overall risk: ${d.risk_level}`); if (d.risk_sp) p.push('Safety plan reviewed / updated with patient'); if (d.risk_988) p.push('988 and crisis resources provided'); return p.join('\n'); }
  if (f.t === 'dx') return (d.dx || []).map((c) => `${c} — ${dxName(c)}`).join('\n');
  if (f.t === 'medrev') { const L = (ctx.meds || []).filter((m) => d['mr_' + m.id]).map((m) => `${m.name}${m.strength ? ' ' + m.strength : ''}${m.directions ? ' (' + m.directions + ')' : ''}: ${ov(d, 'mr_' + m.id)}`); return L.join('\n'); }
  if (f.t === 'chk') return d[f.k] ? `✓ ${f.l}` : '';
  const v = d[f.k], det = f.det ? String(d[f.k + '_d'] || '').trim() : '';
  if ((v == null || v === '' || (Array.isArray(v) && !v.length)) && !det) return '';
  if (f.k === 'addon_min' && !d.addon) return '';
  const base = v == null || v === '' ? '' : vstr(ov(d, f.k)); return `${f.l}: ${base}${base && det ? ' — ' : ''}${det}`;
}
/** Plain-text note. ctx: { patient, meds, provName, signed: {by, at} } */
export function noteText(n, ctx) {
  const T = TPL[n.type], d = n.data || {}, p = ctx.patient;
  const L = [T.name.toUpperCase(), `Patient: ${p.first} ${p.last} · DOB ${fmtD(p.dob)} · MRN ${p.mrn}`, `Date of service: ${fmtD(n.date)} · Provider: ${ctx.provName || ''}`];
  if ((d.mode || '').startsWith('Telehealth')) L.push(`Telehealth visit (${d.mode.replace('Telehealth — ', '')}). Patient location: ${d.tele_loc || 'not documented'}. ${(p.consents || {}).tele ? 'Telehealth consent on file.' : d.tele_vc ? 'Verbal telehealth consent obtained today.' : ''}${d.tele_ec ? ' Emergency contact confirmed.' : ''}`);
  if (d.aiUsed) L.push('Documentation drafted with AI-assisted transcription with the patient’s consent, then reviewed and edited by the signing clinician.');
  if (n.type === 'THER' || n.type === 'CRISIS') { const m = mins(d.start, d.end); if (m > 0) L.push(`Session time: ${fmtT(d.start)} – ${fmtT(d.end)} (${m} minutes)`); }
  for (const s of T.secs) { const out = s.f.map((f) => fieldText(f, d, ctx)).filter(Boolean); if (out.length) L.push('', s.t.toUpperCase(), ...out); }
  const codes = cptFor(n); if (codes.length) L.push('', 'CODES', `CPT: ${codes.join(', ')} · ICD-10: ${(d.dx || []).join(', ')}`);
  if (ctx.signed) L.push('', `Electronically signed by ${ctx.signed.by} on ${ctx.signed.at}`);
  return L.join('\n');
}
/** Only keys the template knows (plus "Other"/detail companions and medication decisions) are kept. */
export function cleanNoteData(type, data) {
  const T = TPL[type]; if (!T || !data || typeof data !== 'object') return {};
  const allowed = new Set(['dx', 'transcript', 'tele_loc', 'tele_vc', 'tele_ec', 'tele_priv', 'ai_consent', 'aiUsed', 'aiReviewed', 'aiFilled', 'aiRisk', 'aiDx', 'mse_quote', 'risk_si', 'risk_hi', 'risk_f', 'risk_p', 'risk_level', 'risk_sp', 'risk_988']);
  T.secs.forEach((s) => s.f.forEach((f) => allowed.add(f.k))); MSE.forEach(([k]) => allowed.add(k));
  const out = {};
  for (const [k, v] of Object.entries(data)) {
    const base = k.replace(/_(o|d)$/, '');
    if (!(allowed.has(k) || allowed.has(base) || /^mr_[0-9a-f-]{36}(_o)?$/.test(k))) continue;
    if (k === 'psynote') continue; // psychotherapy notes are stored separately
    if (typeof v === 'string') out[k] = v.slice(0, k === 'transcript' ? 60000 : 4000);
    else if (typeof v === 'boolean' || typeof v === 'number') out[k] = v;
    else if (Array.isArray(v)) out[k] = v.filter((x) => typeof x === 'string').slice(0, 40).map((x) => x.slice(0, 200));
  }
  return out;
}

/* ---------- forms ---------- */
export const formRef = (id) => FORMS.find((f) => f.id === id);
export const formByKey = (k) => FORMS.find((f) => f.key === k);
export const CONSENTS = FORMS.filter((f) => !f.prov).map((f) => [f.key, f.title]);
export const PATIENT_FORMS = FORMS.filter((f) => !f.prov), PROVIDER_DOCS = FORMS.filter((f) => f.prov);
/** Forms a patient can be asked to e-sign in the portal. */
export const portalSignable = (f) => !!f && !f.prov && !f.staff && !f.noPortal;
/** Who may add the provider signature: rx = MD/NP, clin = MD/NP/therapist. */
export const canCosign = (f, role) => !!f?.cosign && (f.cosign === 'rx' ? ['MD', 'NP'] : ['MD', 'NP', 'THER']).includes(role);
/** ctx: { appts, meds } */
export function reqForms(p, ctx) {
  const k = ['intake', 'treat', 'npp', 'fin'];
  if ((ctx.appts || []).some((a) => a.mode !== 'In person' && a.date >= addDays(-90) && !['Cancelled'].includes(a.status))) k.push('tele');
  if ((ctx.meds || []).some((m) => medSchedule(m.name))) k.push('csa');
  if (p.part2) k.push('part2c');
  if (ageOf(p.dob) < 18) k.push('minor');
  if ((ctx.meds || []).length) k.push('medc');
  return k;
}
export const missingForms = (p, ctx) => reqForms(p, ctx).filter((k) => !(p.consents || {})[k]);
export const portalMissing = (p, ctx) => missingForms(p, ctx).filter((k) => { const f = formByKey(k); return portalSignable(f); });
/** Validates submitted form data against the definition. Returns { data, missing }. */
export function validateForm(F, input, p, x) {
  const data = {}, missing = [];
  for (const sec of F.secs) for (const f of sec.f) {
    if (f.t === 'p') continue;
    let v = input ? input[f.k] : undefined;
    if (f.t === 'ack') { v = v === true; if (f.req && !v) missing.push(f.l); }
    else if (f.t === 'multi') { v = Array.isArray(v) ? v.filter((y) => typeof y === 'string' && f.o.includes(y)) : []; if (f.req && !v.length) missing.push(f.l); }
    else if (f.t === 'yn') { v = v === 'Yes' || v === 'No' ? v : ''; if (f.req && !v) missing.push(f.l); }
    else if (f.t === 'sel') { const o = typeof f.o === 'function' ? f.o(p, x) : f.o; v = typeof v === 'string' && o.includes(v) ? v : ''; if (f.req && !v) missing.push(f.l); }
    else { v = typeof v === 'string' ? v.trim().slice(0, f.t === 'area' ? 3000 : 300) : ''; if (f.t === 'init') v = v.toUpperCase().slice(0, 4); if (f.t === 'date' && v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) v = ''; if (f.req && !v) missing.push(f.l); }
    data[f.k] = v;
  }
  if (F.id === 'medc' && data.med === 'Other — enter below' && !data.medother) missing.push('Other medication name');
  if (F.id === 'roi' && (data.info || []).includes('All health information') && !data.i_mh) missing.push('Initials for mental health records (needed when releasing all health information)');
  if (F.id === 'roi' && data.exp === 'On the date below' && !data.expdate) missing.push('Expiration date');
  if (F.id === 'minor' && String(data.who || '').startsWith('Minor alone') && !(data.basis || []).length) missing.push('Family Code §32.004 basis for minor self-consent');
  return { data, missing };
}

/* ---------- billing ---------- */
export const CARC = { '1': 'Deductible amount', '2': 'Coinsurance amount', '3': 'Co-payment amount', '16': 'Claim/service lacks information or has submission/billing errors', '23': 'Impact of prior payer adjudication', '27': 'Expenses incurred after coverage terminated', '45': 'Charge exceeds fee schedule / maximum allowable', '96': 'Non-covered charge(s)', '97': 'Service included in payment for another service', '197': 'Precertification/authorization absent', '204': 'Service not covered under the patient’s current benefit plan' };
export const CLAIM_ST = ['Ready', 'Submitted', 'Accepted', 'Rejected', 'ERA received', 'Paid', 'Denied', 'Self-pay', 'Void'];
export const ENR = ['Not required', 'Not started', 'Submitted', 'Live'];
export const payerKind = (name) => (/Medicare/.test(name) ? 'medicare' : /Medicaid|TMHP|Superior/.test(name) ? 'medicaid' : name === 'Self-pay' ? 'self' : 'commercial');
export const DEFAULT_PAYER_MAP = { 'Medicare (Novitas)': { id: '04412', claims: 'Not required', era: 'Not started' }, 'Texas Medicaid (TMHP)': { id: '', claims: 'Not started', era: 'Not started' }, 'Superior HealthPlan (Medicaid)': { id: '68069', claims: 'Not started', era: 'Not started' }, 'BCBS of Texas': { id: '84980', claims: 'Not required', era: 'Not started' }, Aetna: { id: '60054', claims: 'Not required', era: 'Not started' }, UnitedHealthcare: { id: '87726', claims: 'Not required', era: 'Not started' }, Cigna: { id: '62308', claims: 'Not required', era: 'Not started' } };
export const DEFAULT_PORTAL = { on: true, approve: false, window: 21, minHours: 24, start: '08:00', end: '17:00', lunchS: '12:00', lunchE: '13:00', days: [1, 2, 3, 4, 5], types: ['Initial psychiatric evaluation', 'Medication management', 'Therapy intake', 'Individual therapy (53+ min)', 'Individual therapy (45 min)'] };
const overlap = (a1, a2, b1, b2) => a1 < b2 && b1 < a2;
/** Open start times for one clinician on one date. appts: that clinician's appointments that day. */
export function openSlots(set, appts, date, dur, nowMs = Date.now(), dateTimeMs) {
  const dow = new Date(date + 'T12:00:00Z').getUTCDay(); if (!set.days.includes(dow)) return [];
  const out = []; let t = set.start;
  while (mins(t, set.end) >= dur) {
    const e = plusMin(t, dur);
    const busy = appts.some((a) => !['Cancelled', 'No-show'].includes(a.status) && overlap(t, e, a.time, plusMin(a.time, a.dur)));
    const at = dateTimeMs ? dateTimeMs(date, t) : new Date(date + 'T' + t + ':00').getTime();
    if (!overlap(t, e, set.lunchS, set.lunchE) && !busy && at - nowMs >= set.minHours * 3600000) out.push(t);
    t = plusMin(t, 30);
  }
  return out;
}
export const qDue = (assess) => { const d = []; const last = (t) => assess.filter((a) => a.type === t).map((a) => a.date).sort().pop(); const p = last('PHQ9'); if (!p || since(p) > 30) d.push('PHQ9'); const g = last('GAD7'); if (!g || since(g) > 30) d.push('GAD7'); return d; };

/* ---------- telehealth video rooms ---------- */
export const TELE_VENDORS = [['doxy', 'Doxy.me'], ['zoom', 'Zoom for Healthcare'], ['vsee', 'VSee Clinic'], ['other', 'Other (BAA-covered)']];
export const DEFAULT_TELE = { vendor: 'doxy', plan: 'free', subdomain: '', baa: false, baaOn: '', baaBy: '', passcode: false };
/** Problem with a clinician's video room link for the practice's vendor, or '' when it is fine. */
export function roomProblem(url, tele = DEFAULT_TELE) {
  if (!url) return '';
  let u; try { u = new URL(url); } catch { return 'Enter the full room link, starting with https://'; }
  if (u.protocol !== 'https:') return 'Video room links must start with https://';
  if (tele.vendor === 'doxy') {
    const host = u.hostname.toLowerCase(), sub = String(tele.subdomain || '').toLowerCase();
    if (host !== 'doxy.me' && !(sub && host === `${sub}.doxy.me`)) return sub ? `Use your Doxy.me room link: https://doxy.me/yourroom or https://${sub}.doxy.me/yourroom` : 'Use your Doxy.me room link, like https://doxy.me/drrivera';
    if (!/^\/[A-Za-z0-9]{3,40}$/.test(u.pathname) || u.search || u.hash) return 'A Doxy.me room link is https://doxy.me/ followed by the room name (letters and numbers only)';
  }
  return '';
}

/* ---------- outside documents and official forms completed outside the EHR ---------- */
export const DOC_CATS = ['Court-ordered mental health', 'FMLA / leave certification', 'Disability / benefits', 'Outside records', 'Signed paper form', 'Other'];
/** Official forms that must be completed on the agency's or court's own form (linked, not copied). */
export const OFFICIAL_FORMS = [
  { group: 'Court-ordered mental health (Texas)', items: [
    ['Certificate of Medical Examination for Mental Illness — statewide model forms', 'https://texasjcmh.gov/forms/jcmh-committee-forms-database/', 'Texas Judicial Commission on Mental Health forms database: CME models 1 and 2, application for court-ordered services, notification of emergency detention. Required contents: Health & Safety Code §574.011.'],
    ['Harris County Probate Court No. 3 — mental health procedure and resources', 'https://probate.harriscountytx.gov/Probate-Court-No-3/Mental-Health-Procedure-and-Resources', 'Harris County handles commitments through its probate courts; check the court’s current filing requirements before you sign.'],
    ['Health & Safety Code §574.011 — what a certificate must contain', 'https://statutes.capitol.texas.gov/Docs/HS/htm/HS.574.htm#574.011', 'Examined within the time the court requires; sworn or unsworn declaration as the form states.'],
  ] },
  { group: 'Family and Medical Leave Act (U.S. Department of Labor)', items: [
    ['WH-380-E — employee’s own serious health condition', 'https://www.dol.gov/agencies/whd/fmla/forms', 'Return the completed form to the patient, not to the Department of Labor. Employers may use their own form instead.'],
    ['WH-380-F — family member’s serious health condition', 'https://www.dol.gov/agencies/whd/fmla/forms', 'Completed by the family member’s provider when your patient is the one who needs care.'],
  ] },
];

/* ---------- postal addresses ---------- */
export const US_STATES = ['AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'DC', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY', 'PR', 'GU', 'VI', 'AS', 'MP'];
/** Apt / Suite / Unit as entered; a bare number or letter becomes "# 4". */
export const unitText = (u) => { const s = String(u || '').trim(); return !s ? '' : /^[#]?\s*[\w-]{1,8}$/.test(s) && !/^(apt|ste|suite|unit|bldg|fl|rm|lot|trlr|#)/i.test(s) ? '# ' + s.replace(/^#\s*/, '') : s; };
/** One line, in the order the EHR, DoseSpot and printed prescriptions expect: street + unit, line 2 (C/O…), city, ST ZIP. */
export function composeAddr(a) {
  if (!a) return '';
  const street = [String(a.line1 || '').trim(), unitText(a.unit)].filter(Boolean).join(' ');
  const zip = String(a.zip || '').trim();
  const tail = [String(a.city || '').trim(), [String(a.state || '').trim().toUpperCase(), zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  return [street, String(a.line2 || '').trim(), tail].filter(Boolean).join(', ');
}
/** Best-effort split of an older one-line address into parts, for editing. */
export function splitAddr(text) {
  const t = String(text || '').trim(); if (!t) return { line1: '', unit: '', line2: '', city: '', state: 'TX', zip: '' };
  const m = /^(.*?),\s*([^,]+?),\s*([A-Za-z]{2})\s*(\d{5}(?:-?\d{4})?)\s*$/.exec(t);
  if (!m) return { line1: t, unit: '', line2: '', city: '', state: 'TX', zip: '' };
  const parts = m[1].split(',').map((x) => x.trim()).filter(Boolean);
  let line1 = parts[0] || '', unit = '';
  const u = /^(.*?)\s+((?:apt|apartment|ste|suite|unit|bldg|fl|rm|lot|#)\.?\s*[\w-]+)$/i.exec(line1); if (u) { line1 = u[1]; unit = u[2]; }
  return { line1, unit, line2: parts.slice(1).join(', '), city: m[2], state: m[3].toUpperCase(), zip: m[4] };
}
