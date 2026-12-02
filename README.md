# Velox Psych EHR (PEHR)

Psychiatric and therapy EHR for Velox Psychiatric and Mental Health Clinic: medication management, therapy notes with private psychotherapy notes, measurement-based care, Texas intake and consent forms, scheduling with telehealth, an AI scribe, a patient portal with online booking, e-prescribing (DoseSpot) and faxed prescriptions (Fax.Plus), and claims through the **Stedi** clearinghouse (eligibility, 837P, 277CA, 835 ERA).

- Production: **https://pehr.veloxmedicalcenter.com**
- Staging: **https://stg-pehr.veloxmedicalcenter.com** (demo data only)
- Patient portal: `<site>/portal.html`

It is built on the same platform as the Velox Wound Care EHR (WEHR): Node.js + PostgreSQL on Azure App Service, the same sign-in, MFA, passkeys, audit chain, demo-data purge, staging pipeline and `promote.sh` release.

## What clinicians get

- **Click-first notes:** diagnostic evaluation (90791/90792), medication management (E/M 99202–99215 with psychotherapy add-on), DAP therapy note (90832/90834/90837, family, group), crisis (90839/90840), interactive complexity (+90785). Chips and radio buttons for the mental status exam, risk, interventions and plan; every list has an *Other* box; substance use has detail boxes.
- **Safety hard stops:** SI/HI screen, overall risk level and a safety plan when SI/HI is present; C-SSRS one tap away; PHQ-9 item 9 opens a C-SSRS; high risk creates a follow-up task and flags the chart.
- **Coding and billing preview** while you type (POS 10 + modifier 95/93 for telehealth). Signing locks the note, stores its SHA-256 and creates the claim (or a self-pay charge).
- **Psychotherapy notes** (45 CFR 164.501) stored apart from the record, readable only by their author, never shown to billing or included in the note text.
- **Measurement-based care:** PHQ-9, GAD-7, C-SSRS, AUDIT-C, AIMS scored on the server, trends, response/remission; medication monitoring (lithium, valproate, antipsychotic metabolic, clozapine ANC, stimulant vitals).
- **Treatment plans** with measurable goals, objectives, interventions, signatures and 90-day review alerts.
- **Texas forms:** intake, consent to treatment, NPP acknowledgment, AG HB300 authorization, 42 CFR Part 2 consent, psychoactive medication consent (HSC §576.025), telehealth consent, minor consent (Fam. Code §32.003–.004), financial responsibility, controlled substance agreement, DMHT and MPOA status. Signed on screen (or recorded as a paper copy); earlier copies are superseded, revocations recorded; signed forms cannot be changed.
- **Telehealth:** patient location, consent and emergency contact per visit, clinician video room link, session timer.
- **AI scribe:** consent each session, live transcription (Azure AI Speech) or a pasted transcript, AI-drafted fields for review. Risk and diagnoses are never filled in — they come back as labelled suggestions. Transcripts are deleted at signing unless the practice chooses otherwise.
- **Patient portal:** invite code + date of birth activation, intake forms and questionnaires before the visit, self-booking from open slots (instant or staff-confirmed), cancellations, secure messages, insurance card upload, crisis resources.
- **Stedi:** real-time eligibility, claim validation and submission with an idempotency key, 277CA acknowledgments and 835 ERAs by webhook with automatic payment posting, claim status (276/277), denials back into the work queue, patient ledger and payments.
- **e-Prescribing:** DoseSpot SSO with EPCS two-person approval and the Texas PMP check; faxed prescriptions through Fax.Plus for non-controlled drugs.

## Architecture

