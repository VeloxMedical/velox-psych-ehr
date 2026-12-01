-- Printed Schedule III-V prescriptions (Texas): why it is written on paper instead of e-prescribed, and
-- whether the intended use was left off; the prescriber's Texas e-prescribing waiver.
ALTER TABLE prescriptions ADD COLUMN cs_basis text NOT NULL DEFAULT '', ADD COLUMN indication_withheld boolean NOT NULL DEFAULT false;
ALTER TABLE erx_prescribers ADD COLUMN eprx_waiver_until date;
