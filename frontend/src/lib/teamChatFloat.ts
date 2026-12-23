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
  maximized: boolean
  conversationId: string | null
  position: TeamChatFloatPosition | null
}

export const DEFAULT_TEAM_CHAT_FLOAT_PREFS: TeamChatFloatPrefs = {
  enabled: false,
  open: false,
  minimized: false,
  maximized: false,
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
    const minimized = enabled && Boolean(parsed.minimized)
    return {
      enabled,
      open: enabled && parsed.open !== false,
      minimized,
      maximized: enabled && !minimized && Boolean(parsed.maximized),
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

export const TEAM_CHAT_FLOAT_NORMAL_SIZE = { width: 392, height: 560 }
export const TEAM_CHAT_FLOAT_MINIMIZED_SIZE = { width: 328, height: 420 }
export const TEAM_CHAT_FLOAT_MAXIMIZED_INSET = 12

export function teamChatFloatWindowSize(minimized: boolean, maximized: boolean): { width: number; height: number } {
  if (typeof window === 'undefined') {
    return minimized ? { ...TEAM_CHAT_FLOAT_MINIMIZED_SIZE } : { ...TEAM_CHAT_FLOAT_NORMAL_SIZE }
  }
  if (maximized && !minimized) {
    return {
      width: Math.max(320, window.innerWidth - TEAM_CHAT_FLOAT_MAXIMIZED_INSET * 2),
      height: Math.max(360, window.innerHeight - TEAM_CHAT_FLOAT_MAXIMIZED_INSET * 2),
    }
  }
  if (minimized) {
    return {
      width: Math.min(TEAM_CHAT_FLOAT_MINIMIZED_SIZE.width, Math.max(280, window.innerWidth - 16)),
      height: Math.min(TEAM_CHAT_FLOAT_MINIMIZED_SIZE.height, Math.max(280, Math.round(window.innerHeight * 0.55))),
    }
  }
  return {
    width: Math.min(TEAM_CHAT_FLOAT_NORMAL_SIZE.width, Math.max(280, window.innerWidth - 16)),
    height: Math.min(TEAM_CHAT_FLOAT_NORMAL_SIZE.height, Math.max(320, Math.round(window.innerHeight * 0.72))),
  }
}
