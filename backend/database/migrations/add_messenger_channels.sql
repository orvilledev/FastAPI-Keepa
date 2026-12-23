-- Team Chat channels, plus rename/icon support for groups and channels.
-- Run once in the Supabase SQL Editor. Safe to re-run.

ALTER TABLE public.messenger_conversations
  ADD COLUMN IF NOT EXISTS kind TEXT;

ALTER TABLE public.messenger_conversations
  ADD COLUMN IF NOT EXISTS icon TEXT;

ALTER TABLE public.messenger_conversations
  ADD COLUMN IF NOT EXISTS posting_restricted BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE public.messenger_conversations
SET kind = CASE WHEN is_group THEN 'group' ELSE 'direct' END
WHERE kind IS NULL OR kind = '';

ALTER TABLE public.messenger_conversations
  ALTER COLUMN kind SET DEFAULT 'direct';

ALTER TABLE public.messenger_conversations
  ALTER COLUMN kind SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'messenger_conversations_kind_check'
  ) THEN
    ALTER TABLE public.messenger_conversations
      ADD CONSTRAINT messenger_conversations_kind_check
      CHECK (kind IN ('direct', 'group', 'channel'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'messenger_conversations_icon_length'
  ) THEN
    ALTER TABLE public.messenger_conversations
      ADD CONSTRAINT messenger_conversations_icon_length
      CHECK (icon IS NULL OR char_length(icon) <= 16);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_messenger_conversations_channel_title
  ON public.messenger_conversations (lower(title))
  WHERE kind = 'channel' AND title IS NOT NULL;

COMMENT ON COLUMN public.messenger_conversations.kind IS 'direct, group, or channel. Channels are Team Chat information threads.';
COMMENT ON COLUMN public.messenger_conversations.icon IS 'Optional emoji icon for a group or channel.';
COMMENT ON COLUMN public.messenger_conversations.posting_restricted IS 'When true, only the channel owner and superadmins can post.';

-- Live rename / posting-lock updates for signed-in members.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'messenger_conversations'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.messenger_conversations;
    END IF;
  END IF;
END $$;
