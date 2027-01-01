import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChatUser } from '../../services/api'
import ChatAvatar, { ChannelAvatar, GroupAvatar } from './ChatAvatar'
import ConversationImageField from './ConversationImageField'
import EmojiPicker from './EmojiPicker'

export interface NewChatCreate {
  kind: 'direct' | 'group' | 'channel'
  memberIds: string[]
  title: string
  icon: string | null
  imageFile: File | null
  postingRestricted: boolean
}

interface NewChatModalProps {
  users: ChatUser[]
  myId: string
  usersLoading: boolean
  usersError: string | null
  creating: boolean
  error: string | null
  initialMode?: 'chat' | 'channel'
  onClose: () => void
  onCreate: (payload: NewChatCreate) => void
  onModeChange?: () => void
}

export default function NewChatModal({
  users,
  myId,
  usersLoading,
  usersError,
  creating,
  error,
  initialMode = 'chat',
  onClose,
  onCreate,
  onModeChange,
}: NewChatModalProps) {
  const [mode, setMode] = useState<'chat' | 'channel'>(initialMode)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<string[]>([])
  const [title, setTitle] = useState('')
  const [icon, setIcon] = useState<string | null>(null)
  const [imageFile, setImageFile] = useState<File | null>(null)
  const [imagePreview, setImagePreview] = useState<string | null>(null)
  const [postingRestricted, setPostingRestricted] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    return () => {
      if (imagePreview) URL.revokeObjectURL(imagePreview)
    }
  }, [imagePreview])

  const pickImage = (file: File) => {
    setImageFile(file)
    setImagePreview((current) => {
      if (current) URL.revokeObjectURL(current)
      return URL.createObjectURL(file)
    })
    setIcon(null)
  }

  const clearImage = () => {
    setImageFile(null)
    setImagePreview((current) => {
      if (current) URL.revokeObjectURL(current)
      return null
    })
  }

  useEffect(() => {
    searchRef.current?.focus()
  }, [mode])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !creating) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [creating, onClose])

  const selectableUsers = useMemo(
    () => (mode === 'channel' ? users.filter((user) => user.id !== myId) : users),
    [mode, myId, users],
  )

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase()
    if (!term) return selectableUsers
    return selectableUsers.filter(
      (u) => u.name.toLowerCase().includes(term) || (u.email || '').toLowerCase().includes(term),
    )
  }, [selectableUsers, query])

  const selectedUsers = selected
    .map((id) => users.find((u) => u.id === id))
    .filter((u): u is ChatUser => Boolean(u))
  const otherSelected = selected.filter((id) => id !== myId)
  const isSelfOnly = selected.length === 1 && selected[0] === myId
  const isGroup = mode === 'chat' && otherSelected.length > 1
  const channelName = title.replace(/#/g, ' ').trim()

  const toggle = (id: string) => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const allPeopleSelected = selectableUsers.length > 0 && selectableUsers.every((user) => selected.includes(user.id))

  const addAllPeople = () => {
    setSelected(selectableUsers.map((user) => user.id))
  }

  const submit = () => {
    if (creating) return
    if (mode === 'channel') {
      if (!channelName) return
      onCreate({
        kind: 'channel',
        memberIds: selected,
        title: channelName,
        icon: imageFile ? null : icon,
        imageFile,
        postingRestricted,
      })
      return
    }
    if (selected.length === 0) return
    onCreate({
      kind: isGroup ? 'group' : 'direct',
      memberIds: isSelfOnly ? [myId] : otherSelected.length > 0 ? otherSelected : selected,
      title: isGroup ? title.trim() : '',
      icon: isGroup && !imageFile ? icon : null,
      imageFile,
      postingRestricted: false,
    })
  }

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-chat-title"
      onClick={() => !creating && onClose()}
    >
      <div
        className="flex max-h-[85vh] w-full max-w-md flex-col overflow-hidden rounded-2xl bg-white shadow-2xl dark:bg-surface"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-gray-200 px-5 py-4 dark:border-border">
          <h2 id="new-chat-title" className="text-lg font-semibold text-gray-900 dark:text-slate-100">
            {mode === 'channel' ? 'New channel' : 'New message'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={creating}
            className="rounded-full p-1.5 text-gray-500 hover:bg-gray-100 hover:text-gray-800 disabled:opacity-50 dark:text-slate-400 dark:hover:bg-surface-hover dark:hover:text-slate-100"
            aria-label="Close"
          >
            <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="flex gap-1 border-b border-gray-200 px-5 py-2 dark:border-border">
          <button
            type="button"
            onClick={() => {
              setMode('chat')
              onModeChange?.()
            }}
            className={`rounded-full px-3 py-1.5 text-xs font-semibold ${
              mode === 'chat'
                ? 'bg-[#F97316] text-white'
                : 'bg-gray-100 text-gray-700 hover:bg-gray-200 dark:bg-surface-muted dark:text-slate-200'
            }`}
          >
            Chat
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('channel')
              setSelected((prev) => prev.filter((id) => id !== myId))
              onModeChange?.()
            }}
            className={`rounded-full px-3 py-1.5 text-xs font-semibold ${
              mode === 'channel'
                ? 'bg-[#F97316] text-white'
                : 'bg-gray-100 text-gray-700 hover:bg-gray-200 dark:bg-surface-muted dark:text-slate-200'
            }`}
          >
            # Channel
          </button>
        </div>

        <div className="space-y-3 border-b border-gray-200 px-5 py-3 dark:border-border">
          {mode === 'channel' ? (
            <>
              <div className="flex items-center gap-3">
                <ChannelAvatar icon={icon} imageUrl={imagePreview} />
                <div className="relative min-w-0 flex-1">
                  <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-gray-400">#</span>
                  <input
                    ref={searchRef}
                    type="text"
                    value={title}
                    maxLength={80}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="announcements"
                    aria-label="Channel name"
                    className="w-full rounded-lg border border-gray-300 bg-white py-2 pl-7 pr-3 text-sm text-gray-900 placeholder:text-gray-400 focus:border-transparent focus:outline-none focus:ring-2 focus:ring-[#81B81D]/50 dark:border-border dark:bg-surface-muted dark:text-slate-100"
                  />
                </div>
              </div>
              <p className="text-xs text-gray-500 dark:text-slate-400">
                Choose who can see this channel. You can change the members later.
              </p>
              {selectedUsers.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {selectedUsers.map((u) => (
                    <button
                      key={u.id}
                      type="button"
                      onClick={() => toggle(u.id)}
                      className="inline-flex items-center gap-1 rounded-full bg-gray-100 py-1 pl-1 pr-2 text-xs font-medium text-gray-800 hover:bg-gray-200 dark:bg-slate-700 dark:text-slate-100 dark:hover:bg-slate-600"
                      aria-label={`Remove ${u.name}`}
                    >
                      <ChatAvatar id={u.id} name={u.name} size="xs" />
                      {u.id === myId ? `${u.name} (You)` : u.name}
                      <span aria-hidden="true" className="text-gray-500 dark:text-slate-400">×</span>
                    </button>
                  ))}
                </div>
              )}
              <div className="flex items-center gap-2">
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search people by name or email"
                  className="min-w-0 flex-1 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 placeholder:text-gray-400 focus:border-transparent focus:outline-none focus:ring-2 focus:ring-[#81B81D]/50 dark:border-border dark:bg-surface-muted dark:text-slate-100"
                />
                <button
                  type="button"
                  onClick={addAllPeople}
                  disabled={creating || selectableUsers.length === 0 || allPeopleSelected}
                  className="shrink-0 rounded-lg border border-gray-300 px-3 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-border dark:text-slate-200 dark:hover:bg-surface-hover"
                >
                  {allPeopleSelected ? 'All added' : 'Add all'}
                </button>
              </div>
            </>
          ) : (
            <>
              {selectedUsers.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {selectedUsers.map((u) => (
                    <button
                      key={u.id}
                      type="button"
                      onClick={() => toggle(u.id)}
                      className="inline-flex items-center gap-1 rounded-full bg-gray-100 py-1 pl-1 pr-2 text-xs font-medium text-gray-800 hover:bg-gray-200 dark:bg-slate-700 dark:text-slate-100 dark:hover:bg-slate-600"
                      aria-label={`Remove ${u.name}`}
                    >
                      <ChatAvatar id={u.id} name={u.name} size="xs" />
                      {u.id === myId ? `${u.name} (You)` : u.name}
                      <span aria-hidden="true" className="text-gray-500 dark:text-slate-400">×</span>
                    </button>
                  ))}
                </div>
              )}
              <input
                ref={searchRef}
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search people by name or email"
                className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 placeholder:text-gray-400 focus:border-transparent focus:outline-none focus:ring-2 focus:ring-[#81B81D]/50 dark:border-border dark:bg-surface-muted dark:text-slate-100"
              />
              {isGroup && (
                <div className="flex items-center gap-2">
                  <GroupAvatar members={selectedUsers} icon={icon} imageUrl={imagePreview} />
                  <input
                    type="text"
                    value={title}
                    maxLength={80}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Group name (optional)"
                    className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 placeholder:text-gray-400 focus:border-transparent focus:outline-none focus:ring-2 focus:ring-[#81B81D]/50 dark:border-border dark:bg-surface-muted dark:text-slate-100"
                  />
                </div>
              )}
            </>
          )}

          {(mode === 'channel' || isGroup || isSelfOnly || otherSelected.length === 1) && (
            <ConversationImageField
              previewUrl={imagePreview}
              disabled={creating}
              onPick={pickImage}
              onRemove={clearImage}
            />
          )}

          {(mode === 'channel' || isGroup) && (
            <div className="relative flex items-center gap-2">
              <button
                type="button"
                onClick={() => setPickerOpen((open) => !open)}
                className="inline-flex h-9 items-center gap-2 rounded-full bg-gray-100 px-3 text-xs font-semibold text-gray-700 hover:bg-gray-200 dark:bg-surface-muted dark:text-slate-200 dark:hover:bg-surface-hover"
              >
                <span className="text-base">{icon || (mode === 'channel' ? '#' : '👥')}</span>
                {icon ? 'Change icon' : 'Add icon'}
              </button>
              {icon && (
                <button
                  type="button"
                  onClick={() => setIcon(null)}
                  className="text-xs font-semibold text-gray-500 hover:text-gray-800 dark:text-slate-400"
                >
                  Remove
                </button>
              )}
              <EmojiPicker
                open={pickerOpen}
                placement="below"
                className="left-0"
                onClose={() => setPickerOpen(false)}
                onPick={(emoji) => {
                  setIcon(emoji)
                  clearImage()
                }}
              />
            </div>
          )}

          {mode === 'channel' && (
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
                  Other people can read the channel, but they cannot chat until you turn this off.
                </span>
              </span>
            </label>
          )}
        </div>

        {(mode === 'chat' || mode === 'channel') && (
          <ul className="min-h-[12rem] flex-1 overflow-y-auto px-2 py-2" aria-label="People">
            {usersLoading ? (
              <li className="px-3 py-6 text-center text-sm text-gray-500 dark:text-slate-400">Loading people…</li>
            ) : usersError ? (
              <li className="px-3 py-6 text-center text-sm text-amber-700">{usersError}</li>
            ) : filtered.length === 0 ? (
              <li className="px-3 py-6 text-center text-sm text-gray-500 dark:text-slate-400">No people match your search.</li>
            ) : (
              filtered.map((u) => {
                const checked = selected.includes(u.id)
                return (
                  <li key={u.id}>
                    <button
                      type="button"
                      onClick={() => toggle(u.id)}
                      className={`flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition-colors ${
                        checked ? 'bg-gray-100 dark:bg-surface-hover' : 'hover:bg-gray-50 dark:hover:bg-surface-hover'
                      }`}
                      aria-pressed={checked}
                    >
                      <ChatAvatar id={u.id} name={u.name} online={u.online} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-gray-900 dark:text-slate-100">
                          {u.id === myId ? `${u.name} (You)` : u.name}
                        </span>
                        <span className="block truncate text-xs text-gray-500 dark:text-slate-400">
                          {u.id === myId ? 'Message yourself' : u.online ? 'Active now' : u.email || 'Offline'}
                        </span>
                      </span>
                      <span
                        className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 ${
                          checked ? 'border-[#81B81D] bg-[#81B81D] text-white' : 'border-gray-300 dark:border-slate-500'
                        }`}
                        aria-hidden="true"
                      >
                        {checked && (
                          <svg className="h-3 w-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
                          </svg>
                        )}
                      </span>
                    </button>
                  </li>
                )
              })
            )}
          </ul>
        )}

        <div className="border-t border-gray-200 px-5 py-4 dark:border-border">
          {error && (
            <p className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>
          )}
          <button
            type="button"
            onClick={submit}
            disabled={creating || (mode === 'channel' ? !channelName : selected.length === 0)}
            className="w-full rounded-lg bg-[#F97316] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#EA580C] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {creating
              ? 'Opening…'
              : mode === 'channel'
                ? selected.length > 0
                  ? `Create #${channelName || 'channel'} with ${selected.length} ${selected.length === 1 ? 'person' : 'people'}`
                  : `Create #${channelName || 'channel'}`
                : isGroup
                  ? `Create group with ${otherSelected.length + 1} people`
                  : isSelfOnly
                    ? 'Message yourself'
                    : otherSelected.length === 1
                      ? `Chat with ${users.find((u) => u.id === otherSelected[0])?.name ?? 'this person'}`
                      : 'Select people to chat with'}
          </button>
        </div>
      </div>
    </div>
  )
}
