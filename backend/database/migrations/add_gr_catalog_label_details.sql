-- GRS Catalog: style, color, and size for the Grade & Resell SKUs label.
-- Filled from the same GRS workbook (Netsuite Style Name, Free Form Color, Matrix Size).
-- Run this in the Supabase SQL Editor, then upload the GRS workbook again.
-- Safe to run more than once. Existing rows are kept.

ALTER TABLE gr_catalog
  ADD COLUMN IF NOT EXISTS style TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS color TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS size TEXT NOT NULL DEFAULT '';

-- Make the API see the new columns immediately.
NOTIFY pgrst, 'reload schema';
