-- Custom images for Team Chat channels, groups, and direct chats.
-- Run once in the Supabase SQL Editor. Safe to re-run.

ALTER TABLE public.messenger_conversations
  ADD COLUMN IF NOT EXISTS image_path TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'messenger_conversations_image_path_length'
  ) THEN
    ALTER TABLE public.messenger_conversations
      ADD CONSTRAINT messenger_conversations_image_path_length
      CHECK (image_path IS NULL OR char_length(image_path) <= 300);
  END IF;
END $$;

COMMENT ON COLUMN public.messenger_conversations.image_path IS
  'Optional custom image in the team-chat-files bucket for a channel, group, or direct chat.';
