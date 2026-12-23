/**
 * Team Chat floating-window preference.
 * Kept in localStorage so the panel can stay open across reloads.
 */

export const TEAM_CHAT_FLOAT_STORAGE_KEY = 'msw-team-chat-float'

export type TeamChatFloatPosition = {
  x: number
  y: number
}

export type TeamChatFloatPrefs = {
  enabled: boolean
  open: boolean
  minimized: boolean
  conversationId: string | null
  position: TeamChatFloatPosition | null
}

export const DEFAULT_TEAM_CHAT_FLOAT_PREFS: TeamChatFloatPrefs = {
  enabled: false,
  open: false,
  minimized: false,
  conversationId: null,
  position: null,
}

function asConversationId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed || null
}

function asPosition(value: unknown): TeamChatFloatPosition | null {
  if (!value || typeof value !== 'object') return null
  const x = Number((value as TeamChatFloatPosition).x)
  const y = Number((value as TeamChatFloatPosition).y)
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  return { x, y }
}

export function readTeamChatFloatPrefs(): TeamChatFloatPrefs {
  try {
    const raw = localStorage.getItem(TEAM_CHAT_FLOAT_STORAGE_KEY)
    if (!raw) return { ...DEFAULT_TEAM_CHAT_FLOAT_PREFS }
    const parsed = JSON.parse(raw) as Partial<TeamChatFloatPrefs>
    const enabled = Boolean(parsed.enabled)
    return {
      enabled,
      open: enabled && parsed.open !== false,
      minimized: enabled && Boolean(parsed.minimized),
      conversationId: asConversationId(parsed.conversationId),
      position: asPosition(parsed.position),
    }
  } catch {
    return { ...DEFAULT_TEAM_CHAT_FLOAT_PREFS }
  }
}

export function writeTeamChatFloatPrefs(prefs: TeamChatFloatPrefs): void {
  try {
    localStorage.setItem(TEAM_CHAT_FLOAT_STORAGE_KEY, JSON.stringify(prefs))
  } catch {
    // Ignore storage failures; the panel still works for this session.
  }
}

export function clampTeamChatFloatPosition(
  position: TeamChatFloatPosition,
  width: number,
  height: number,
): TeamChatFloatPosition {
  if (typeof window === 'undefined') return position
  const margin = 8
  const maxX = Math.max(margin, window.innerWidth - width - margin)
  const maxY = Math.max(margin, window.innerHeight - height - margin)
  return {
    x: Math.min(Math.max(margin, position.x), maxX),
    y: Math.min(Math.max(margin, position.y), maxY),
  }
}

export function defaultTeamChatFloatPosition(width: number, height: number): TeamChatFloatPosition {
  if (typeof window === 'undefined') return { x: 24, y: 24 }
  return clampTeamChatFloatPosition(
    {
      x: window.innerWidth - width - 20,
      y: window.innerHeight - height - 20,
    },
    width,
    height,
  )
}
