-- Team Chat pinned messages.
-- Run once in the Supabase SQL Editor. Safe to re-run.
--
-- Writes go through FastAPI (service role). Members can read pin fields
-- because they can already read messages in conversations they belong to.

ALTER TABLE public.messenger_messages
  ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMPTZ;

ALTER TABLE public.messenger_messages
  ADD COLUMN IF NOT EXISTS pinned_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_messenger_messages_pinned
  ON public.messenger_messages (conversation_id, pinned_at DESC)
  WHERE pinned_at IS NOT NULL;

COMMENT ON COLUMN public.messenger_messages.pinned_at IS
  'When set, this message is pinned in its chat or channel for every member.';
COMMENT ON COLUMN public.messenger_messages.pinned_by IS
  'Who pinned the message. Cleared when the message is unpinned or unsent.';