```mermaid
flowchart LR
  U[Staff browser] -- HTTPS, session cookie --> APP
  PT[Patient browser<br/>portal] -- HTTPS, portal cookie --> APP
  subgraph Azure [Azure resource group: PHI]
    APP[App Service<br/>Node.js API + web client<br/>managed identity]
    subgraph VNET [Virtual network]
      PG[(PostgreSQL Flexible Server<br/>private access)]
      KV[Key Vault<br/>private endpoint]
      ST[(Blob Storage<br/>signatures, cards<br/>private endpoint)]
    end
    SP[Azure AI Speech<br/>optional]
    ACR[Container Registry]
    LAW[Log Analytics]
  end
  APP -- VNet integration --> PG
  APP --> KV
  APP --> ST
  APP -- NAT, fixed IP --> STEDI[Stedi]
  APP --> DS[DoseSpot / Fax.Plus]
  APP --> AI[Anthropic API<br/>optional, BAA]
  STEDI -- webhook 277CA / 835 --> APP
  U -- 10-minute token --> SP
```

| Layer | Choice |
|---|---|
| Web client | Plain ES modules (`web/app.js`, `web/portal.js`, `web/js/*`), no build step, strict CSP (no inline scripts), nothing clinical in browser storage. |
| Shared rules | `shared/psych.js`: note templates, MSE, risk, coding (`cptFor`), sign-off checks (`noteIssues`), note text, rating scales, forms, monitoring, booking slots. The browser uses it for live feedback; the API runs the same code before it saves, scores or signs. |
| API | Node.js 22, TypeScript, Fastify 5, zod, `pg` with plain SQL migrations. |
| Database | PostgreSQL 16. Triggers lock signed notes, psychotherapy notes of signed notes, addenda, assessments, signed forms, the ledger and the audit log. |
| Sign-in | Velox accounts (scrypt passwords + authenticator app or passkey), or Entra ID (`AUTH_MODE=entra`, app roles `Psych.Psychiatrist`, `Psych.NP`, `Psych.Therapist`, `Psych.FrontDesk`, `Psych.Billing`, `Psych.Admin`). The portal uses a separate encrypted cookie (`__Host-vpp`, SameSite=Strict). |

## Roles

| Role | Can |
|---|---|
| Psychiatrist (MD/DO), Psychiatric NP | Everything clinical, prescribing, sign medication consents, view billing |
| Therapist (LPC, LCSW, LMFT) | Therapy, crisis and 90791 notes, private psychotherapy notes, assessments, plans; no prescribing or E/M |
| Front desk | Scheduling, demographics, consents, portal invites and messages, eligibility, claims and payments |
| Billing | Claims, ERAs, payments, signed notes (never drafts, clinical detail or psychotherapy notes) |
| Administrator (flag on any role) | Users, settings, clearinghouse, e-prescribing, demo data, audit log |

## Repository layout

```
api/            Fastify API (TypeScript), SQL migrations, tests
  migrations/   001_init.sql (schema, locks, audit), 002_medications_erx.sql (allergies, meds, DoseSpot, fax)
  src/          stedi.ts (clearinghouse), scribe.ts (AI scribe), chart.ts (role-filtered chart), demo.ts, …
  src/routes/   core, patients, schedule, notes, clinical (dx, scales, labs, plans, forms), billing, portal, account, erx, faxrx
shared/         psych.js (clinical and billing rules), drugs.js
web/            staff app (index.html, app.js), portal (portal.html, portal.js), sign-in pages, meds.js, faxrx.js
infra/          main.bicep (production), staging.bicep
scripts/        deploy-infra.sh, staging-setup.sh, prod-deploy-setup.sh, promote.sh
```

## Run it locally

```bash
cd api
cp .env.example .env      # set DATABASE_URL and SESSION_KEY
npm ci
npm run seed              # tables + six fictional patients
npm run dev               # http://localhost:8080 (portal: /portal.html)
```

Local runs use `AUTH_MODE=dev` (pick a demo user, no password), `STEDI_MODE=simulate` and `AI_PROVIDER=simulate`. Demo portal sign-in: `maria.delgado@example.com` / `VeloxPortal!2026`; activate Priya Natarajan with invite code `DEMO2026`, DOB 05/15/2001. Docker Compose (`docker compose up --build`) runs the same stack with Azurite.

