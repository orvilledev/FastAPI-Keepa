-- Per-user Team Chat preferences: hide a chat from your list, or mute its notifications.
-- Hiding does not delete the conversation or its messages.
-- Run once in the Supabase SQL Editor. Safe to re-run.

ALTER TABLE public.messenger_members
  ADD COLUMN IF NOT EXISTS hidden_at TIMESTAMPTZ;

ALTER TABLE public.messenger_members
  ADD COLUMN IF NOT EXISTS muted BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN public.messenger_members.hidden_at IS
  'When set, this member hid the chat from their own list. The conversation itself is unchanged.';
COMMENT ON COLUMN public.messenger_members.muted IS
  'When true, this member does not get sound, popups, or unread badge counts for the chat.';
