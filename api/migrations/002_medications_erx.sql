-- Medications, allergies and e-prescribing (DoseSpot), faxed and printed prescriptions.
-- Same design as the Velox Wound Care EHR (migrations 014-017 there).

-- ===== from 014_medications_erx.sql
-- Structured allergies and medication list, e-prescribing through DoseSpot, and the EPCS access
-- records DEA rules require (21 CFR 1311). The free-text patients.allergy / patients.meds columns stay
-- as a summary (banner, printouts) and are rewritten from the lists once a chart uses them.

ALTER TABLE patients
  ADD COLUMN nka boolean NOT NULL DEFAULT false,               -- no known allergies, confirmed
  ADD COLUMN med_list boolean NOT NULL DEFAULT false,          -- the chart uses the structured lists
  ADD COLUMN meds_reviewed_at timestamptz,
  ADD COLUMN meds_reviewed_by uuid REFERENCES users(id),
  ADD COLUMN dosespot_patient_id bigint,
  ADD COLUMN dosespot_synced_at timestamptz;

CREATE TABLE patient_allergies (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id  uuid NOT NULL REFERENCES patients(id),
  allergen    text NOT NULL CHECK (length(allergen) BETWEEN 1 AND 200),
  kind        text NOT NULL DEFAULT 'drug' CHECK (kind IN ('drug', 'food', 'environment', 'other')),
  reaction    text NOT NULL DEFAULT '',
  severity    text NOT NULL DEFAULT 'unknown' CHECK (severity IN ('mild', 'moderate', 'severe', 'unknown')),
  onset       text NOT NULL DEFAULT '',
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'error')),
  note        text NOT NULL DEFAULT '',
  source      text NOT NULL DEFAULT 'entered' CHECK (source IN ('entered', 'admission', 'referral')),
  created_by  uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid REFERENCES users(id),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX patient_allergies_patient_idx ON patient_allergies (patient_id);

CREATE TABLE prescriptions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id       uuid NOT NULL REFERENCES patients(id),
  dosespot_id      bigint NOT NULL,
  prescriber_id    uuid REFERENCES users(id),
  prescriber_name  text NOT NULL DEFAULT '',
  drug             text NOT NULL,
  directions       text NOT NULL DEFAULT '',
  quantity         text NOT NULL DEFAULT '',
  unit             text NOT NULL DEFAULT '',
  refills          text NOT NULL DEFAULT '',
  days_supply      integer,
  schedule         text NOT NULL DEFAULT '',                  -- DEA schedule: '', 'II'..'V'
  ndc              text NOT NULL DEFAULT '',
  pharmacy         text NOT NULL DEFAULT '',
  status           text NOT NULL DEFAULT '',                  -- as reported by DoseSpot
  written_at       timestamptz,
  raw              jsonb NOT NULL DEFAULT '{}',
  pmp_checked_at   timestamptz,                               -- Texas PMP check recorded in the EHR
  pmp_checked_by   uuid REFERENCES users(id),
  pmp_note         text NOT NULL DEFAULT '',
  synced_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (dosespot_id)
);
CREATE INDEX prescriptions_patient_idx ON prescriptions (patient_id, written_at DESC);

CREATE TABLE patient_medications (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id   uuid NOT NULL REFERENCES patients(id),
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  strength     text NOT NULL DEFAULT '',
  form         text NOT NULL DEFAULT '',
  route        text NOT NULL DEFAULT '',
  directions   text NOT NULL DEFAULT '',
  prn          boolean NOT NULL DEFAULT false,
  indication   text NOT NULL DEFAULT '',
  prescriber   text NOT NULL DEFAULT '',
  start_date   date,
  end_date     date,
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'discontinued', 'error')),
  stop_reason  text NOT NULL DEFAULT '',
  schedule     text NOT NULL DEFAULT '',
  note         text NOT NULL DEFAULT '',
  source       text NOT NULL DEFAULT 'reported' CHECK (source IN ('reported', 'admission', 'referral', 'prescribed')),
  prescription_id uuid REFERENCES prescriptions(id),
  created_by   uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid REFERENCES users(id),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX patient_medications_patient_idx ON patient_medications (patient_id);
CREATE UNIQUE INDEX patient_medications_rx_idx ON patient_medications (prescription_id) WHERE prescription_id IS NOT NULL;

