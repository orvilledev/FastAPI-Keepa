-- Allow more than one scheduled Import Mode run per vendor per day.
-- The first run of the day keeps run_slot = 'daily'. Extra runs use HHMM.
-- Safe to re-run.

ALTER TABLE daily_run_start_claims
  ADD COLUMN IF NOT EXISTS run_slot TEXT NOT NULL DEFAULT 'daily';

ALTER TABLE daily_run_start_claims
  DROP CONSTRAINT IF EXISTS daily_run_start_claims_pkey;

ALTER TABLE daily_run_start_claims
  ADD CONSTRAINT daily_run_start_claims_pkey
  PRIMARY KEY (vendor_code, run_date, run_kind, run_slot);

COMMENT ON COLUMN daily_run_start_claims.run_slot IS
  'daily for the first scheduled Import Mode run, or HHMM for an extra run that day.';
