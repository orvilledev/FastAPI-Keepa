import { useEffect } from 'react'
import { Navigate, useSearchParams } from 'react-router-dom'
import AppLogo from '../common/AppLogo'
import { useUser } from '../../contexts/UserContext'
import { canAccessTeamChat } from '../../lib/teamChatAccess'
import { writeTeamChatFloatPrefs, readTeamChatFloatPrefs } from '../../lib/teamChatFloat'
import {
  closeTeamChatOsWindow,
  postTeamChatWindowMessage,
  subscribeTeamChatWindowMessages,
} from '../../lib/teamChatWindow'
import { TeamChatView } from './TeamChat'
import TeamChatSoundToggle from './TeamChatSoundToggle'

export default function TeamChatPopout() {
  const { authUser, userInfo, isSuperadmin, authLoading } = useUser()
  const [searchParams, setSearchParams] = useSearchParams()
  const conversationId = searchParams.get('c')
  const allowed = canAccessTeamChat(userInfo?.email || authUser?.email, isSuperadmin)

  useEffect(() => {
    document.title = 'Team Chat · MSW Overwatch'
  }, [])

  useEffect(() => {
    postTeamChatWindowMessage({ type: 'ready' })
    const prefs = readTeamChatFloatPrefs()
    writeTeamChatFloatPrefs({
      ...prefs,
      enabled: true,
      open: true,
      minimized: false,
      conversationId: conversationId ?? prefs.conversationId,
    })
  }, [conversationId])

  useEffect(() => {
    const applyConversation = (nextId?: string | null) => {
      if (!nextId) return
      const next = new URLSearchParams(searchParams)
      next.set('c', nextId)
      setSearchParams(next, { replace: true })
    }
    const unsubscribe = subscribeTeamChatWindowMessages((message) => {
      if (message.type !== 'focus') return
      applyConversation(message.conversationId)
      window.focus()
    })
    const stopFocus = window.desktop?.onTeamChatFocusConversation?.((nextId) => {
      applyConversation(nextId)
    })
    return () => {
      unsubscribe()
      stopFocus?.()
    }
  }, [searchParams, setSearchParams])

  const handleConversationChange = (nextId: string | null) => {
    const next = new URLSearchParams(searchParams)
    if (nextId) next.set('c', nextId)
    else next.delete('c')
    setSearchParams(next, { replace: true })
    const prefs = readTeamChatFloatPrefs()
    writeTeamChatFloatPrefs({ ...prefs, conversationId: nextId })
    postTeamChatWindowMessage({ type: 'conversation', conversationId: nextId })
  }

  const handleDock = () => {
    postTeamChatWindowMessage({ type: 'dock', conversationId })
    if (window.desktop?.dockTeamChatWindow) {
      void window.desktop.dockTeamChatWindow({ conversationId })
      return
    }
    window.close()
    void closeTeamChatOsWindow()
  }

  if (authLoading) {
    return (
      <div className="flex h-screen items-center justify-center app-page-bg text-sm text-gray-600">
        Loading Team Chat…
      </div>
    )
  }

  if (!authUser) return <Navigate to="/login" replace />
  if (!allowed) return <Navigate to="/dashboard" replace />

  return (
    <div className="flex h-screen min-h-0 flex-col overflow-hidden bg-white dark:bg-surface">
      <header className="flex items-center gap-2 border-b border-gray-200 bg-gray-50 px-3 py-2 dark:border-border dark:bg-surface-muted">
        <AppLogo alt="" className="h-6 w-6 shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold text-gray-900 dark:text-slate-100">MSW Overwatch</div>
          <div className="truncate text-[11px] text-gray-500 dark:text-slate-400">Team Chat</div>
        </div>
        <TeamChatSoundToggle />
        <button
          type="button"
          onClick={handleDock}
          className="rounded-md px-2 py-1 text-xs font-medium text-gray-600 hover:bg-white dark:text-slate-300 dark:hover:bg-surface"
          title="Dock Team Chat to the full page"
        >
          Dock
        </button>
      </header>
      <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
        <TeamChatView
          variant="window"
          conversationId={conversationId}
          onConversationChange={handleConversationChange}
        />
      </div>
    </div>
  )
}
