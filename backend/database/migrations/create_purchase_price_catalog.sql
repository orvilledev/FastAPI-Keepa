-- Purchase Price Catalog
-- Stores Item + Purchase Price from FBAINVREPORTFC / NetSuite exports.
-- Designed for large full-replace imports (~100k+ rows).
-- Run this in the Supabase SQL Editor.

CREATE TABLE IF NOT EXISTS purchase_price_catalog (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  item TEXT NOT NULL,
  purchase_price NUMERIC(18, 4) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_purchase_price_catalog_item
  ON purchase_price_catalog (item);

CREATE INDEX IF NOT EXISTS idx_purchase_price_catalog_updated_at
  ON purchase_price_catalog (updated_at DESC);

ALTER TABLE purchase_price_catalog ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "MSW Overwatch users can manage purchase price catalog"
  ON purchase_price_catalog;
CREATE POLICY "MSW Overwatch users can manage purchase price catalog"
  ON purchase_price_catalog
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
