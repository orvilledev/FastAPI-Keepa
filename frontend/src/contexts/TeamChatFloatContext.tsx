import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { useLocation } from 'react-router-dom'
import {
  DEFAULT_TEAM_CHAT_FLOAT_PREFS,
  readTeamChatFloatPrefs,
  writeTeamChatFloatPrefs,
  type TeamChatFloatPosition,
  type TeamChatFloatPrefs,
} from '../lib/teamChatFloat'

type TeamChatFloatContextValue = TeamChatFloatPrefs & {
  lastAppPath: string
  viewingConversationId: string | null
  startFloating: (conversationId?: string | null) => void
  openFloat: (conversationId?: string | null) => void
  closeFloat: () => void
  minimizeFloat: () => void
  maximizeFloat: () => void
  restoreFloat: () => void
  dock: () => void
  setConversationId: (conversationId: string | null) => void
  setPosition: (position: TeamChatFloatPosition) => void
  rememberAppPath: (path: string) => void
}

const TeamChatFloatContext = createContext<TeamChatFloatContextValue | null>(null)

function isChatPath(pathname: string): boolean {
  return pathname === '/chat' || pathname.startsWith('/chat/')
}

export function TeamChatFloatProvider({
  children,
  enabled: accessEnabled,
}: {
  children: ReactNode
  enabled: boolean
}) {
  const location = useLocation()
  const [prefs, setPrefs] = useState<TeamChatFloatPrefs>(() => readTeamChatFloatPrefs())
  const [lastAppPath, setLastAppPath] = useState('/dashboard')

  const updatePrefs = useCallback((patch: Partial<TeamChatFloatPrefs> | ((prev: TeamChatFloatPrefs) => TeamChatFloatPrefs)) => {
    setPrefs((prev) => {
      const next = typeof patch === 'function' ? patch(prev) : { ...prev, ...patch }
      writeTeamChatFloatPrefs(next)
      return next
    })
  }, [])

  useEffect(() => {
    if (accessEnabled) return
    updatePrefs({ ...DEFAULT_TEAM_CHAT_FLOAT_PREFS })
  }, [accessEnabled, updatePrefs])

  const startFloating = useCallback(
    (conversationId?: string | null) => {
      if (!accessEnabled) return
      updatePrefs((prev) => ({
        ...prev,
        enabled: true,
        open: true,
        minimized: false,
        maximized: false,
        conversationId: conversationId === undefined ? prev.conversationId : conversationId,
      }))
    },
    [accessEnabled, updatePrefs],
  )

  const openFloat = useCallback(
    (conversationId?: string | null) => {
      if (!accessEnabled) return
      updatePrefs((prev) => ({
        ...prev,
        enabled: true,
        open: true,
        minimized: false,
        conversationId: conversationId === undefined ? prev.conversationId : conversationId,
      }))
    },
    [accessEnabled, updatePrefs],
  )

  const closeFloat = useCallback(() => {
    updatePrefs((prev) => ({ ...DEFAULT_TEAM_CHAT_FLOAT_PREFS, conversationId: prev.conversationId }))
  }, [updatePrefs])

  const minimizeFloat = useCallback(() => {
    updatePrefs((prev) => ({ ...prev, open: true, minimized: true, maximized: false }))
  }, [updatePrefs])

  const maximizeFloat = useCallback(() => {
    updatePrefs((prev) => ({ ...prev, enabled: true, open: true, minimized: false, maximized: true }))
  }, [updatePrefs])

  const restoreFloat = useCallback(() => {
    updatePrefs((prev) => ({ ...prev, enabled: true, open: true, minimized: false, maximized: false }))
  }, [updatePrefs])

  const dock = useCallback(() => {
    updatePrefs({ ...DEFAULT_TEAM_CHAT_FLOAT_PREFS, conversationId: prefs.conversationId })
  }, [prefs.conversationId, updatePrefs])

  const setConversationId = useCallback(
    (conversationId: string | null) => {
      updatePrefs({ conversationId })
    },
    [updatePrefs],
  )

  const setPosition = useCallback(
    (position: TeamChatFloatPosition) => {
      updatePrefs({ position })
    },
    [updatePrefs],
  )

  const rememberAppPath = useCallback((path: string) => {
    if (!path.startsWith('/') || isChatPath(path.split('?')[0] || path)) return
    setLastAppPath(path)
  }, [])

  const viewingConversationId = useMemo(() => {
    if (!accessEnabled) return null
    if (prefs.enabled && prefs.open) return prefs.conversationId
    if (!prefs.enabled && isChatPath(location.pathname)) {
      try {
        return new URLSearchParams(location.search).get('c')
      } catch {
        return null
      }
    }
    return null
  }, [
    accessEnabled,
    location.pathname,
    location.search,
    prefs.conversationId,
    prefs.enabled,
    prefs.open,
  ])

  const value = useMemo<TeamChatFloatContextValue>(
    () => ({
      ...prefs,
      enabled: accessEnabled && prefs.enabled,
      open: accessEnabled && prefs.enabled && prefs.open,
      lastAppPath,
      viewingConversationId,
      startFloating,
      openFloat,
      closeFloat,
      minimizeFloat,
      maximizeFloat,
      restoreFloat,
      dock,
      setConversationId,
      setPosition,
      rememberAppPath,
    }),
    [
      accessEnabled,
      closeFloat,
      dock,
      lastAppPath,
      maximizeFloat,
      minimizeFloat,
      openFloat,
      prefs,
      rememberAppPath,
      restoreFloat,
      setConversationId,
      setPosition,
      startFloating,
      viewingConversationId,
    ],
  )

  return <TeamChatFloatContext.Provider value={value}>{children}</TeamChatFloatContext.Provider>
}

export function useTeamChatFloat(): TeamChatFloatContextValue {
  const value = useContext(TeamChatFloatContext)
  if (!value) {
    throw new Error('useTeamChatFloat must be used within TeamChatFloatProvider')
  }
  return value
}

export function useOptionalTeamChatFloat(): TeamChatFloatContextValue | null {
  return useContext(TeamChatFloatContext)
}
