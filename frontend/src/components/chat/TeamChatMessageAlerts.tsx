import { useCallback, useEffect, useRef } from 'react'
import { useLocation } from 'react-router-dom'
import { useOptionalTeamChatFloat } from '../../contexts/TeamChatFloatContext'
import { messengerApi, type ChatConversation } from '../../services/api'
import { closeTeamChatOsNotifications, isDocumentHidden } from '../../lib/teamChatNotify'
import { playTeamChatSound, unlockTeamChatSound } from '../../lib/teamChatSound'
import { notifyChatUnreadChanged, subscribeMessengerRealtime } from '../../lib/messengerRealtime'
import {
  isConversationMuted,
  rememberMutedConversations,
  setConversationMuted,
} from '../../lib/teamChatPreferences'

const DEDUPE_TTL_MS = 60_000

function activeConversationId(pathname: string, search: string): string | null {
  if (!pathname.startsWith('/chat')) return null
  try {
    return new URLSearchParams(search).get('c')
  } catch {
    return null
  }
}

type Props = {
  myId: string
  enabled: boolean
}

/**
 * Global Team Chat listener: refreshes the unread badge and plays the optional
 * message sound. New messages never show a popup or a system notification.
 */
export default function TeamChatMessageAlerts({ myId, enabled }: Props) {
  const location = useLocation()
  const teamChatFloat = useOptionalTeamChatFloat()

  const conversationsRef = useRef<Map<string, ChatConversation>>(new Map())
  const conversationsLoadedAtRef = useRef(0)
  const notifiedRef = useRef<Map<string, number>>(new Map())
  const activeIdRef = useRef<string | null>(null)
  const myIdRef = useRef(myId)

  myIdRef.current = myId
  activeIdRef.current =
    teamChatFloat?.viewingConversationId ?? activeConversationId(location.pathname, location.search)

  const ensureConversations = useCallback(async (): Promise<Map<string, ChatConversation>> => {
    const cache = conversationsRef.current
    const stale = Date.now() - conversationsLoadedAtRef.current > 60_000
    if (cache.size > 0 && !stale) return cache
    try {
      const rows = await messengerApi.listConversations()
      rememberMutedConversations(rows)
      const next = new Map(rows.map((row) => [row.id, row]))
      conversationsRef.current = next
      conversationsLoadedAtRef.current = Date.now()
      return next
    } catch {
      return cache
    }
  }, [])

  const resolveConversation = useCallback(
    async (conversationId: string): Promise<ChatConversation | null> => {
      const cache = await ensureConversations()
      const hit = cache.get(conversationId)
      if (hit) return hit
      try {
        const row = await messengerApi.getConversation(conversationId)
        cache.set(row.id, row)
        conversationsRef.current = cache
        setConversationMuted(row.id, Boolean(row.muted))
        return row
      } catch {
        return null
      }
    },
    [ensureConversations],
  )

  useEffect(() => {
    if (!enabled || !myId) return

    void closeTeamChatOsNotifications()

    const unlockSound = () => unlockTeamChatSound()
    window.addEventListener('pointerdown', unlockSound, { once: true })

    const unsubscribe = subscribeMessengerRealtime((event) => {
      if (event.kind !== 'message' || event.eventType !== 'INSERT') return
      const row = event.row
      if (!row?.id || !row.conversation_id) return
      if (row.deleted_at) return
      if (row.sender_id && row.sender_id === myIdRef.current) return

      const now = Date.now()
      for (const [id, at] of notifiedRef.current) {
        if (now - at > DEDUPE_TTL_MS) notifiedRef.current.delete(id)
      }
      if (notifiedRef.current.has(row.id)) return
      notifiedRef.current.set(row.id, now)
      notifyChatUnreadChanged()

      const viewingThisThread =
        !isDocumentHidden() && activeIdRef.current === row.conversation_id
      if (viewingThisThread) return

      void (async () => {
        const conversation = await resolveConversation(row.conversation_id)
        if (conversation?.muted || isConversationMuted(row.conversation_id)) return
        playTeamChatSound()
      })()
    })

    return () => {
      unsubscribe()
      window.removeEventListener('pointerdown', unlockSound)
    }
  }, [enabled, myId, resolveConversation])

  return null
}
