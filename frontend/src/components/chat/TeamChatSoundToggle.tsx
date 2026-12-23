import { useTeamChatSoundPref } from '../../hooks/useTeamChatSoundPref'

type Props = {
  className?: string
}

export default function TeamChatSoundToggle({ className = '' }: Props) {
  const { soundEnabled, toggleSound } = useTeamChatSoundPref()

  return (
    <button
      type="button"
      onClick={toggleSound}
      className={`rounded-full p-2 text-gray-600 hover:bg-gray-100 hover:text-gray-900 dark:text-slate-300 dark:hover:bg-surface-hover ${className}`}
      aria-pressed={soundEnabled}
      aria-label={soundEnabled ? 'Turn off Team Chat message sound' : 'Turn on Team Chat message sound'}
      title={soundEnabled ? 'Message sound on' : 'Message sound off'}
    >
      {soundEnabled ? (
        <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M15.536 8.464a5 5 0 010 7.072M17.95 6.05a8 8 0 010 11.9M6.5 9.5H4a1 1 0 00-1 1v3a1 1 0 001 1h2.5L11 18V6L6.5 9.5z"
          />
        </svg>
      ) : (
        <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M6.5 9.5H4a1 1 0 00-1 1v3a1 1 0 001 1h2.5L11 18V6L6.5 9.5zM16 10l5 5m0-5l-5 5"
          />
        </svg>
      )}
    </button>
  )
}
