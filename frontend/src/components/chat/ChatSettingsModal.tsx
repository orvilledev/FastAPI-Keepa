import { useEffect, useState } from 'react'
import type { ChatConversation } from '../../services/api'
import { conversationKind, conversationTitle } from './chatUtils'
import EmojiPicker from './EmojiPicker'
import { ChannelAvatar, GroupAvatar } from './ChatAvatar'

interface ChatSettingsModalProps {
  conversation: ChatConversation
  myId: string
  saving: boolean
  error: string | null
  onClose: () => void
  onSave: (patch: { title: string; icon: string | null; postingRestricted?: boolean }) => void
}

export default function ChatSettingsModal({
  conversation,
  myId,
  saving,
  error,
  onClose,
  onSave,
}: ChatSettingsModalProps) {
  const kind = conversationKind(conversation)
  const isChannel = kind === 'channel'
  const [title, setTitle] = useState((conversation.title || '').replace(/^#+\s*/, ''))
  const [icon, setIcon] = useState<string | null>(conversation.icon || null)
  const [postingRestricted, setPostingRestricted] = useState(Boolean(conversation.posting_restricted))
  const [pickerOpen, setPickerOpen] = useState(false)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !saving) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, saving])

  const submit = () => {
    if (saving) return
    const cleanTitle = isChannel ? title.replace(/#/g, ' ').trim() : title.trim()
    if (isChannel && !cleanTitle) return
    onSave({
      title: cleanTitle,
      icon,
      ...(isChannel ? { postingRestricted } : {}),
    })
  }

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="chat-settings-title"
      onClick={() => !saving && onClose()}
    >
      <div
        className="flex w-full max-w-md flex-col overflow-hidden rounded-2xl bg-white shadow-2xl dark:bg-surface"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-gray-200 px-5 py-4 dark:border-border">
          <h2 id="chat-settings-title" className="text-lg font-semibold text-gray-900 dark:text-slate-100">
            {isChannel ? 'Channel settings' : 'Group settings'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="rounded-full p-1.5 text-gray-500 hover:bg-gray-100 hover:text-gray-800 disabled:opacity-50 dark:text-slate-400 dark:hover:bg-surface-hover dark:hover:text-slate-100"
            aria-label="Close"
          >
            <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="space-y-4 px-5 py-4">
          <div className="flex items-center gap-3">
            {isChannel ? (
              <ChannelAvatar icon={icon} />
            ) : (
              <GroupAvatar members={conversation.members} icon={icon} />
            )}
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-gray-900 dark:text-slate-100">
                {conversationTitle({ ...conversation, title, icon }, myId)}
              </p>
              <p className="text-xs text-gray-500 dark:text-slate-400">
                {isChannel ? 'Rename this channel and choose an icon.' : 'Rename this group and choose an icon.'}
              </p>
            </div>
          </div>

          <label className="block">
            <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-slate-400">
              {isChannel ? 'Channel name' : 'Group name'}
            </span>
            <div className="relative">
              {isChannel && (
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-gray-400">#</span>
              )}
              <input
                type="text"
                value={title}
                maxLength={80}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={isChannel ? 'announcements' : 'Optional group name'}
                className={`w-full rounded-lg border border-gray-300 bg-white py-2 text-sm text-gray-900 placeholder:text-gray-400 focus:border-transparent focus:outline-none focus:ring-2 focus:ring-[#81B81D]/50 dark:border-border dark:bg-surface-muted dark:text-slate-100 ${
                  isChannel ? 'pl-7 pr-3' : 'px-3'
                }`}
              />
            </div>
          </label>

          <div>
            <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-slate-400">
              Icon
            </span>
            <div className="relative flex items-center gap-2">
              <button
                type="button"
                onClick={() => setPickerOpen((open) => !open)}
                className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-gray-100 text-lg hover:bg-gray-200 dark:bg-surface-muted dark:hover:bg-surface-hover"
                aria-label="Choose icon"
                title="Choose icon"
              >
                {icon || (isChannel ? '#' : '👥')}
              </button>
              {icon && (
                <button
                  type="button"
                  onClick={() => setIcon(null)}
                  className="text-xs font-semibold text-gray-500 hover:text-gray-800 dark:text-slate-400 dark:hover:text-slate-100"
                >
                  Remove icon
                </button>
              )}
              <EmojiPicker
                open={pickerOpen}
                placement="below"
                className="left-0"
                onClose={() => setPickerOpen(false)}
                onPick={(emoji) => setIcon(emoji)}
              />
            </div>
          </div>

          {isChannel && (
            <label className="flex items-start gap-3 rounded-xl border border-gray-200 px-3 py-3 dark:border-border">
              <input
                type="checkbox"
                checked={postingRestricted}
                onChange={(e) => setPostingRestricted(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-gray-300 text-[#F97316] focus:ring-[#81B81D]"
              />
              <span>
                <span className="block text-sm font-medium text-gray-900 dark:text-slate-100">
                  Only admins can post
                </span>
                <span className="mt-0.5 block text-xs text-gray-500 dark:text-slate-400">
                  Turn this on to make the channel read-only for everyone else. You can turn it off later.
                </span>
              </span>
            </label>
          )}

          {error && (
            <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>
          )}
        </div>

        <div className="border-t border-gray-200 px-5 py-4 dark:border-border">
          <button
            type="button"
            onClick={submit}
            disabled={saving || (isChannel && !title.replace(/#/g, ' ').trim())}
            className="w-full rounded-lg bg-[#F97316] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#EA580C] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Save changes'}
          </button>
        </div>
      </div>
    </div>
  )
}
