-- Team Chat message edits.
-- Run once in the Supabase SQL Editor. Safe to re-run.
--
-- Writes go through FastAPI (service role). Members can read edited_at
-- because they can already read messages in conversations they belong to.

ALTER TABLE public.messenger_messages
  ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ;

COMMENT ON COLUMN public.messenger_messages.edited_at IS
  'When set, the sender changed this message after it was sent.';
