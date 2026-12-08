-- Bin Counter sessions.
-- Stores Inventory-by-Item-and-Bin imports so counts can be resumed and archived.
-- The original .xlsx is not kept — only parsed rows + counts.
-- Run this in the Supabase SQL Editor.

CREATE TABLE IF NOT EXISTS bin_counter_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_filename TEXT NOT NULL DEFAULT '',
  line_count INTEGER NOT NULL DEFAULT 0,
  bin_count INTEGER NOT NULL DEFAULT 0,
  bins_completed INTEGER NOT NULL DEFAULT 0,
  progress_status TEXT NOT NULL DEFAULT 'Not Started'
    CHECK (progress_status IN ('Not Started', 'In Progress', 'Complete')),
  employee TEXT NOT NULL DEFAULT '',
  department TEXT NOT NULL DEFAULT 'Admin',
  memo TEXT NOT NULL DEFAULT '',
  external_id TEXT NOT NULL DEFAULT '',
  default_location TEXT NOT NULL DEFAULT 'FULFILLMENT CENTER',
  created_by UUID,
  created_by_email TEXT NOT NULL DEFAULT '',
  created_by_name TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  archived_at TIMESTAMPTZ,
  archived_by UUID
);

CREATE INDEX IF NOT EXISTS idx_bin_counter_sessions_created_at
  ON bin_counter_sessions (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bin_counter_sessions_archived_at
  ON bin_counter_sessions (archived_at);
CREATE INDEX IF NOT EXISTS idx_bin_counter_sessions_created_by
  ON bin_counter_sessions (created_by);

CREATE TABLE IF NOT EXISTS bin_counter_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES bin_counter_sessions(id) ON DELETE CASCADE,
  line_number INTEGER NOT NULL,
  item TEXT NOT NULL,
  upc TEXT NOT NULL DEFAULT '',
  bin_number TEXT NOT NULL,
  pick_zone TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  expected_qty INTEGER NOT NULL DEFAULT 0,
  counted_qty INTEGER NOT NULL DEFAULT 0,
  is_unexpected BOOLEAN NOT NULL DEFAULT false
);

CREATE INDEX IF NOT EXISTS idx_bin_counter_lines_session
  ON bin_counter_lines (session_id, line_number);
CREATE INDEX IF NOT EXISTS idx_bin_counter_lines_bin
  ON bin_counter_lines (session_id, bin_number);
CREATE INDEX IF NOT EXISTS idx_bin_counter_lines_upc
  ON bin_counter_lines (session_id, upc);

CREATE TABLE IF NOT EXISTS bin_counter_bins (
  session_id UUID NOT NULL REFERENCES bin_counter_sessions(id) ON DELETE CASCADE,
  bin_number TEXT NOT NULL,
  completed BOOLEAN NOT NULL DEFAULT false,
  completed_at TIMESTAMPTZ,
  completed_by UUID,
  PRIMARY KEY (session_id, bin_number)
);

CREATE INDEX IF NOT EXISTS idx_bin_counter_bins_session
  ON bin_counter_bins (session_id, completed);

ALTER TABLE bin_counter_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE bin_counter_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE bin_counter_bins ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "MSW Overwatch users can manage bin counter sessions"
  ON bin_counter_sessions;
CREATE POLICY "MSW Overwatch users can manage bin counter sessions"
  ON bin_counter_sessions
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM profiles
      WHERE profiles.id = auth.uid()
      AND (
        profiles.role IN ('admin', 'superadmin')
        OR COALESCE(profiles.has_keepa_access, false) = true
      )
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM profiles
      WHERE profiles.id = auth.uid()
      AND (
        profiles.role IN ('admin', 'superadmin')
        OR COALESCE(profiles.has_keepa_access, false) = true
      )
    )
  );

DROP POLICY IF EXISTS "MSW Overwatch users can manage bin counter lines"
  ON bin_counter_lines;
CREATE POLICY "MSW Overwatch users can manage bin counter lines"
  ON bin_counter_lines
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM profiles
      WHERE profiles.id = auth.uid()
      AND (
        profiles.role IN ('admin', 'superadmin')
        OR COALESCE(profiles.has_keepa_access, false) = true
      )
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM profiles
      WHERE profiles.id = auth.uid()
      AND (
        profiles.role IN ('admin', 'superadmin')
        OR COALESCE(profiles.has_keepa_access, false) = true
      )
    )
  );

DROP POLICY IF EXISTS "MSW Overwatch users can manage bin counter bins"
  ON bin_counter_bins;
CREATE POLICY "MSW Overwatch users can manage bin counter bins"
  ON bin_counter_bins
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM profiles
      WHERE profiles.id = auth.uid()
      AND (
        profiles.role IN ('admin', 'superadmin')
        OR COALESCE(profiles.has_keepa_access, false) = true
      )
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM profiles
      WHERE profiles.id = auth.uid()
      AND (
        profiles.role IN ('admin', 'superadmin')
        OR COALESCE(profiles.has_keepa_access, false) = true
      )
    )
  );
