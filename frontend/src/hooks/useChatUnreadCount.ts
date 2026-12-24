import { useCallback, useEffect, useRef, useState } from 'react'
import { messengerApi } from '../services/api'
import { getApiErrorStatus } from '../utils/apiErrorMessage'
import { CHAT_UNREAD_CHANGED_EVENT, subscribeMessengerRealtime } from '../lib/messengerRealtime'
import { isConversationMuted } from '../lib/teamChatPreferences'
import { supabase } from '../lib/supabase'

const POLL_MS = 30_000
/** Chat tables not created yet (503) or other failures: check again much later. */
const BACKOFF_MS = 5 * 60_000
const SEEN_MESSAGE_CAP = 200

/** Total unread Team Chat messages for the signed-in user (sidebar badge). */
export function useChatUnreadCount(enabled: boolean): number {
  const [count, setCount] = useState(0)
  const nextAllowedAtRef = useRef(0)
  const inFlightRef = useRef(false)
  const debounceRef = useRef<number | null>(null)
  const myIdRef = useRef<string | null>(null)
  const seenMessageIdsRef = useRef<Set<string>>(new Set())

  const load = useCallback(async (force = false) => {
    if (!enabled || inFlightRef.current) return
    if (!force && Date.now() < nextAllowedAtRef.current) return
    inFlightRef.current = true
    try {
      const value = await messengerApi.getUnreadCount()
      nextAllowedAtRef.current = 0
      setCount(value)
    } catch (err) {
      const status = getApiErrorStatus(err)
      nextAllowedAtRef.current = Date.now() + (status === 401 ? POLL_MS : BACKOFF_MS)
    } finally {
      inFlightRef.current = false
    }
  }, [enabled])

  useEffect(() => {
    if (!enabled) {
      setCount(0)
      return
    }
    void load(true)
    void supabase.auth.getSession().then(({ data }) => {
      myIdRef.current = data.session?.user?.id ?? null
    })
    const { data: authListener } = supabase.auth.onAuthStateChange((_event, session) => {
      myIdRef.current = session?.user?.id ?? null
    })

    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load()
    }, POLL_MS)

    const scheduleLoad = () => {
      if (debounceRef.current !== null) window.clearTimeout(debounceRef.current)
      debounceRef.current = window.setTimeout(() => {
        debounceRef.current = null
        void load()
      }, 400)
    }

    const onVisible = () => {
      if (document.visibilityState === 'visible') scheduleLoad()
    }
    const onUnreadChanged = () => {
      nextAllowedAtRef.current = 0
      scheduleLoad()
    }

    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener(CHAT_UNREAD_CHANGED_EVENT, onUnreadChanged)
    const unsubscribe = subscribeMessengerRealtime((event) => {
      nextAllowedAtRef.current = 0
      if (event.kind === 'message' && event.eventType === 'INSERT' && event.row && !event.row.deleted_at) {
        const row = event.row
        if (row.id && !seenMessageIdsRef.current.has(row.id)) {
          seenMessageIdsRef.current.add(row.id)
          if (seenMessageIdsRef.current.size > SEEN_MESSAGE_CAP) {
            const oldest = seenMessageIdsRef.current.values().next().value
            if (oldest) seenMessageIdsRef.current.delete(oldest)
          }
          const mine = myIdRef.current
          if (
            (!mine || !row.sender_id || row.sender_id !== mine) &&
            !isConversationMuted(row.conversation_id)
          ) {
            setCount((current) => current + 1)
          }
        }
      }
      scheduleLoad()
    })

    return () => {
      window.clearInterval(timer)
      if (debounceRef.current !== null) window.clearTimeout(debounceRef.current)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener(CHAT_UNREAD_CHANGED_EVENT, onUnreadChanged)
      authListener.subscription.unsubscribe()
      unsubscribe()
    }
  }, [enabled, load])

  return count
}
