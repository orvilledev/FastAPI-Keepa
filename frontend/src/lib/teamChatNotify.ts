/**
 * Team Chat helpers for in-app message alerts.
 * Windows / browser OS notifications for chat messages are disabled.
 */

export function chatHref(conversationId: string): string {
  return `/chat?c=${encodeURIComponent(conversationId)}`
}

export function isDocumentHidden(): boolean {
  if (typeof document === 'undefined') return false
  return document.visibilityState === 'hidden' || document.hidden
}

/** Close leftover Team Chat OS notifications from earlier builds. */
export async function closeTeamChatOsNotifications(): Promise<void> {
  if (typeof window === 'undefined') return
  try {
    if (!('serviceWorker' in navigator)) return
    const reg = await navigator.serviceWorker.getRegistration()
    const notes = (await reg?.getNotifications?.()) || []
    for (const note of notes) {
      const data = (note.data || {}) as { type?: string }
      if (data.type === 'team-chat' || String(note.tag || '').startsWith('team-chat-')) {
        note.close()
      }
    }
  } catch {
    // Ignore browsers that cannot list existing notifications.
  }
}