## Tests

```bash
cd api && npm run typecheck
TEST_DATABASE_URL=postgres://…/pehr_test TEST_AUTH_DATABASE_URL=… TEST_STAGING_DATABASE_URL=… TEST_ERX_DATABASE_URL=… TEST_FAX_DATABASE_URL=… npm test
```

Each `TEST_*_DATABASE_URL` must point to an empty database. `test/psych.test.ts` covers role filtering, note signing and locks, psychotherapy-note privacy, safety hard stops, server scoring, forms, scheduling conflicts, eligibility → claim → 277CA → 835 → patient balance (simulated Stedi), the Stedi 277/835 parsers, the AI scribe guard rails, the portal (invite, activation, booking, messages, lockout), the audit chain and the go-live purge. CI runs them on every push and before every staging deploy.

## Stedi clearinghouse

1. Create the Stedi account and an API key (test key first). Store production keys only in Key Vault:
   `az keyvault secret set --vault-name <kv> --name stedi-api-key --value <key>` (or pass `STEDI_API_KEY` to `deploy-infra.sh`).
2. **Admin → Clearinghouse:** enter the billing provider (Velox Psychiatric Management, LLC), **Type 2 NPI**, EIN 88-3223635, taxonomy, address; check each payer's Stedi payer ID in the [Stedi Payer Network](https://www.stedi.com/healthcare/network); set the fee schedule.
3. **Enrollment:** submit 835 ERA enrollment for every payer (always required) and claims enrollment where the payer requires it (Medicaid MCOs, TMHP). Track the status in the payer table.
4. **Webhook:** in Stedi, create a destination for *transaction processed* events pointing to `https://pehr.veloxmedicalcenter.com/api/stedi/webhook`, sending the shared secret in the `X-Velox-Webhook-Secret` header (or `Authorization: Bearer <secret>`). Store the same secret as `stedi-webhook-secret`. If the webhook was down, **Billing → Check for payer responses** polls Stedi for missed 277CA/835 transactions.
5. Modes: `STEDI_MODE=simulate` (staging and training, built-in payer responses — refused in production), `test` (Stedi test key), `production` (live payers — refused on staging).