-- Prescribers: their DoseSpot clinician account and DEA registration
CREATE TABLE erx_prescribers (
  user_id           uuid PRIMARY KEY REFERENCES users(id),
  dosespot_user_id  bigint,
  dea_number        text NOT NULL DEFAULT '',
  dea_expires       date,
  idp_done_on       date,                                     -- DoseSpot identity proofing completed
  epcs_status       text NOT NULL DEFAULT 'none' CHECK (epcs_status IN ('none', 'pending', 'approved', 'revoked')),
  updated_by        uuid REFERENCES users(id),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
-- Every grant, approval and revocation of controlled-substance prescribing (never deleted)
CREATE TABLE epcs_access_log (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id),           -- the prescriber
  action       text NOT NULL CHECK (action IN ('request', 'approve', 'revoke')),
  by_user      uuid NOT NULL REFERENCES users(id),
  by_name      text NOT NULL,
  by_registrant boolean NOT NULL DEFAULT false,               -- the approver held a current DEA registration
  round        integer NOT NULL,                              -- which request this belongs to
  note         text NOT NULL DEFAULT '',
  at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX epcs_access_log_user_idx ON epcs_access_log (user_id, round);
CREATE FUNCTION epcs_log_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'The EPCS access log cannot be changed'; END $$;
CREATE TRIGGER epcs_access_log_lock BEFORE UPDATE OR DELETE ON epcs_access_log FOR EACH ROW EXECUTE FUNCTION epcs_log_immutable();

-- Practice e-prescribing (stands in for DoseSpot on staging and in tests; never used in production)
CREATE TABLE mock_dosespot_patients (
  id          bigserial PRIMARY KEY,
  data        jsonb NOT NULL,
  allergies   jsonb NOT NULL DEFAULT '[]',
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE mock_dosespot_rx (
  id          bigserial PRIMARY KEY,
  patient_id  bigint NOT NULL REFERENCES mock_dosespot_patients(id),
  clinician_id bigint NOT NULL,
  data        jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
SELECT setval('mock_dosespot_rx_id_seq', 880000);
SELECT setval('mock_dosespot_patients_id_seq', 5500000);

-- ===== from 015_drug_codes.sql
-- Coded entries from the drug and allergen pick lists (RxNorm codes from RxTerms; allergen groups)
ALTER TABLE patient_medications ADD COLUMN rxcui text NOT NULL DEFAULT '';
ALTER TABLE patient_allergies ADD COLUMN code text NOT NULL DEFAULT '';   -- 'rxcui:123', 'class:Penicillins', 'other:Latex' or ''

-- ===== from 016_fax_prescriptions.sql
-- Prescriptions faxed to the pharmacy through Fax.Plus (non-controlled drugs only; controlled substances
-- must be e-prescribed in Texas). The prescriber signs each one with their password; the signed PDF is kept.

CREATE TABLE pharmacies (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  street      text NOT NULL DEFAULT '',
  city        text NOT NULL DEFAULT '',
  state       text NOT NULL DEFAULT 'TX',
  zip         text NOT NULL DEFAULT '',
  phone       text NOT NULL DEFAULT '',
  fax         text NOT NULL CHECK (fax ~ '^\+1[2-9][0-9]{9}$'),     -- E.164, US
  ncpdp       text NOT NULL DEFAULT '',
  note        text NOT NULL DEFAULT '',
  active      boolean NOT NULL DEFAULT true,
  is_demo     boolean NOT NULL DEFAULT false,
  created_by  uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pharmacies_name_idx ON pharmacies (lower(name));
ALTER TABLE patients ADD COLUMN pharmacy_id uuid REFERENCES pharmacies(id);

-- What a faxed prescription needs from the prescriber (Texas: license / prescriptive authority number;
-- for an APRN, the delegating physician's name, address and phone)
ALTER TABLE erx_prescribers
  ADD COLUMN signature     text NOT NULL DEFAULT '',                  -- PNG data URL drawn by the prescriber
  ADD COLUMN signature_at  timestamptz,
  ADD COLUMN license_no    text NOT NULL DEFAULT '',
  ADD COLUMN delegating_md text NOT NULL DEFAULT '';                  -- "Name, MD · address · phone"

ALTER TABLE prescriptions
  ALTER COLUMN dosespot_id DROP NOT NULL,
  ADD COLUMN channel       text NOT NULL DEFAULT 'dosespot' CHECK (channel IN ('dosespot', 'fax')),
  ADD COLUMN strength      text NOT NULL DEFAULT '',
  ADD COLUMN form          text NOT NULL DEFAULT '',
  ADD COLUMN route         text NOT NULL DEFAULT '',
  ADD COLUMN rxcui         text NOT NULL DEFAULT '',
  ADD COLUMN indication    text NOT NULL DEFAULT '',
  ADD COLUMN daw           boolean NOT NULL DEFAULT false,               -- dispense as written (no substitution)
  ADD COLUMN pharmacy_note text NOT NULL DEFAULT '',
  ADD COLUMN pharmacy_id   uuid REFERENCES pharmacies(id),
  ADD COLUMN pharmacy_fax  text NOT NULL DEFAULT '',
  ADD COLUMN prepared_by   uuid REFERENCES users(id),
  ADD COLUMN signed_by     uuid REFERENCES users(id),
  ADD COLUMN signed_at     timestamptz,
  ADD COLUMN fax_mode      text NOT NULL DEFAULT '',
  ADD COLUMN fax_status    text NOT NULL DEFAULT '' CHECK (fax_status IN ('', 'sending', 'sent', 'failed')),
  ADD COLUMN fax_id        text NOT NULL DEFAULT '',
  ADD COLUMN fax_error     text NOT NULL DEFAULT '',
  ADD COLUMN fax_sent_at   timestamptz,
  ADD COLUMN fax_tries     integer NOT NULL DEFAULT 0,
  ADD COLUMN voided_at     timestamptz,
  ADD COLUMN voided_by     uuid REFERENCES users(id),
  ADD COLUMN void_reason   text NOT NULL DEFAULT '',
  ADD COLUMN created_at    timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT prescriptions_channel_id CHECK ((channel = 'dosespot') = (dosespot_id IS NOT NULL));

-- A signed faxed prescription can't be changed or deleted (demo purge aside). Only the fax delivery
-- fields, voiding and the PMP record may change after signing.
CREATE FUNCTION protect_signed_rx() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE free text[] := ARRAY['fax_status', 'fax_id', 'fax_error', 'fax_sent_at', 'fax_tries', 'status', 'voided_at', 'voided_by',
                             'void_reason', 'pmp_checked_at', 'pmp_checked_by', 'pmp_note', 'synced_at'];
BEGIN
  IF OLD.channel = 'fax' AND OLD.signed_at IS NOT NULL THEN
    IF TG_OP = 'DELETE' THEN
      IF demo_purge_allowed(OLD.patient_id) THEN RETURN OLD; END IF;
      RAISE EXCEPTION 'signed prescription % is locked', OLD.id USING ERRCODE = 'P0002';
    END IF;
    IF (to_jsonb(NEW) - free) IS DISTINCT FROM (to_jsonb(OLD) - free) OR NEW.status NOT IN (OLD.status, 'Voided') THEN
      RAISE EXCEPTION 'signed prescription % is locked', OLD.id USING ERRCODE = 'P0002';
    END IF;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER prescriptions_signed_lock BEFORE UPDATE OR DELETE ON prescriptions FOR EACH ROW EXECUTE FUNCTION protect_signed_rx();

-- The signed PDF exactly as faxed; never changed or deleted (demo purge aside)
CREATE TABLE prescription_pdfs (
  prescription_id uuid PRIMARY KEY REFERENCES prescriptions(id),
  pdf             bytea NOT NULL,
  sha256          text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION protect_rx_pdf() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND demo_purge_allowed((SELECT patient_id FROM prescriptions WHERE id = OLD.prescription_id)) THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'signed prescription document is locked' USING ERRCODE = 'P0002';
END $$;
CREATE TRIGGER prescription_pdfs_lock BEFORE UPDATE OR DELETE ON prescription_pdfs FOR EACH ROW EXECUTE FUNCTION protect_rx_pdf();

-- Practice mode: faxes "sent" here instead of to Fax.Plus
CREATE TABLE mock_faxes (
  id       text PRIMARY KEY,
  to_fax   text NOT NULL,
  pages    integer NOT NULL DEFAULT 1,
  bytes    integer NOT NULL DEFAULT 0,
  sent_at  timestamptz NOT NULL DEFAULT now()
);

-- ===== from 017_paper_prescriptions.sql
-- Prescriptions printed for a handwritten (wet ink) signature, then faxed by staff or given to the patient.
-- The printed document is kept and the prescription is locked once printed, so the paper matches the record.

ALTER TABLE prescriptions DROP CONSTRAINT prescriptions_channel_check;
ALTER TABLE prescriptions ADD CONSTRAINT prescriptions_channel_check CHECK (channel IN ('dosespot', 'fax', 'paper'));
ALTER TABLE prescriptions
  ADD COLUMN printed_at     timestamptz,
  ADD COLUMN printed_by     uuid REFERENCES users(id),
  ADD COLUMN delivered_how  text NOT NULL DEFAULT '' CHECK (delivered_how IN ('', 'fax', 'hand', 'mail')),
  ADD COLUMN delivered_note text NOT NULL DEFAULT '',
  ADD COLUMN delivered_by   uuid REFERENCES users(id);
ALTER TABLE prescriptions ALTER COLUMN pharmacy_fax SET DEFAULT '';

CREATE OR REPLACE FUNCTION protect_signed_rx() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE free text[] := ARRAY['fax_status', 'fax_id', 'fax_error', 'fax_sent_at', 'fax_tries', 'status', 'voided_at', 'voided_by',
                             'void_reason', 'pmp_checked_at', 'pmp_checked_by', 'pmp_note', 'synced_at',
                             'delivered_how', 'delivered_note', 'delivered_by'];
BEGIN
  IF OLD.channel IN ('fax', 'paper') AND (OLD.signed_at IS NOT NULL OR OLD.printed_at IS NOT NULL) THEN
    IF TG_OP = 'DELETE' THEN
      IF demo_purge_allowed(OLD.patient_id) THEN RETURN OLD; END IF;
      RAISE EXCEPTION 'signed prescription % is locked', OLD.id USING ERRCODE = 'P0002';
    END IF;
    IF (to_jsonb(NEW) - free) IS DISTINCT FROM (to_jsonb(OLD) - free) OR NEW.status NOT IN (OLD.status, 'Voided') THEN
      RAISE EXCEPTION 'signed prescription % is locked', OLD.id USING ERRCODE = 'P0002';
    END IF;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
