import { Link } from 'react-router-dom'
import { useChatUnreadCount } from '../../hooks/useChatUnreadCount'
import { useOptionalTeamChatFloat } from '../../contexts/TeamChatFloatContext'
import TeamChatSoundToggle from './TeamChatSoundToggle'

type Props = {
  enabled: boolean
}

export default function TeamChatNavbarButton({ enabled }: Props) {
  const unread = useChatUnreadCount(enabled)
  const teamChatFloat = useOptionalTeamChatFloat()
  const attention = enabled && unread > 0
  const label = unread > 0 ? `Team Chat, ${unread} unread messages` : 'Team Chat'

  if (!enabled) return null

  const icon = (
    <span className={`relative inline-flex h-9 w-9 items-center justify-center rounded-xl bg-gray-100 text-gray-700 dark:bg-surface-muted dark:text-slate-200 ${attention ? 'team-chat-attention' : ''}`}>
      <svg className="h-6 w-6" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={2}
          d="M8 10h.01M12 10h.01M16 10h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z"
        />
      </svg>
      {unread > 0 && (
        <span className="team-chat-attention-badge absolute -right-1.5 -top-1.5 inline-flex min-w-[1.15rem] items-center justify-center rounded-full bg-red-600 px-1.5 py-0.5 text-[10px] font-bold leading-none text-white">
          {unread > 99 ? '99+' : unread}
        </span>
      )}
    </span>
  )

  return (
    <div className="flex items-center">
      <TeamChatSoundToggle />
      {teamChatFloat?.enabled ? (
        <button
          type="button"
          onClick={() => teamChatFloat.openFloat()}
          className="relative z-10 rounded-lg p-1.5 text-gray-600 transition-colors duration-200 hover:bg-gray-100 hover:text-gray-900"
          title={label}
          aria-label={label}
        >
          {icon}
        </button>
      ) : (
        <Link
          to="/chat"
          className="relative z-10 rounded-lg p-1.5 text-gray-600 transition-colors duration-200 hover:bg-gray-100 hover:text-gray-900"
          title={label}
          aria-label={label}
        >
          {icon}
        </Link>
      )}
    </div>
  )
}
