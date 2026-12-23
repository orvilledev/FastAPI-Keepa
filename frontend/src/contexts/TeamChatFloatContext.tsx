import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import {
  DEFAULT_TEAM_CHAT_FLOAT_PREFS,
  readTeamChatFloatPrefs,
  writeTeamChatFloatPrefs,
  type TeamChatFloatPosition,
  type TeamChatFloatPrefs,
} from '../lib/teamChatFloat'
import {
  closeTeamChatOsWindow,
  focusTeamChatOsWindow,
  isBrowserTeamChatWindowClosed,
  minimizeTeamChatOsWindow,
  openTeamChatOsWindow,
  subscribeTeamChatWindowMessages,
} from '../lib/teamChatWindow'

type TeamChatFloatContextValue = TeamChatFloatPrefs & {
  lastAppPath: string
  viewingConversationId: string | null
  osWindow: boolean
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

function chatHref(conversationId: string | null): string {
  return conversationId ? `/chat?c=${encodeURIComponent(conversationId)}` : '/chat'
}

export function TeamChatFloatProvider({
  children,
  enabled: accessEnabled,
}: {
  children: ReactNode
  enabled: boolean
}) {
  const location = useLocation()
  const navigate = useNavigate()
  const [prefs, setPrefs] = useState<TeamChatFloatPrefs>(() => readTeamChatFloatPrefs())
  const [lastAppPath, setLastAppPath] = useState('/dashboard')
  const [osWindow, setOsWindow] = useState(false)

  const updatePrefs = useCallback((patch: Partial<TeamChatFloatPrefs> | ((prev: TeamChatFloatPrefs) => TeamChatFloatPrefs)) => {
    setPrefs((prev) => {
      const next = typeof patch === 'function' ? patch(prev) : { ...prev, ...patch }
      writeTeamChatFloatPrefs(next)
      return next
    })
  }, [])

  const dockToPage = useCallback(
    (conversationId?: string | null) => {
      const nextId = conversationId === undefined ? prefs.conversationId : conversationId
      updatePrefs({ ...DEFAULT_TEAM_CHAT_FLOAT_PREFS, conversationId: nextId })
      setOsWindow(false)
      void closeTeamChatOsWindow()
      navigate(chatHref(nextId))
    },
    [navigate, prefs.conversationId, updatePrefs],
  )

  useEffect(() => {
    if (accessEnabled) return
    updatePrefs({ ...DEFAULT_TEAM_CHAT_FLOAT_PREFS })
    setOsWindow(false)
    void closeTeamChatOsWindow()
  }, [accessEnabled, updatePrefs])

  useEffect(() => {
    if (!accessEnabled || !prefs.enabled) return
    let cancelled = false
    void openTeamChatOsWindow(prefs.conversationId).then((opened) => {
      if (!cancelled) setOsWindow(opened)
    })
    return () => {
      cancelled = true
    }
  }, [accessEnabled, prefs.conversationId, prefs.enabled])

  useEffect(() => {
    const unsubscribe = subscribeTeamChatWindowMessages((message) => {
      if (message.type === 'conversation') {
        updatePrefs({ conversationId: message.conversationId })
        return
      }
      if (message.type === 'dock') {
        dockToPage(message.conversationId)
      }
    })
    const stopClosed = window.desktop?.onTeamChatWindowClosed?.(() => {
      dockToPage()
    })
    const stopDock = window.desktop?.onTeamChatDockRequest?.((payload) => {
      dockToPage(payload?.conversationId ?? null)
    })
    const poll = window.setInterval(() => {
      if (window.desktop?.isElectron) return
      if (prefs.enabled && osWindow && isBrowserTeamChatWindowClosed()) {
        dockToPage()
      }
    }, 600)
    return () => {
      unsubscribe()
      stopClosed?.()
      stopDock?.()
      window.clearInterval(poll)
    }
  }, [dockToPage, osWindow, prefs.enabled, updatePrefs])

  const startFloating = useCallback(
    (conversationId?: string | null) => {
      if (!accessEnabled) return
      const nextId = conversationId === undefined ? prefs.conversationId : conversationId
      updatePrefs((prev) => ({
        ...prev,
        enabled: true,
        open: true,
        minimized: false,
        maximized: false,
        conversationId: nextId,
      }))
      void openTeamChatOsWindow(nextId).then(setOsWindow)
    },
    [accessEnabled, prefs.conversationId, updatePrefs],
  )

  const openFloat = useCallback(
    (conversationId?: string | null) => {
      if (!accessEnabled) return
      const nextId = conversationId === undefined ? prefs.conversationId : conversationId
      updatePrefs((prev) => ({
        ...prev,
        enabled: true,
        open: true,
        minimized: false,
        conversationId: nextId,
      }))
      void focusTeamChatOsWindow(nextId).then(setOsWindow)
    },
    [accessEnabled, prefs.conversationId, updatePrefs],
  )

  const closeFloat = useCallback(() => {
    dockToPage()
  }, [dockToPage])

  const minimizeFloat = useCallback(() => {
    updatePrefs((prev) => ({ ...prev, open: true, minimized: true, maximized: false }))
    if (osWindow) void minimizeTeamChatOsWindow()
  }, [osWindow, updatePrefs])

  const maximizeFloat = useCallback(() => {
    updatePrefs((prev) => ({ ...prev, enabled: true, open: true, minimized: false, maximized: true }))
    void focusTeamChatOsWindow(prefs.conversationId)
  }, [prefs.conversationId, updatePrefs])

  const restoreFloat = useCallback(() => {
    updatePrefs((prev) => ({ ...prev, enabled: true, open: true, minimized: false, maximized: false }))
    void focusTeamChatOsWindow(prefs.conversationId)
  }, [prefs.conversationId, updatePrefs])

  const dock = useCallback(() => {
    updatePrefs({ ...DEFAULT_TEAM_CHAT_FLOAT_PREFS, conversationId: prefs.conversationId })
    setOsWindow(false)
    void closeTeamChatOsWindow()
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
    if (prefs.enabled) return prefs.conversationId
    if (isChatPath(location.pathname)) {
      try {
        return new URLSearchParams(location.search).get('c')
      } catch {
        return null
      }
    }
    return null
  }, [accessEnabled, location.pathname, location.search, prefs.conversationId, prefs.enabled])

  const value = useMemo<TeamChatFloatContextValue>(
    () => ({
      ...prefs,
      enabled: accessEnabled && prefs.enabled,
      open: accessEnabled && prefs.enabled && prefs.open,
      osWindow,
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
      osWindow,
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
