import type { ChatMemberRef, FormatKind } from './chatMarkup'
import ChatAvatar from './ChatAvatar'

const FORMAT_BUTTONS: { kind: FormatKind; label: string; title: string; className: string }[] = [
  { kind: 'bold', label: 'B', title: 'Bold (Ctrl+B)', className: 'font-bold' },
  { kind: 'italic', label: 'I', title: 'Italic (Ctrl+I)', className: 'italic' },
  { kind: 'underline', label: 'U', title: 'Underline (Ctrl+U)', className: 'underline' },
  { kind: 'highlight', label: 'H', title: 'Highlight', className: 'bg-yellow-200 px-1 text-gray-900' },
  { kind: 'strike', label: 'S', title: 'Strikethrough', className: 'line-through' },
]

export function ChatFormatToolbar({
  disabled,
  mentionsEnabled,
  onFormat,
  onMention,
}: {
  disabled: boolean
  mentionsEnabled: boolean
  onFormat: (kind: FormatKind) => void
  onMention: () => void
}) {
  return (
    <div className="mb-1 flex flex-wrap items-center gap-0.5">
      {FORMAT_BUTTONS.map((button) => (
        <button
          key={button.kind}
          type="button"
          disabled={disabled}
          title={button.title}
          aria-label={button.title}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onFormat(button.kind)}
          className={`inline-flex h-7 min-w-[1.75rem] items-center justify-center rounded-md px-1.5 text-xs text-gray-600 hover:bg-gray-100 hover:text-gray-900 disabled:cursor-not-allowed disabled:opacity-50 dark:text-slate-300 dark:hover:bg-surface-hover dark:hover:text-slate-100 ${button.className}`}
        >
          {button.label}
        </button>
      ))}
      {mentionsEnabled && (
        <button
          type="button"
          disabled={disabled}
          title="Mention someone (@)"
          aria-label="Mention someone"
          onMouseDown={(event) => event.preventDefault()}
          onClick={onMention}
          className="inline-flex h-7 min-w-[1.75rem] items-center justify-center rounded-md px-1.5 text-xs font-semibold text-gray-600 hover:bg-gray-100 hover:text-gray-900 disabled:cursor-not-allowed disabled:opacity-50 dark:text-slate-300 dark:hover:bg-surface-hover dark:hover:text-slate-100"
        >
          @
        </button>
      )}
    </div>
  )
}

export function ChatMentionPicker({
  members,
  activeIndex,
  onHover,
  onPick,
}: {
  members: ChatMemberRef[]
  activeIndex: number
  onHover: (index: number) => void
  onPick: (member: ChatMemberRef) => void
}) {
  if (members.length === 0) {
    return (
      <div className="absolute bottom-full left-0 z-20 mb-1 w-64 rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs text-gray-500 shadow-lg dark:border-border dark:bg-surface dark:text-slate-400">
        No matching members
      </div>
    )
  }
  return (
    <ul
      role="listbox"
      aria-label="Mention a member"
      className="absolute bottom-full left-0 z-20 mb-1 max-h-56 w-64 overflow-auto rounded-xl border border-gray-200 bg-white py-1 shadow-lg dark:border-border dark:bg-surface"
    >
      {members.map((member, index) => (
        <li key={member.id}>
          <button
            type="button"
            role="option"
            aria-selected={index === activeIndex}
            onMouseDown={(event) => event.preventDefault()}
            onMouseEnter={() => onHover(index)}
            onClick={() => onPick(member)}
            className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm ${
              index === activeIndex
                ? 'bg-[#81B81D]/15 text-gray-900 dark:text-slate-100'
                : 'text-gray-800 hover:bg-gray-50 dark:text-slate-200 dark:hover:bg-surface-hover'
            }`}
          >
            <ChatAvatar id={member.id} name={member.name} size="sm" />
            <span className="truncate">{member.name}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}
