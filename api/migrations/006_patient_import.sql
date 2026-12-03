-- Patients brought over from another EHR (TherapyNotes): where they came from and the
-- details PEHR has no form field for yet (middle name, preferred name, other phones,
-- secondary insurance, demographics), shown read-only on the chart.
ALTER TABLE patients
  ADD COLUMN source text,
  ADD COLUMN ext jsonb;
