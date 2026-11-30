-- Velox Psych EHR: initial schema
-- Signed notes, addenda, signed forms, assessment results and the audit log are protected by triggers,
-- so they cannot be changed even by a bug in the API or a direct SQL session using the application role.
-- gen_random_uuid() is built into PostgreSQL 13+; no extension needed (Azure blocks unlisted extensions).

CREATE TABLE users (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  oid                 text UNIQUE,                       -- Entra ID object id (AUTH_MODE=entra only)
  email               text,
  name                text NOT NULL,
  cred                text NOT NULL DEFAULT '',
  role                text NOT NULL CHECK (role IN ('MD','NP','THER','FRONT','BILL')),
  is_admin            boolean NOT NULL DEFAULT false,
  active              boolean NOT NULL DEFAULT true,
  username            text,
  password_hash       text,
  must_change         boolean NOT NULL DEFAULT false,
  password_changed_at timestamptz,
  mfa_secret          text,
  mfa_enabled         boolean NOT NULL DEFAULT false,
  mfa_last_step       bigint NOT NULL DEFAULT 0,
  failed_logins       integer NOT NULL DEFAULT 0,
  locked_until        timestamptz,
  session_epoch       integer NOT NULL DEFAULT 0,
  npi                 text NOT NULL DEFAULT '',
  taxonomy            text NOT NULL DEFAULT '',
  license_no          text NOT NULL DEFAULT '',
  room_url            text NOT NULL DEFAULT '' CHECK (room_url = '' OR room_url ~ '^https://'),
  is_demo             boolean NOT NULL DEFAULT false,
  created_by          uuid REFERENCES users(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  last_login_at       timestamptz
);
CREATE UNIQUE INDEX users_username_idx ON users (lower(username));

CREATE TABLE passkeys (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  credential_id text NOT NULL UNIQUE,
  public_key    bytea NOT NULL,
  counter       bigint NOT NULL DEFAULT 0,
  transports    text[] NOT NULL DEFAULT '{}',
  device_type   text NOT NULL DEFAULT '',
  backed_up     boolean NOT NULL DEFAULT false,
  name          text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz
);
CREATE INDEX passkeys_user_idx ON passkeys (user_id);

CREATE TABLE settings (
  key   text PRIMARY KEY,
  value jsonb NOT NULL
);

CREATE SEQUENCE mrn_seq START 10001;

CREATE TABLE patients (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mrn         text NOT NULL UNIQUE,
  first_name  text NOT NULL,
  last_name   text NOT NULL,
  dob         date NOT NULL,
  sex         text NOT NULL DEFAULT '',
  pronouns    text NOT NULL DEFAULT '',
  phone       text NOT NULL DEFAULT '',
  email       text NOT NULL DEFAULT '',
  addr        text NOT NULL DEFAULT '',
  lang        text NOT NULL DEFAULT 'English',
  payer       text NOT NULL DEFAULT '',
  member      text NOT NULL DEFAULT '',
  allergy     text NOT NULL DEFAULT '',          -- summary for the banner; the structured list is patient_allergies
  meds        text NOT NULL DEFAULT '',
  prescriber  uuid REFERENCES users(id),
  therapist   uuid REFERENCES users(id),
  risk        text NOT NULL DEFAULT 'Low' CHECK (risk IN ('Low','Moderate','High')),
  part2       boolean NOT NULL DEFAULT false,    -- record holds 42 CFR Part 2 SUD treatment information
  card_front  uuid,
  card_back   uuid,
  status      text NOT NULL DEFAULT 'Active' CHECK (status IN ('Active','Inactive')),
  version     integer NOT NULL DEFAULT 1,
  is_demo     boolean NOT NULL DEFAULT false,
  created_by  uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX patients_name_idx ON patients(lower(last_name), lower(first_name));
CREATE INDEX patients_demo_idx ON patients(is_demo) WHERE is_demo;

CREATE TABLE files (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id   uuid NOT NULL REFERENCES patients(id),
  kind         text NOT NULL CHECK (kind IN ('signature','card','document')),
  blob_key     text NOT NULL UNIQUE,
  content_type text NOT NULL,
  size         integer NOT NULL,
  sha256       text NOT NULL,
  title        text,
  category     text,
  doc_date     date,
  created_by   uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE patients ADD FOREIGN KEY (card_front) REFERENCES files(id), ADD FOREIGN KEY (card_back) REFERENCES files(id);

CREATE TABLE diagnoses (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id  uuid NOT NULL REFERENCES patients(id),
  code        text NOT NULL,
  rank        integer NOT NULL DEFAULT 1,
  resolved_at timestamptz,
  added_by    uuid REFERENCES users(id),
  added_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX diagnoses_active_idx ON diagnoses(patient_id, code) WHERE resolved_at IS NULL;

CREATE TABLE labs (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id uuid NOT NULL REFERENCES patients(id),
  test       text NOT NULL,
  value      text NOT NULL,
  date       date NOT NULL,
  by_user    uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX labs_patient_idx ON labs(patient_id, date);

CREATE TABLE assessments (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id uuid NOT NULL REFERENCES patients(id),
  type       text NOT NULL CHECK (type IN ('PHQ9','GAD7','CSSRS','AUDITC','AIMS')),
  date       date NOT NULL,
  score      integer NOT NULL,
  band       text NOT NULL,
  lvl        integer NOT NULL,
  answers    integer[] NOT NULL DEFAULT '{}',
  via        text NOT NULL DEFAULT 'staff' CHECK (via IN ('staff','portal')),
  by_user    uuid REFERENCES users(id),
  by_name    text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX assessments_patient_idx ON assessments(patient_id, type, date);

CREATE TABLE appointments (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id uuid NOT NULL REFERENCES patients(id),
  date       date NOT NULL,
  time       text NOT NULL CHECK (time ~ '^[0-2][0-9]:[0-5][0-9]$'),
  dur        integer NOT NULL CHECK (dur BETWEEN 5 AND 240),
  type       text NOT NULL,
  mode       text NOT NULL,
  prov       uuid NOT NULL REFERENCES users(id),
  status     text NOT NULL DEFAULT 'Scheduled' CHECK (status IN ('Requested','Scheduled','Checked in','In session','Completed','No-show','Cancelled')),
  source     text NOT NULL DEFAULT 'Staff' CHECK (source IN ('Staff','Portal')),
  reason     text NOT NULL DEFAULT '',
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX appointments_day_idx ON appointments(date, prov);
CREATE INDEX appointments_patient_idx ON appointments(patient_id, date);

CREATE TABLE notes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id  uuid NOT NULL REFERENCES patients(id),
  appt_id     uuid REFERENCES appointments(id),
  type        text NOT NULL CHECK (type IN ('EVAL','MED','THER','CRISIS')),
  date        date NOT NULL,
  prov        uuid NOT NULL REFERENCES users(id),
  data        jsonb NOT NULL DEFAULT '{}',
  status      text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','signed')),
  cpt         text[] NOT NULL DEFAULT '{}',
  signed_by   uuid REFERENCES users(id),
  signed_at   timestamptz,
  note_text   text,
  note_sha256 text,
  version     integer NOT NULL DEFAULT 1,
  created_by  uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notes_patient_idx ON notes(patient_id, date);
CREATE INDEX notes_draft_idx ON notes(status) WHERE status = 'draft';

-- Psychotherapy notes (45 CFR 164.501): kept apart from the record, readable only by their author,
-- never released with the chart and never shown to billing.
CREATE TABLE psychotherapy_notes (
  note_id    uuid PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
  author     uuid NOT NULL REFERENCES users(id),
  text       text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE addenda (
  id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  note_id  uuid NOT NULL REFERENCES notes(id),
  at       timestamptz NOT NULL DEFAULT now(),
  by_user  uuid NOT NULL REFERENCES users(id),
  by_name  text NOT NULL,
  text     text NOT NULL CHECK (length(text) BETWEEN 1 AND 4000)
);

CREATE TABLE treatment_plans (
  patient_id uuid PRIMARY KEY REFERENCES patients(id),
  start      date NOT NULL,
  review     date NOT NULL,
  problems   jsonb NOT NULL DEFAULT '[]',
  sig        jsonb NOT NULL DEFAULT '{}',
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Signed intake and consent forms. Only the status (superseded / revoked) can change afterwards.
CREATE TABLE forms (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id uuid NOT NULL REFERENCES patients(id),
  form       text NOT NULL,
  key        text NOT NULL,
  data       jsonb NOT NULL DEFAULT '{}',
  signer     jsonb NOT NULL DEFAULT '{}',
  sig_file   uuid REFERENCES files(id),
  via        text NOT NULL CHECK (via IN ('staff','portal','paper')),
  status     text NOT NULL DEFAULT 'Signed' CHECK (status IN ('Signed','Superseded','Revoked')),
  at         timestamptz NOT NULL DEFAULT now(),
  by_user    uuid REFERENCES users(id),
  by_name    text NOT NULL DEFAULT '',
  ended_at   timestamptz,
  ended_by   text NOT NULL DEFAULT ''
);
CREATE INDEX forms_patient_idx ON forms(patient_id, key);

CREATE TABLE tasks (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type       text NOT NULL,
  patient_id uuid REFERENCES patients(id),
  who        text NOT NULL DEFAULT '',
  text       text NOT NULL,
  data       jsonb NOT NULL DEFAULT '{}',
  done       boolean NOT NULL DEFAULT false,
  done_by    uuid REFERENCES users(id),
  done_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tasks_open_idx ON tasks(done, created_at DESC);

-- Billing (clearinghouse: Stedi)
CREATE TABLE claims (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  note_id    uuid NOT NULL UNIQUE REFERENCES notes(id),
  patient_id uuid NOT NULL REFERENCES patients(id),
  payer      text NOT NULL,
  member     text NOT NULL DEFAULT '',
  pos        text NOT NULL,
  modifier   text NOT NULL DEFAULT '',
  cpt        text[] NOT NULL,
  dx         text[] NOT NULL,
  charge     numeric(10,2) NOT NULL,
  status     text NOT NULL CHECK (status IN ('Ready','Submitted','Accepted','Rejected','ERA received','Paid','Denied','Self-pay','Void')),
  stedi      jsonb NOT NULL DEFAULT '{}',   -- submission ids, idempotency key, payer id used
  ack        jsonb,                         -- latest 277CA
  denial     text NOT NULL DEFAULT '',
  allowed    numeric(10,2),
  paid       numeric(10,2),
  pt         numeric(10,2),
  adj        jsonb NOT NULL DEFAULT '[]',
  era_id     uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX claims_status_idx ON claims(status);
CREATE INDEX claims_patient_idx ON claims(patient_id);

CREATE TABLE eras (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id text NOT NULL UNIQUE,
  payer          text NOT NULL DEFAULT '',
  payer_id       text NOT NULL DEFAULT '',
  trace          text NOT NULL DEFAULT '',
  date           date NOT NULL,
  total          numeric(12,2) NOT NULL DEFAULT 0,
  lines          jsonb NOT NULL DEFAULT '[]',
  raw            jsonb,
  simulated      boolean NOT NULL DEFAULT false,
  posted         boolean NOT NULL DEFAULT false,
  posted_at      timestamptz,
  posted_by      uuid REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE claims ADD FOREIGN KEY (era_id) REFERENCES eras(id);

-- Patient account: positive amounts are owed by the patient, negative are payments.
CREATE TABLE ledger (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id uuid NOT NULL REFERENCES patients(id),
  kind       text NOT NULL CHECK (kind IN ('patient_resp','self_pay','payment','adjustment')),
  amount     numeric(10,2) NOT NULL,
  claim_id   uuid REFERENCES claims(id),
  method     text NOT NULL DEFAULT '',
  ref        text NOT NULL DEFAULT '',
  date       date NOT NULL DEFAULT CURRENT_DATE,
  by_user    uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ledger_patient_idx ON ledger(patient_id);

CREATE TABLE eligibility_checks (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id uuid NOT NULL REFERENCES patients(id),
  dos        date NOT NULL,
  payer      text NOT NULL,
  payer_id   text NOT NULL DEFAULT '',
  status     text NOT NULL CHECK (status IN ('Active','Inactive','Error')),
  summary    jsonb NOT NULL DEFAULT '{}',
  request    jsonb,
  response   jsonb,
  simulated  boolean NOT NULL DEFAULT false,
  by_user    uuid REFERENCES users(id),
  at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX eligibility_patient_idx ON eligibility_checks(patient_id, at DESC);

-- Patient portal
CREATE TABLE portal_accounts (
  patient_id    uuid PRIMARY KEY REFERENCES patients(id),
  email         text,
  password_hash text,
  status        text NOT NULL DEFAULT 'invited' CHECK (status IN ('invited','active','disabled')),
  code_hash     text,
  code_expires  date,
  failed        integer NOT NULL DEFAULT 0,
  locked_until  timestamptz,
  epoch         integer NOT NULL DEFAULT 0,
  last_login_at timestamptz,
  created_by    uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX portal_email_idx ON portal_accounts(lower(email)) WHERE email IS NOT NULL;

CREATE TABLE portal_messages (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id uuid NOT NULL REFERENCES patients(id),
  sender     text NOT NULL CHECK (sender IN ('patient','staff')),
  by_user    uuid REFERENCES users(id),
  by_name    text NOT NULL,
  text       text NOT NULL CHECK (length(text) BETWEEN 1 AND 2000),
  at         timestamptz NOT NULL DEFAULT now(),
  read_at    timestamptz
);
CREATE INDEX portal_messages_patient_idx ON portal_messages(patient_id, at);

CREATE TABLE audit_log (
  id         bigserial PRIMARY KEY,
  ts         timestamptz NOT NULL DEFAULT now(),
  user_id    uuid,
  user_name  text NOT NULL,
  role       text NOT NULL DEFAULT '',
  action     text NOT NULL,
  detail     text NOT NULL DEFAULT '',
  patient_id uuid,
  ip         text NOT NULL DEFAULT '',
  ua         text NOT NULL DEFAULT '',
  prev_hash  text NOT NULL,
  hash       text NOT NULL
);
CREATE INDEX audit_patient_idx ON audit_log(patient_id);
CREATE INDEX audit_ts_idx ON audit_log(ts DESC);

-- ---------- tamper protection ----------
CREATE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION '% on % is not allowed', TG_OP, TG_TABLE_NAME USING ERRCODE = 'P0001'; END $$;
CREATE TRIGGER audit_log_immutable BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Signed records stay locked, except inside an explicit demo purge, and only for demo patients.
CREATE FUNCTION demo_purge_allowed(pid uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce(current_setting('velox.purge_demo', true), '') = 'on'
     AND coalesce((SELECT is_demo FROM patients WHERE id = pid), false)
$$;

CREATE FUNCTION protect_signed_note() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'signed' AND NOT coalesce(TG_OP = 'DELETE' AND demo_purge_allowed(OLD.patient_id), false) THEN
    RAISE EXCEPTION 'signed note % is locked', OLD.id USING ERRCODE = 'P0002';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER notes_lock BEFORE UPDATE OR DELETE ON notes FOR EACH ROW EXECUTE FUNCTION protect_signed_note();

CREATE FUNCTION protect_psy_note() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE nid uuid := CASE WHEN TG_OP = 'INSERT' THEN NEW.note_id ELSE OLD.note_id END; pid uuid;
BEGIN
  SELECT patient_id INTO pid FROM notes WHERE id = nid AND status = 'signed';
  IF pid IS NOT NULL AND NOT coalesce(TG_OP = 'DELETE' AND demo_purge_allowed(pid), false) THEN
    RAISE EXCEPTION 'psychotherapy note for signed note % is locked', nid USING ERRCODE = 'P0002';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER psy_notes_lock BEFORE INSERT OR UPDATE OR DELETE ON psychotherapy_notes FOR EACH ROW EXECUTE FUNCTION protect_psy_note();

CREATE FUNCTION protect_child_of_note() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND demo_purge_allowed((SELECT patient_id FROM notes WHERE id = OLD.note_id)) THEN RETURN OLD; END IF;
  RAISE EXCEPTION '% on % is not allowed', TG_OP, TG_TABLE_NAME USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER addenda_immutable BEFORE UPDATE OR DELETE ON addenda FOR EACH ROW EXECUTE FUNCTION protect_child_of_note();

CREATE FUNCTION protect_patient_record() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND demo_purge_allowed(OLD.patient_id) THEN RETURN OLD; END IF;
  RAISE EXCEPTION '% on % is not allowed', TG_OP, TG_TABLE_NAME USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER assessments_immutable BEFORE UPDATE OR DELETE ON assessments FOR EACH ROW EXECUTE FUNCTION protect_patient_record();

CREATE FUNCTION protect_form() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF demo_purge_allowed(OLD.patient_id) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'signed form % cannot be deleted', OLD.id USING ERRCODE = 'P0002';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status','ended_at','ended_by']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status','ended_at','ended_by'])
     OR OLD.status <> 'Signed' THEN
    RAISE EXCEPTION 'signed form % is locked', OLD.id USING ERRCODE = 'P0002';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER forms_lock BEFORE UPDATE OR DELETE ON forms FOR EACH ROW EXECUTE FUNCTION protect_form();

-- Files referenced by signed forms cannot be removed (demo purge aside).
CREATE FUNCTION protect_file() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF demo_purge_allowed(OLD.patient_id) THEN RETURN OLD; END IF;
  IF EXISTS (SELECT 1 FROM forms WHERE sig_file = OLD.id) THEN RAISE EXCEPTION 'file % belongs to a signed form', OLD.id USING ERRCODE = 'P0002'; END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER files_lock BEFORE DELETE ON files FOR EACH ROW EXECUTE FUNCTION protect_file();

CREATE FUNCTION protect_ledger() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND demo_purge_allowed(OLD.patient_id) THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'ledger entries cannot be changed; post an adjustment instead' USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER ledger_immutable BEFORE UPDATE OR DELETE ON ledger FOR EACH ROW EXECUTE FUNCTION protect_ledger();
