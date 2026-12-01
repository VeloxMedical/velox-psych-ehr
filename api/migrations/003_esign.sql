-- E-signature additions: provider countersignature on patient forms, provider-signed documents,
-- and requests sent to the patient portal for remote e-signature.

ALTER TABLE forms ADD COLUMN cosign jsonb, ADD COLUMN cosign_sig_file uuid REFERENCES files(id), ADD COLUMN cosign_at timestamptz;

-- A signed form stays locked. Besides the status change (superseded / revoked), the only change allowed is
-- adding the provider countersignature once.
CREATE OR REPLACE FUNCTION protect_form() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE free text[] := ARRAY['status','ended_at','ended_by'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF demo_purge_allowed(OLD.patient_id) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'signed form % cannot be deleted', OLD.id USING ERRCODE = 'P0002';
  END IF;
  IF OLD.cosign_at IS NULL AND NEW.cosign_at IS NOT NULL AND OLD.status = 'Signed' THEN
    free := free || ARRAY['cosign','cosign_sig_file','cosign_at'];
  END IF;
  IF (to_jsonb(NEW) - free) IS DISTINCT FROM (to_jsonb(OLD) - free) OR OLD.status <> 'Signed' THEN
    RAISE EXCEPTION 'signed form % is locked', OLD.id USING ERRCODE = 'P0002';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION protect_file() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF demo_purge_allowed(OLD.patient_id) THEN RETURN OLD; END IF;
  IF EXISTS (SELECT 1 FROM forms WHERE sig_file = OLD.id OR cosign_sig_file = OLD.id) THEN
    RAISE EXCEPTION 'file % belongs to a signed form', OLD.id USING ERRCODE = 'P0002';
  END IF;
  RETURN OLD;
END $$;

CREATE TABLE form_requests (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id   uuid NOT NULL REFERENCES patients(id),
  form         text NOT NULL,
  note         text NOT NULL DEFAULT '',
  by_user      uuid REFERENCES users(id),
  by_name      text NOT NULL,
  at           timestamptz NOT NULL DEFAULT now(),
  done_at      timestamptz,
  form_id      uuid REFERENCES forms(id),
  cancelled_at timestamptz,
  cancelled_by text NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX form_requests_open ON form_requests(patient_id, form) WHERE done_at IS NULL AND cancelled_at IS NULL;