Endpoints used (confirm against Stedi's API reference before go-live): eligibility `POST healthcare.us.stedi.com/2026-06-01/eligibility-check`; claims `POST claims.us.stedi.com/2025-03-07/professional-claim-submissions`; claim status `POST …/2024-04-01/change/medicalnetwork/claimstatus/v2`; reports `GET …/2024-04-01/change/medicalnetwork/reports/v2/{transactionId}/277|835`.

## AI scribe

- **Drafting:** `AI_PROVIDER=anthropic` with `ANTHROPIC_API_KEY` (Key Vault `anthropic-api-key`). **Sign Anthropic's BAA before any real transcript is sent.** Until then keep `AI_PROVIDER=off`. Staging uses `simulate` (keyword matching, sends nothing anywhere).
- **Live transcription:** deploy with `SPEECH=true` to create Azure AI Speech (covered by the Microsoft BAA). The browser receives 10-minute tokens from `/api/scribe/token`; the key never leaves the server. Without it, clinicians paste or type the transcript.
- Admin → AI scribe turns drafting on/off and chooses whether transcripts are kept after signing.

## Patient portal

On by default (`PORTAL_ENABLED`, Admin → Patient portal). Staff invite a patient from the chart's *Patient portal* tab; the code (8 characters, 14 days) is shown once and stored only as a hash. Five wrong passwords or dates of birth lock the account for 15 minutes; staff can unlock or disable it. Portal sessions end after 15 minutes idle (`PORTAL_IDLE_MINUTES`). Booking follows the hours, days, window, minimum notice and visit types set by the administrator, with instant booking or staff confirmation.

## Go live on Azure

1. **BAA** with Microsoft (and Stedi, DoseSpot, Fax.Plus, Anthropic as used).
2. **Generate secrets once** and keep them in your password manager:
   ```bash
   export DB_ADMIN_PASSWORD="$(openssl rand -base64 30 | tr -d '/+=')"
   export SESSION_KEY="$(openssl rand -base64 32)"
   export STEDI_WEBHOOK_SECRET="$(openssl rand -hex 24)"
   ```
3. **Provision and deploy** (Cloud Shell, repo root). PEHR gets its **own B1 App Service plan in its own resource group** (decided Nov 2026: keeps PEHR's load, restarts and costs separate from WEHR; do not set EXISTING_PLAN). Staging (stg-pehr) runs on the same B1. If it gets busy: `az appservice plan update -g rg-velox-psych-prod -n veloxpsych-prod-plan --sku B2`.
   ```bash
   APP_SKU=B1 APP_ORIGIN=https://pehr.veloxmedicalcenter.com STEDI_MODE=test SPEECH=true \
     ./scripts/deploy-infra.sh rg-velox-psych-prod southcentralus veloxpsych prod
   ```
4. **Custom domain** `pehr.veloxmedicalcenter.com`: add `CNAME pehr → veloxpsych-prod.azurewebsites.net` and `TXT asuid.pehr → <customDomainVerificationId>`, then bind a managed certificate (same commands as WEHR, with the psych names).
5. **First administrator:** set `SETUP_TOKEN`, open `/setup.html`, create the account, remove `SETUP_TOKEN`. Add staff under Admin → Users.
6. **Staging:** `./scripts/staging-setup.sh infra`, add the printed DNS records for `stg-pehr`, then `./scripts/staging-setup.sh domain`. Optional `./scripts/staging-setup.sh stedi` stores a Stedi **test** key for staging.
7. **Train on demo data**, then **Admin → Purge demo data for go-live** before the first real patient.

## Staging and releases

```
feature branch ─► staging branch ──(GitHub Actions: tests, build, deploy)──► stg-pehr   (demo data only)
                                                                                  │ tested
          you say "merge" → main moves to the staging commit ──(Release to production)──►  pehr
          (fallback / rollback: ./scripts/promote.sh in Cloud Shell)
```

GitHub's staging login (`velox-psych-github-staging`) works only from the `staging` branch and only on the staging app. The production login (`github-velox-psych-prod`, created once with `bash ./scripts/prod-deploy-setup.sh`) works only from `main` and may only change the production app and pull images. **Release to production** refuses unless stg-pehr is healthy on the same commit, pins production to that image's digest, waits for `/healthz`, and puts the previous image back by itself if the new one doesn't come up. Roll back by hand from Actions → Release to production → Run workflow with an older commit, or with `promote.sh --image`. Staging has its own database, `stg-*` secrets and `stg-files` container, simulated payers and AI, and an orange STAGING banner. **Never enter real patient information on staging.**

## Before treating real patients

- [ ] BAAs signed (Microsoft, Stedi, DoseSpot, Fax.Plus, Anthropic if the AI scribe is on).
- [ ] HIPAA risk assessment updated; 42 CFR Part 2 policies for SUD records.
- [ ] Healthcare attorney reviewed the form wording in `shared/psych.js` (Texas AG authorization, HSC §576.025, Fam. Code §32.004, BHEC/TMB complaint notices).
- [ ] Medical director reviewed risk rules, monitoring intervals and rating-scale cut-offs.
- [ ] Coder reviewed CPT/ICD-10 logic and the fee schedule; update every October 1 (ICD-10) and January 1 (CPT). CPT content requires an AMA license.
- [ ] Stedi: Type 2 NPI entered (not the demo NPI), payer IDs confirmed, ERA enrollments live, webhook tested.
- [ ] DoseSpot live keys, prescriber identity proofing and EPCS approvals; Fax.Plus live mode.
- [ ] Every user enrolled in MFA; break-glass administrator sealed.
- [ ] Demo data purged; restore test and penetration test done; staff trained.
