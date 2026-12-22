-- Per-vendor automatic mode schedule for the recurring scheduled Daily Run.
-- Rules live separately from scheduler_settings.input_mode, so the manual
-- API Mode / Import Mode toggle is not overwritten.
-- Safe to re-run.
-- Run this in the Supabase SQL Editor.

CREATE TABLE IF NOT EXISTS daily_run_mode_schedules (
  category TEXT PRIMARY KEY
    CHECK (category IN ('dnk', 'clk', 'obz', 'ref', 'bor', 'sff', 'tev', 'cha', 'jfs')),
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  weekday_modes JSONB NOT NULL DEFAULT '{}'::jsonb,
  date_overrides JSONB NOT NULL DEFAULT '[]'::jsonb,
  weekday_recipients JSONB NOT NULL DEFAULT '{}'::jsonb,
  weekday_times JSONB NOT NULL DEFAULT '{}'::jsonb,
  weekday_extra_runs JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE daily_run_mode_schedules IS
  'Weekday and date rules that choose API Mode or Import Mode when a vendor recurring Daily Run starts. Does not change scheduler_settings.input_mode.';
COMMENT ON COLUMN daily_run_mode_schedules.weekday_modes IS
  'Map of mon..sun to api or uploaded.';
COMMENT ON COLUMN daily_run_mode_schedules.date_overrides IS
  'Array of {"date": "YYYY-MM-DD", "mode": "api"|"uploaded", "custom_recipients": bool, "email_recipients": "...", "email_bcc_recipients": "..."}. A matching date overrides the weekday rule.';
COMMENT ON COLUMN daily_run_mode_schedules.weekday_recipients IS
  'Optional custom To and BCC recipients for each weekday of the recurring Daily Run.';
COMMENT ON COLUMN daily_run_mode_schedules.weekday_times IS
  'Optional custom hour and minute for each weekday of the recurring Daily Run. A weekday without a custom time uses scheduler_settings hour and minute.';
COMMENT ON COLUMN daily_run_mode_schedules.weekday_extra_runs IS
  'Optional extra runs for each weekday. Each extra run has its own hour, minute, mode, and recipients.';

ALTER TABLE daily_run_mode_schedules
  ADD COLUMN IF NOT EXISTS weekday_recipients JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE daily_run_mode_schedules
  ADD COLUMN IF NOT EXISTS weekday_times JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE daily_run_mode_schedules
  ADD COLUMN IF NOT EXISTS weekday_extra_runs JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE daily_run_mode_schedules ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role full daily_run_mode_schedules"
  ON daily_run_mode_schedules;
CREATE POLICY "Service role full daily_run_mode_schedules"
  ON daily_run_mode_schedules
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);
