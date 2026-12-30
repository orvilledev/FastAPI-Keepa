-- G&R Catalog
-- Stores External ID, UPC Code, Vendor, Name, and Price extracted from the
-- GRS / Grade and Resell workbook (columns A, C, D, N, R).
-- Run this in the Supabase SQL Editor.

CREATE TABLE IF NOT EXISTS gr_catalog (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  external_id TEXT NOT NULL,
  upc_code TEXT NOT NULL,
  vendor TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  price NUMERIC(18, 4) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_gr_catalog_external_id
  ON gr_catalog (external_id);

CREATE INDEX IF NOT EXISTS idx_gr_catalog_upc_code
  ON gr_catalog (upc_code);

CREATE INDEX IF NOT EXISTS idx_gr_catalog_updated_at
  ON gr_catalog (updated_at DESC);

ALTER TABLE gr_catalog ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "MSW Overwatch users can manage gr catalog"
  ON gr_catalog;
CREATE POLICY "MSW Overwatch users can manage gr catalog"
  ON gr_catalog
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
