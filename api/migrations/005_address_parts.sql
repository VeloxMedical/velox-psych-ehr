-- Structured patient address (street, unit, line 2 such as C/O, city, state, ZIP), kept beside the one-line
-- addr that prescriptions, DoseSpot and letters already use. Filled when the address is next saved.
ALTER TABLE patients ADD COLUMN addr_parts jsonb;
