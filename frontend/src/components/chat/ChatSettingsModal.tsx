import { useEffect, useMemo, useState } from 'react'
import type { ChatConversation, ChatUser } from '../../services/api'
import { conversationKind, conversationTitle } from './chatUtils'
import EmojiPicker from './EmojiPicker'
import ChatAvatar, { ConversationAvatar } from './ChatAvatar'
import ConversationImageField from './ConversationImageField'

interface ChatSettingsModalProps {
  conversation: ChatConversation
  myId: string
  users: ChatUser[]
  usersLoading: boolean
  usersError: string | null
  saving: boolean
  error: string | null
  onClose: () => void
  onSave: (patch: {
    title: string
    icon: string | null
    imageFile: File | null
    clearImage: boolean
    postingRestricted?: boolean
    memberIds?: string[]
  }) => void
}

export default function ChatSettingsModal({
  conversation,
  myId,
  users,
  usersLoading,
  usersError,
  saving,
  error,
  onClose,
  onSave,
}: ChatSettingsModalProps) {
  const kind = conversationKind(conversation)
  const isChannel = kind === 'channel'
  const isDirect = kind === 'direct'
  const ownerId = conversation.created_by
  const [title, setTitle] = useState((conversation.title || '').replace(/^#+\s*/, ''))
  const [icon, setIcon] = useState<string | null>(conversation.icon || null)
  const [imageFile, setImageFile] = useState<File | null>(null)
  const [imagePreview, setImagePreview] = useState<string | null>(conversation.image_url || null)
  const [clearImage, setClearImage] = useState(false)
  const [postingRestricted, setPostingRestricted] = useState(Boolean(conversation.posting_restricted))
  const [pickerOpen, setPickerOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<string[]>(() =>
    conversation.members.map((member) => member.id).filter((id) => id !== myId),
  )

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !saving) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, saving])

  const people = useMemo(() => {
    const byId = new Map<string, ChatUser>()
    for (const member of conversation.members) {
      if (member.id === myId) continue
      byId.set(member.id, member)
    }
    for (const user of users) {
      if (user.id === myId) continue
      if (!byId.has(user.id)) byId.set(user.id, user)
    }
    const rows = [...byId.values()]
    rows.sort((a, b) => a.name.localeCompare(b.name))
    return rows
  }, [conversation.members, myId, users])

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase()
    if (!term) return people
    return people.filter(
      (person) =>
        person.name.toLowerCase().includes(term) || (person.email || '').toLowerCase().includes(term),
    )
  }, [people, query])

  const lockedIds = useMemo(() => {
    const locked = new Set<string>([myId])
    if (ownerId) locked.add(ownerId)
    return locked
  }, [myId, ownerId])

  const toggle = (id: string) => {
    if (lockedIds.has(id) || saving) return
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const addablePeople = people.filter((person) => !lockedIds.has(person.id))
  const allPeopleSelected =
    addablePeople.length > 0 && addablePeople.every((person) => selected.includes(person.id))

  const addAllPeople = () => {
    if (saving) return
    setSelected((prev) => {
      const next = new Set(prev)
      for (const person of people) next.add(person.id)
      return [...next]
    })
  }

  useEffect(() => {
    return () => {
      if (imageFile && imagePreview?.startsWith('blob:')) URL.revokeObjectURL(imagePreview)
    }
  }, [imageFile, imagePreview])

  const pickImage = (file: File) => {
    setImageFile(file)
    setClearImage(false)
    setIcon(null)
    setImagePreview((current) => {
      if (current?.startsWith('blob:')) URL.revokeObjectURL(current)
      return URL.createObjectURL(file)
    })
  }

  const removeImage = () => {
    setImageFile(null)
    setClearImage(true)
    setImagePreview((current) => {
      if (current?.startsWith('blob:')) URL.revokeObjectURL(current)
      return null
    })
  }

  const submit = () => {
    if (saving) return
    const cleanTitle = isChannel ? title.replace(/#/g, ' ').trim() : title.trim()
    if (isChannel && !cleanTitle) return
    onSave({
      title: cleanTitle,
      icon,
      imageFile,
      clearImage: clearImage && !imageFile,
      ...(isChannel ? { postingRestricted, memberIds: selected } : {}),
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
        className="flex max-h-[90vh] w-full max-w-md flex-col overflow-hidden rounded-2xl bg-white shadow-2xl dark:bg-surface"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-gray-200 px-5 py-4 dark:border-border">
          <h2 id="chat-settings-title" className="text-lg font-semibold text-gray-900 dark:text-slate-100">
            {isChannel ? 'Channel settings' : isDirect ? 'Chat settings' : 'Group settings'}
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

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <div className="flex items-center gap-3">
            <ConversationAvatar
              conversation={{ ...conversation, title, icon }}
              myId={myId}
              icon={icon}
              imageUrl={imagePreview}
            />
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-gray-900 dark:text-slate-100">
                {conversationTitle({ ...conversation, title, icon }, myId)}
              </p>
              <p className="text-xs text-gray-500 dark:text-slate-400">
                {isChannel
                  ? 'Rename this channel, upload an image or icon, and set who belongs.'
                  : isDirect
                    ? 'Upload a custom image for this chat.'
                    : 'Rename this group and upload an image or icon.'}
              </p>
            </div>
          </div>

          {!isDirect && (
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
          )}

          <ConversationImageField
            previewUrl={imagePreview}
            disabled={saving}
            onPick={pickImage}
            onRemove={removeImage}
          />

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
                {icon || (isChannel ? '#' : isDirect ? '💬' : '👥')}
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
                onPick={(emoji) => {
                  setIcon(emoji)
                  removeImage()
                }}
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

          {isChannel && (
            <div>
              <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-slate-400">
                Members
              </span>
              <p className="mb-2 text-xs text-gray-500 dark:text-slate-400">
                Choose who can see this channel. The channel owner stays in the channel.
              </p>
              <div className="mb-2 flex items-center gap-2">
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
                  disabled={saving || addablePeople.length === 0 || allPeopleSelected}
                  className="shrink-0 rounded-lg border border-gray-300 px-3 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-border dark:text-slate-200 dark:hover:bg-surface-hover"
                >
                  {allPeopleSelected ? 'All added' : 'Add all'}
                </button>
              </div>
              <ul className="max-h-52 overflow-y-auto rounded-xl border border-gray-200 dark:border-border" aria-label="Channel members">
                <li className="flex items-center gap-3 px-3 py-2">
                  <ChatAvatar id={myId} name="You" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-gray-900 dark:text-slate-100">You</span>
                    <span className="block truncate text-xs text-gray-500 dark:text-slate-400">Always a member while you manage this channel</span>
                  </span>
                </li>
                {usersLoading && people.length === 0 ? (
                  <li className="px-3 py-4 text-center text-sm text-gray-500 dark:text-slate-400">Loading people…</li>
                ) : usersError && people.length === 0 ? (
                  <li className="px-3 py-4 text-center text-sm text-amber-700">{usersError}</li>
                ) : filtered.length === 0 ? (
                  <li className="px-3 py-4 text-center text-sm text-gray-500 dark:text-slate-400">No people match your search.</li>
                ) : (
                  filtered.map((person) => {
                    const locked = lockedIds.has(person.id)
                    const checked = locked || selected.includes(person.id)
                    return (
                      <li key={person.id}>
                        <button
                          type="button"
                          onClick={() => toggle(person.id)}
                          disabled={locked}
                          className={`flex w-full items-center gap-3 px-3 py-2 text-left transition-colors ${
                            checked ? 'bg-gray-50 dark:bg-surface-hover' : 'hover:bg-gray-50 dark:hover:bg-surface-hover'
                          } disabled:cursor-default`}
                          aria-pressed={checked}
                        >
                          <ChatAvatar id={person.id} name={person.name} online={person.online} />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium text-gray-900 dark:text-slate-100">
                              {person.name}
                              {person.id === ownerId ? ' · Owner' : ''}
                            </span>
                            <span className="block truncate text-xs text-gray-500 dark:text-slate-400">
                              {locked ? 'Stays in this channel' : person.online ? 'Active now' : person.email || 'Offline'}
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
            </div>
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
