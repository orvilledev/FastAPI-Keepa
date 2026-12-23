/**
 * Independent Team Chat window helpers.
 * A real OS window can minimize to the Windows taskbar; an in-app overlay cannot.
 */

import { getCurrentAppRoute } from './privatePath'

export const TEAM_CHAT_WINDOW_NAME = 'msw-team-chat'
export const TEAM_CHAT_POPOUT_PATH = '/chat-popout'
export const TEAM_CHAT_WINDOW_CHANNEL = 'msw-team-chat-window'

export type TeamChatWindowMessage =
  | { type: 'ready' }
  | { type: 'dock'; conversationId: string | null }
  | { type: 'conversation'; conversationId: string | null }
  | { type: 'focus'; conversationId?: string | null }

export function isTeamChatPopoutRoute(pathname = getCurrentAppRoute()): boolean {
  return pathname === TEAM_CHAT_POPOUT_PATH || pathname.startsWith(`${TEAM_CHAT_POPOUT_PATH}/`)
}

export function teamChatPopoutHref(conversationId?: string | null): string {
  const query = conversationId ? `?c=${encodeURIComponent(conversationId)}` : ''
  const path = `${TEAM_CHAT_POPOUT_PATH}${query}`
  if (typeof window !== 'undefined' && window.location.protocol === 'file:') {
    return `${window.location.pathname}${window.location.search}#${path}`
  }
  return path
}

export function postTeamChatWindowMessage(message: TeamChatWindowMessage): void {
  try {
    const channel = new BroadcastChannel(TEAM_CHAT_WINDOW_CHANNEL)
    channel.postMessage(message)
    channel.close()
  } catch {
    // BroadcastChannel is unavailable in some older shells; IPC covers Electron.
  }
}

export function subscribeTeamChatWindowMessages(
  handler: (message: TeamChatWindowMessage) => void,
): () => void {
  try {
    const channel = new BroadcastChannel(TEAM_CHAT_WINDOW_CHANNEL)
    channel.onmessage = (event: MessageEvent<TeamChatWindowMessage>) => {
      if (!event.data || typeof event.data !== 'object' || !('type' in event.data)) return
      handler(event.data)
    }
    return () => channel.close()
  } catch {
    return () => undefined
  }
}

let browserChatWindow: Window | null = null

export function getBrowserTeamChatWindow(): Window | null {
  if (browserChatWindow && !browserChatWindow.closed) return browserChatWindow
  browserChatWindow = null
  return null
}

export function isBrowserTeamChatWindowClosed(): boolean {
  return Boolean(browserChatWindow && browserChatWindow.closed)
}

export async function openTeamChatOsWindow(conversationId?: string | null): Promise<boolean> {
  if (typeof window === 'undefined') return false

  if (window.desktop?.openTeamChatWindow) {
    const result = await window.desktop.openTeamChatWindow({ conversationId: conversationId ?? null })
    return Boolean(result?.ok)
  }

  const existing = getBrowserTeamChatWindow()
  if (existing) {
    existing.focus()
    postTeamChatWindowMessage({ type: 'focus', conversationId: conversationId ?? null })
    return true
  }

  const popup = window.open(
    teamChatPopoutHref(conversationId),
    TEAM_CHAT_WINDOW_NAME,
    'popup=yes,width=440,height=680,resizable=yes,scrollbars=yes',
  )
  if (!popup) return false
  browserChatWindow = popup
  popup.focus()
  return true
}

export async function focusTeamChatOsWindow(conversationId?: string | null): Promise<boolean> {
  if (window.desktop?.focusTeamChatWindow) {
    const result = await window.desktop.focusTeamChatWindow({ conversationId: conversationId ?? null })
    return Boolean(result?.ok)
  }
  return openTeamChatOsWindow(conversationId)
}

export async function closeTeamChatOsWindow(): Promise<void> {
  if (window.desktop?.closeTeamChatWindow) {
    await window.desktop.closeTeamChatWindow()
    return
  }
  const popup = getBrowserTeamChatWindow()
  if (popup) {
    popup.close()
    browserChatWindow = null
  }
}

export async function minimizeTeamChatOsWindow(): Promise<void> {
  if (window.desktop?.minimizeTeamChatWindow) {
    await window.desktop.minimizeTeamChatWindow()
  }
}
