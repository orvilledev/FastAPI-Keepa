import { useNavigate } from 'react-router-dom'
import { useTeamChatFloat } from '../../contexts/TeamChatFloatContext'

export default function TeamChatFloatingPlaceholder() {
  const navigate = useNavigate()
  const { conversationId, lastAppPath, openFloat, dock } = useTeamChatFloat()

  const handleDock = () => {
    const href = conversationId ? `/chat?c=${encodeURIComponent(conversationId)}` : '/chat'
    dock()
    navigate(href, { replace: true })
  }

  return (
    <div className="card mx-auto max-w-xl p-8 text-center">
      <h1 className="text-2xl font-bold text-gray-900 dark:text-slate-100">Team Chat is floating</h1>
      <p className="mt-3 text-sm text-gray-600 dark:text-slate-400">
        The chat stays open while you use other parts of the app. You can keep working here, or dock it back to this
        page.
      </p>
      <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
        <button
          type="button"
          onClick={() => openFloat(conversationId)}
          className="rounded-lg bg-[#404040] px-4 py-2 text-sm font-semibold text-white hover:bg-black dark:bg-slate-200 dark:text-slate-900 dark:hover:bg-white"
        >
          Open floating chat
        </button>
        <button
          type="button"
          onClick={handleDock}
          className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 dark:border-border dark:text-slate-200 dark:hover:bg-surface-hover"
        >
          Dock to this page
        </button>
        <button
          type="button"
          onClick={() => navigate(lastAppPath || '/dashboard')}
          className="rounded-lg px-4 py-2 text-sm font-medium text-gray-600 hover:bg-gray-100 dark:text-slate-300 dark:hover:bg-surface-hover"
        >
          Continue in the app
        </button>
      </div>
    </div>
  )
}
