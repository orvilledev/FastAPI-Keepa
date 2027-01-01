import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type UIEvent,
} from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useUser } from '../../contexts/UserContext'
import { useOptionalTeamChatFloat } from '../../contexts/TeamChatFloatContext'
import { messengerApi, type ChatConversation, type ChatMessage, type ChatReaction, type ChatUser } from '../../services/api'
import { getApiErrorDetail, getApiErrorStatus } from '../../utils/apiErrorMessage'
import {
  joinTypingChannel,
  notifyChatUnreadChanged,
  subscribeMessengerRealtime,
  type MessengerRealtimeEvent,
  type RealtimeMessageRow,
  type RealtimeReactionRow,
} from '../../lib/messengerRealtime'
import { ChatUploadError, uploadChatFile } from '../../lib/chatFileUpload'
import { rememberMutedConversations, setConversationMuted } from '../../lib/teamChatPreferences'
import AttachmentView, { FileCard } from './ChatAttachment'
import ChatAvatar, { ConversationAvatar } from './ChatAvatar'
import ChatMessageBody from './ChatMessageBody'
import { ChatFormatToolbar, ChatMentionPicker } from './ChatComposerFormat'
import {
  FORMAT_WRAP,
  filterMentionMembers,
  flattenChatMarkup,
  insertAtCursor,
  mentionQueryAt,
  mentionToken,
  messageMentionsUser,
  wrapSelection,
  type ChatMemberRef,
  type FormatKind,
} from './chatMarkup'
import { uploadConversationImage } from '../../lib/chatConversationImage'
import ChatSettingsModal from './ChatSettingsModal'
import EmojiPicker, { QUICK_REACTIONS } from './EmojiPicker'
import { clampFloatingElement } from './clampFloatingElement'
import NewChatModal, { type NewChatCreate } from './NewChatModal'
import SeenByReaders from './SeenByReaders'
import TeamChatFloatingPlaceholder from './TeamChatFloatingPlaceholder'
import TeamChatSoundToggle from './TeamChatSoundToggle'
import {
  GROUP_WINDOW_MS,
  MAX_FILE_BYTES,
  MAX_FILES_PER_SEND,
  MAX_MESSAGE_LENGTH,
  conversationKind,
  conversationTitle,
  isSelfDirect,
  dayKey,
  fileBadge,
  formatDaySeparator,
  formatFileSize,
  formatFullTimestamp,
  formatListTime,
  formatMessageTime,
  messagePreview,
  otherMembers,
  toTime,
} from './chatUtils'

type UploadStage = 'queued' | 'uploading' | 'sending'

type UiMessage = ChatMessage & {
  pending?: boolean
  failed?: boolean
  /** Set on local placeholders for files being uploaded. */
  upload?: { stage: UploadStage; progress: number }
}

interface StagedFile {
  id: string
  file: File
  previewUrl: string | null
}

interface UploadJob {
  file: File
  conversationId: string
  /** Storage path once the upload finished; retries then only resend the message. */
  path?: string
  abort?: () => void
  cancelled?: boolean
  failed?: boolean
}

function newLocalId(): string {
  return `local-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

interface ThreadState {
  conversationId: string | null
  messages: UiMessage[]
  pins: ChatMessage[]
  hasMore: boolean
  loading: boolean
  loadingOlder: boolean
  error: string | null
}

const EMPTY_THREAD: ThreadState = {
  conversationId: null,
  messages: [],
  pins: [],
  hasMore: false,
  loading: false,
  loadingOlder: false,
  error: null,
}

const PAGE_SIZE = 50
/** Polling is the safety net; with Realtime connected it only runs occasionally. */
const THREAD_POLL_FAST_MS = 5_000
const THREAD_POLL_SLOW_MS = 30_000
const LIST_POLL_FAST_MS = 15_000
const LIST_POLL_SLOW_MS = 60_000
const TYPING_TTL_MS = 4_000
const TYPING_SEND_EVERY_MS = 2_500
const COMPOSER_MAX_HEIGHT = 160
const CHANNELS_SECTION_KEY = 'team-chat-channels-open'
const CHATS_SECTION_KEY = 'team-chat-chats-open'

function readSectionOpen(key: string): boolean {
  try {
    return window.localStorage.getItem(key) !== '0'
  } catch {
    return true
  }
}

function writeSectionOpen(key: string, open: boolean): void {
  try {
    window.localStorage.setItem(key, open ? '1' : '0')
  } catch {
    // Ignore private-mode storage failures; the toggle still works for this session.
  }
}

function errorText(err: unknown, fallback: string): string {
  return getApiErrorDetail(err) || fallback
}

function isSetupError(err: unknown): string | null {
  const detail = getApiErrorDetail(err) || ''
  return getApiErrorStatus(err) === 503 && /create_messenger_chat|add_messenger_channels|add_messenger_member_preferences|add_messenger_message_pins|add_messenger_message_edits/i.test(detail) ? detail : null
}

function isLocal(message: UiMessage): boolean {
  return Boolean(message.pending || message.failed)
}

function sortMessages(messages: UiMessage[]): UiMessage[] {
  return [...messages].sort((a, b) => {
    const localDiff = Number(isLocal(a)) - Number(isLocal(b))
    if (localDiff !== 0) return localDiff
    return toTime(a.created_at) - toTime(b.created_at)
  })
}

function mergeMessages(existing: UiMessage[], incoming: ChatMessage[]): UiMessage[] {
  const byId = new Map(existing.map((m) => [m.id, m]))
  for (const message of incoming) {
    const prev = byId.get(message.id)
    byId.set(message.id, {
      ...prev,
      ...message,
      reactions: message.reactions ?? prev?.reactions ?? [],
      pending: false,
      failed: false,
    })
  }
  return sortMessages([...byId.values()])
}

function fromRealtimeRow(row: RealtimeMessageRow): ChatMessage {
  const deleted = Boolean(row.deleted_at)
  return {
    id: String(row.id),
    conversation_id: String(row.conversation_id),
    sender_id: row.sender_id ? String(row.sender_id) : null,
    body: deleted ? '' : row.body || '',
    created_at: row.created_at,
    deleted,
    attachment:
      !deleted && row.attachment_path
        ? {
            name: row.attachment_name || 'file',
            size: Number(row.attachment_size) || 0,
            mime_type: row.attachment_type || 'application/octet-stream',
          }
        : null,
    reactions: [],
    pinned: !deleted && Boolean(row.pinned_at),
    pinned_at: deleted ? null : row.pinned_at ?? null,
    pinned_by: deleted || !row.pinned_by ? null : String(row.pinned_by),
    edited: !deleted && Boolean(row.edited_at),
    edited_at: deleted ? null : row.edited_at ?? null,
  }
}

function pinPreview(message: ChatMessage): string {
  if (message.deleted) return 'Message unsent'
  const text = flattenChatMarkup((message.body || '').trim())
  if (text) return text
  if (message.attachment?.name) return message.attachment.name
  return 'Pinned message'
}

function withPinnedMessage(pins: ChatMessage[], message: ChatMessage): ChatMessage[] {
  const next = pins.filter((pin) => pin.id !== message.id)
  if (message.pinned && !message.deleted) next.unshift(message)
  return next
}

function applyReactionRow(
  reactions: ChatReaction[] | undefined,
  row: RealtimeReactionRow,
  myId: string,
): ChatReaction[] {
  const emoji = String(row.emoji || '')
  const userId = String(row.user_id || '')
  if (!emoji || !userId) return reactions ?? []
  const removed = Boolean(row.removed_at)
  const mine = userId === myId
  const current = [...(reactions ?? [])]
  const index = current.findIndex((item) => item.emoji === emoji)

  if (removed) {
    if (index < 0) return current
    const item = current[index]
    const nextCount = Math.max(0, item.count - 1)
    if (nextCount === 0) {
      current.splice(index, 1)
      return current
    }
    current[index] = {
      ...item,
      count: nextCount,
      reacted_by_me: mine ? false : item.reacted_by_me,
    }
    return current
  }

  if (index < 0) {
    current.push({ emoji, count: 1, reacted_by_me: mine })
  } else {
    const item = current[index]
    if (mine && item.reacted_by_me) return current
    current[index] = {
      emoji,
      count: item.count + 1,
      reacted_by_me: item.reacted_by_me || mine,
    }
  }
  return current.sort((a, b) => b.count - a.count || a.emoji.localeCompare(b.emoji))
}

function isDesktopWidth(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(min-width: 768px)').matches
}

function UploadStatus({ message }: { message: UiMessage }) {
  const size = formatFileSize(message.attachment?.size ?? 0)
  if (message.failed) return <>{size} · Not sent</>
  const upload = message.upload
  if (!upload || upload.stage === 'queued') return <>{size} · Waiting to upload…</>
  if (upload.stage === 'sending') return <>{size} · Sending…</>
  const percent = Math.round(upload.progress * 100)
  return (
    <span className="block">
      <span
        className="mt-1 block h-1.5 w-full overflow-hidden rounded-full bg-white/20"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-label="Upload progress"
      >
        <span className="block h-full rounded-full bg-[#F97316] transition-[width] duration-200" style={{ width: `${percent}%` }} />
      </span>
      <span className="mt-1 block">
        Uploading {percent}% of {size}
      </span>
    </span>
  )
}

const ICONS = {
  compose: (
    <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
    </svg>
  ),
  send: (
    <svg className="h-5 w-5" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3.4 20.4l17.45-7.48a1 1 0 000-1.84L3.4 3.6a.993.993 0 00-1.39.91L2 9.12c0 .5.37.93.87.99L17 12 2.87 13.88c-.5.07-.87.5-.87 1l.01 4.61c0 .71.73 1.2 1.39.91z" />
    </svg>
  ),
  back: (
    <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
    </svg>
  ),
  chat: (
    <svg className="h-10 w-10" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M8 10h.01M12 10h.01M16 10h.01M21 12c0 4.418-4.03 8-9 8a9.86 9.86 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
    </svg>
  ),
  unsend: (
    <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
    </svg>
  ),
  leave: (
    <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
    </svg>
  ),
  arrowDown: (
    <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 14l-7 7m0 0l-7-7m7 7V3" />
    </svg>
  ),
  attach: (
    <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13" />
    </svg>
  ),
  emoji: (
    <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M14.828 14.828a4 4 0 01-5.656 0M9 10h.01M15 10h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
    </svg>
  ),
  mute: (
    <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z" />
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2" />
    </svg>
  ),
  unmute: (
    <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.536 8.464a5 5 0 010 7.072M12 6v12m0 0l-3.536-3.536A2 2 0 007.05 14H5a1 1 0 01-1-1v-2a1 1 0 011-1h2.05a2 2 0 001.414-.586L12 6z" />
    </svg>
  ),
  more: (
    <svg className="h-4 w-4" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 7a1.5 1.5 0 110-3 1.5 1.5 0 010 3zm0 6.5a1.5 1.5 0 110-3 1.5 1.5 0 010 3zM12 20a1.5 1.5 0 110-3 1.5 1.5 0 010 3z" />
    </svg>
  ),
  settings: (
    <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31-2.37-2.37.996.608 2.296.07 2.572-1.065z" />
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
    </svg>
  ),
  close: (
    <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M6 18L18 6M6 6l12 12" />
    </svg>
  ),
  pin: (
    <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 4.5l4.5 4.5-2.1.7-3.2 3.2.4 4.1-2.2-2.2-4.6 4.6-1.4-1.4 4.6-4.6L8.8 11.2l4.1.4 3.2-3.2.7-2.1z" />
    </svg>
  ),
  edit: (
    <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.232 5.232l3.536 3.536M4 20h4.5L19.5 9.5a2.121 2.121 0 00-3-3L5.5 17.5 4 20z" />
    </svg>
  ),
  chevron: (
    <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M19 9l-7 7-7-7" />
    </svg>
  ),
  upload: (
    <svg className="h-8 w-8" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" />
    </svg>
  ),
}

function MessageReactionBar({
  mine,
  pickerOpen,
  onTogglePicker,
  onReact,
  onClosePicker,
}: {
  mine: boolean
  pickerOpen: boolean
  onTogglePicker: () => void
  onReact: (emoji: string) => void
  onClosePicker: () => void
}) {
  const barRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const bar = barRef.current
    if (!bar) return undefined
    const clamp = () => clampFloatingElement(bar, 6)
    clamp()
    const scroller = bar.closest('[role="log"]')
    window.addEventListener('resize', clamp)
    scroller?.addEventListener('scroll', clamp)
    return () => {
      window.removeEventListener('resize', clamp)
      scroller?.removeEventListener('scroll', clamp)
    }
  }, [mine, pickerOpen])

  return (
    <div
      ref={barRef}
      className={`absolute -top-3 z-10 flex w-max items-center gap-0.5 rounded-full border border-gray-200 bg-white p-0.5 shadow-sm transition-opacity focus-within:opacity-100 group-hover:opacity-100 dark:border-border dark:bg-surface ${
        pickerOpen ? 'opacity-100' : 'opacity-0'
      } ${mine ? 'right-0' : 'left-0'}`}
    >
      {QUICK_REACTIONS.map((emoji) => (
        <button
          key={emoji}
          type="button"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm hover:bg-gray-100 dark:hover:bg-surface-hover"
          onClick={() => onReact(emoji)}
          aria-label={`React with ${emoji}`}
          title={emoji}
        >
          {emoji}
        </button>
      ))}
      <button
        type="button"
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-gray-500 hover:bg-gray-100 dark:hover:bg-surface-hover"
        onClick={onTogglePicker}
        aria-label="More reactions"
        title="More"
      >
        +
      </button>
      {pickerOpen && (
        <EmojiPicker
          open
          placement="above"
          className={mine ? 'right-0' : 'left-0'}
          onClose={onClosePicker}
          onPick={onReact}
        />
      )}
    </div>
  )
}

export type TeamChatProps = {
  variant?: 'page' | 'float' | 'window'
  conversationId?: string | null
  onConversationChange?: (conversationId: string | null) => void
  paused?: boolean
}

export function TeamChatView({
  variant = 'page',
  conversationId,
  onConversationChange,
  paused = false,
}: TeamChatProps) {
  const { userInfo, authUser, displayName } = useUser()
  const myId: string = userInfo?.id || authUser?.id || ''
  const myName = displayName || userInfo?.email || 'Someone'
  const navigate = useNavigate()
  const float = useOptionalTeamChatFloat()
  const [searchParams, setSearchParams] = useSearchParams()
  const compact = variant === 'float'
  const fillWindow = variant === 'window'
  const activeId = compact ? conversationId ?? null : searchParams.get('c')

  const [conversations, setConversations] = useState<ChatConversation[]>([])
  const [listLoading, setListLoading] = useState(true)
  const [listError, setListError] = useState<string | null>(null)
  const [setupError, setSetupError] = useState<string | null>(null)
  const [users, setUsers] = useState<ChatUser[]>([])
  const [usersLoading, setUsersLoading] = useState(false)
  const [usersError, setUsersError] = useState<string | null>(null)
  const [thread, setThread] = useState<ThreadState>(EMPTY_THREAD)
  const [missingId, setMissingId] = useState<string | null>(null)
  const [realtimeOn, setRealtimeOn] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editDraft, setEditDraft] = useState('')
  const [savingEdit, setSavingEdit] = useState(false)
  const [search, setSearch] = useState('')
  const [channelsOpen, setChannelsOpen] = useState(() => readSectionOpen(CHANNELS_SECTION_KEY))
  const [chatsOpen, setChatsOpen] = useState(() => readSectionOpen(CHATS_SECTION_KEY))
  const [showNewChat, setShowNewChat] = useState(false)
  const [newChatMode, setNewChatMode] = useState<'chat' | 'channel'>('chat')
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const [showSettings, setShowSettings] = useState(false)
  const [savingSettings, setSavingSettings] = useState(false)
  const [settingsError, setSettingsError] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [typing, setTyping] = useState<Record<string, { name: string; until: number }>>({})
  const [showNewPill, setShowNewPill] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [leaving, setLeaving] = useState(false)
  const [hiding, setHiding] = useState(false)
  const [muting, setMuting] = useState(false)
  const [rowMenuId, setRowMenuId] = useState<string | null>(null)
  const [staged, setStaged] = useState<Record<string, StagedFile[]>>({})
  const [dragActive, setDragActive] = useState(false)
  const [composerEmojiOpen, setComposerEmojiOpen] = useState(false)
  const [reactionPickerFor, setReactionPickerFor] = useState<string | null>(null)
  const [mentionTarget, setMentionTarget] = useState<'composer' | 'edit' | null>(null)
  const [mentionQuery, setMentionQuery] = useState('')
  const [mentionStart, setMentionStart] = useState(0)
  const [mentionIndex, setMentionIndex] = useState(0)

  const activeIdRef = useRef<string | null>(activeId)
  const threadRef = useRef<ThreadState>(thread)
  const conversationsRef = useRef<ChatConversation[]>(conversations)
  const scrollRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const editTextareaRef = useRef<HTMLTextAreaElement>(null)
  const nearBottomRef = useRef(true)
  const scrollModeRef = useRef<'instant' | 'smooth' | null>(null)
  const restoreScrollRef = useRef<{ height: number; top: number } | null>(null)
  const loadingOlderRef = useRef(false)
  const listRefreshTimerRef = useRef<number | null>(null)
  const markReadTimerRef = useRef<number | null>(null)
  const typingChannelRef = useRef<ReturnType<typeof joinTypingChannel> | null>(null)
  const lastTypingSentRef = useRef(0)
  const autoSelectedRef = useRef(false)
  const listEpochRef = useRef(0)
  const justHiddenIdRef = useRef<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const uploadJobsRef = useRef(new Map<string, UploadJob>())
  /** Files upload one at a time so they arrive in the order they were sent. */
  const uploadChainRef = useRef<Promise<void>>(Promise.resolve())
  const stagedRef = useRef(staged)
  const dragDepthRef = useRef(0)

  threadRef.current = thread
  conversationsRef.current = conversations
  activeIdRef.current = activeId
  stagedRef.current = staged

  const draft = activeId ? drafts[activeId] ?? '' : ''
  const stagedFiles = useMemo(() => (activeId ? staged[activeId] ?? [] : []), [activeId, staged])

  const selectConversation = useCallback(
    (nextConversationId: string | null, replace = false) => {
      if (compact) {
        onConversationChange?.(nextConversationId)
        return
      }
      const next = new URLSearchParams(searchParams)
      if (nextConversationId) next.set('c', nextConversationId)
      else next.delete('c')
      setSearchParams(next, { replace })
    },
    [compact, onConversationChange, searchParams, setSearchParams],
  )

  const startFloating = useCallback(() => {
    if (!float) return
    float.startFloating(activeId)
    const nextPath = float.lastAppPath || '/dashboard'
    navigate(nextPath)
  }, [activeId, float, navigate])

  // --- Conversation list ----------------------------------------------------

  const loadConversations = useCallback(async () => {
    const epoch = listEpochRef.current
    try {
      const rows = await messengerApi.listConversations()
      if (epoch !== listEpochRef.current) return
      const hiddenId = justHiddenIdRef.current
      const visible = hiddenId ? rows.filter((row) => row.id !== hiddenId) : rows
      rememberMutedConversations(visible)
      setConversations(visible)
      setListError(null)
      setSetupError(null)
    } catch (err) {
      if (epoch !== listEpochRef.current) return
      const setup = isSetupError(err)
      if (setup) setSetupError(setup)
      else setListError(errorText(err, 'Could not load your chats.'))
    } finally {
      if (epoch === listEpochRef.current) setListLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!rowMenuId) return
    const close = () => setRowMenuId(null)
    window.addEventListener('click', close)
    return () => window.removeEventListener('click', close)
  }, [rowMenuId])

  const scheduleListRefresh = useCallback(() => {
    if (listRefreshTimerRef.current !== null) window.clearTimeout(listRefreshTimerRef.current)
    listRefreshTimerRef.current = window.setTimeout(() => {
      listRefreshTimerRef.current = null
      void loadConversations()
    }, 500)
  }, [loadConversations])

  const loadUsers = useCallback(async () => {
    setUsersLoading(true)
    try {
      setUsers(await messengerApi.listUsers())
      setUsersError(null)
    } catch (err) {
      setUsersError(errorText(err, 'Could not load people.'))
    } finally {
      setUsersLoading(false)
    }
  }, [])

  const upsertConversation = useCallback((conversation: ChatConversation) => {
    setConversationMuted(conversation.id, Boolean(conversation.muted))
    setConversations((prev) => {
      const rest = prev.filter((c) => c.id !== conversation.id)
      return [conversation, ...rest].sort(
        (a, b) =>
          toTime(b.last_message_at || b.created_at) - toTime(a.last_message_at || a.created_at),
      )
    })
  }, [])

  // --- Read receipts --------------------------------------------------------

  const markRead = useCallback(
    async (conversationId: string) => {
      if (paused || document.visibilityState !== 'visible') return
      if (activeIdRef.current !== conversationId) return
      const conversation = conversationsRef.current.find((c) => c.id === conversationId)
      if (conversation) {
        const mine = conversation.members.find((m) => m.id === myId)
        const current = threadRef.current
        const confirmed =
          current.conversationId === conversationId ? current.messages.filter((m) => !isLocal(m)) : []
        const newestInThread = toTime(confirmed[confirmed.length - 1]?.created_at)
        const newest = Math.max(toTime(conversation.last_message_at), newestInThread)
        const behind = conversation.unread_count > 0 || newest > toTime(mine?.last_read_at ?? null)
        if (!behind) return
      }
      try {
        const result = await messengerApi.markRead(conversationId)
        setConversations((prev) =>
          prev.map((c) =>
            c.id === conversationId
              ? {
                  ...c,
                  unread_count: 0,
                  members: c.members.map((m) =>
                    m.id === myId ? { ...m, last_read_at: result.last_read_at } : m,
                  ),
                }
              : c,
          ),
        )
        notifyChatUnreadChanged()
      } catch {
        // Read receipts are best effort.
      }
    },
    [myId, paused],
  )

  const scheduleMarkRead = useCallback(
    (conversationId: string) => {
      if (markReadTimerRef.current !== null) window.clearTimeout(markReadTimerRef.current)
      markReadTimerRef.current = window.setTimeout(() => {
        markReadTimerRef.current = null
        void markRead(conversationId)
      }, 600)
    },
    [markRead],
  )

  // --- Messages -------------------------------------------------------------

  const applyIncoming = useCallback(
    (conversationId: string, incoming: ChatMessage[], fromRealtime = false) => {
      if (incoming.length === 0) return
      const current = threadRef.current
      if (current.conversationId !== conversationId) return
      const known = new Set(current.messages.map((m) => m.id))
      const fresh = incoming.filter((m) => !known.has(m.id))
      const freshFromOthers = fresh.filter((m) => m.sender_id !== myId)
      const freshFromMe = fresh.some((m) => m.sender_id === myId)

      if (fresh.length > 0) {
        if (nearBottomRef.current || freshFromMe) scrollModeRef.current = 'smooth'
        else if (freshFromOthers.length > 0) setShowNewPill(true)
      }

      setThread((t) => {
        if (t.conversationId !== conversationId) return t
        let base = t.messages
        if (fromRealtime) {
          // Our own message echoed back before the send request returned: drop its placeholder.
          for (const message of incoming) {
            if (message.sender_id !== myId) continue
            const placeholder = base.find(
              (m) =>
                m.pending &&
                (!m.upload || m.upload.stage === 'sending') &&
                m.body === message.body &&
                (m.attachment?.name ?? null) === (message.attachment?.name ?? null),
            )
            if (placeholder) base = base.filter((m) => m.id !== placeholder.id)
          }
        }
        return { ...t, messages: mergeMessages(base, incoming) }
      })

      if (freshFromOthers.length > 0) {
        const senders = new Set(freshFromOthers.map((m) => m.sender_id))
        setTyping((prev) => {
          const next = { ...prev }
          let changed = false
          for (const id of senders) {
            if (id && next[id]) {
              delete next[id]
              changed = true
            }
          }
          return changed ? next : prev
        })
        scheduleMarkRead(conversationId)
      }
    },
    [myId, scheduleMarkRead],
  )

  const loadThread = useCallback(
    async (conversationId: string) => {
      loadingOlderRef.current = false
      setThread({ ...EMPTY_THREAD, conversationId, loading: true })
      try {
        const page = await messengerApi.listMessages(conversationId, { limit: PAGE_SIZE })
        if (activeIdRef.current !== conversationId) return
        scrollModeRef.current = 'instant'
        setThread({
          conversationId,
          messages: sortMessages(page.messages),
          pins: page.pins,
          hasMore: page.has_more,
          loading: false,
          loadingOlder: false,
          error: null,
        })
        scheduleMarkRead(conversationId)
      } catch (err) {
        if (activeIdRef.current !== conversationId) return
        const setup = isSetupError(err)
        if (setup) setSetupError(setup)
        setThread((t) => ({
          ...t,
          loading: false,
          error:
            getApiErrorStatus(err) === 404
              ? 'This conversation is no longer available.'
              : errorText(err, 'Could not load messages.'),
        }))
      }
    },
    [scheduleMarkRead],
  )

  const pollThread = useCallback(async () => {
    const conversationId = activeIdRef.current
    const current = threadRef.current
    if (!conversationId || current.conversationId !== conversationId || current.loading || current.error) return
    try {
      const page = await messengerApi.listMessages(conversationId, { limit: PAGE_SIZE })
      if (activeIdRef.current !== conversationId) return
      const confirmed = threadRef.current.messages.filter((m) => !isLocal(m))
      const lastKnown = confirmed[confirmed.length - 1]
      const oldestInPage = page.messages[0]
      let incoming = page.messages
      if (
        lastKnown &&
        page.has_more &&
        oldestInPage &&
        toTime(oldestInPage.created_at) > toTime(lastKnown.created_at)
      ) {
        // More arrived than one page holds: fill the gap so nothing is skipped.
        const gap = await messengerApi.listMessages(conversationId, { after: lastKnown.created_at, limit: 100 })
        if (activeIdRef.current !== conversationId) return
        incoming = [...gap.messages, ...incoming]
      }
      const known = new Map(threadRef.current.messages.map((m) => [m.id, m]))
      const changed = incoming.some((m) => {
        const before = known.get(m.id)
        return !before || before.deleted !== m.deleted || Boolean(before.pinned) !== Boolean(m.pinned)
      })
      if (changed) applyIncoming(conversationId, incoming)
      setThread((t) => (t.conversationId === conversationId ? { ...t, pins: page.pins } : t))
    } catch {
      // The next poll or a Realtime event will catch up.
    }
  }, [applyIncoming])

  const loadOlder = useCallback(async () => {
    const current = threadRef.current
    const conversationId = current.conversationId
    if (!conversationId || !current.hasMore || current.loading || loadingOlderRef.current) return
    const first = current.messages.find((m) => !isLocal(m))
    if (!first) return
    loadingOlderRef.current = true
    setThread((t) => ({ ...t, loadingOlder: true }))
    try {
      const page = await messengerApi.listMessages(conversationId, { before: first.created_at, limit: PAGE_SIZE })
      if (threadRef.current.conversationId !== conversationId) return
      const el = scrollRef.current
      restoreScrollRef.current = el ? { height: el.scrollHeight, top: el.scrollTop } : null
      setThread((t) =>
        t.conversationId === conversationId
          ? { ...t, messages: mergeMessages(t.messages, page.messages), hasMore: page.has_more, loadingOlder: false }
          : t,
      )
    } catch (err) {
      setThread((t) => ({ ...t, loadingOlder: false }))
      setActionError(errorText(err, 'Could not load older messages.'))
    } finally {
      loadingOlderRef.current = false
    }
  }, [])

  const patchMessage = useCallback((conversationId: string, messageId: string, patch: Partial<UiMessage>) => {
    setThread((t) =>
      t.conversationId === conversationId
        ? { ...t, messages: t.messages.map((m) => (m.id === messageId ? { ...m, ...patch } : m)) }
        : t,
    )
  }, [])

  /** Swap a local placeholder for the saved message and bump the conversation to the top. */
  const confirmSent = useCallback(
    (conversationId: string, localId: string, saved: ChatMessage) => {
      setThread((t) =>
        t.conversationId === conversationId
          ? { ...t, messages: mergeMessages(t.messages.filter((m) => m.id !== localId), [saved]) }
          : t,
      )
      setConversations((prev) => {
        const existing = prev.find((c) => c.id === conversationId)
        if (!existing) return prev
        const updated: ChatConversation = {
          ...existing,
          last_message_at: saved.created_at,
          last_message: { body: messagePreview(saved), sender_id: myId, created_at: saved.created_at },
          members: existing.members.map((m) => (m.id === myId ? { ...m, last_read_at: saved.created_at } : m)),
        }
        return [updated, ...prev.filter((c) => c.id !== conversationId)]
      })
    },
    [myId],
  )

  const runUpload = useCallback(
    async (localId: string) => {
      const job = uploadJobsRef.current.get(localId)
      if (!job || job.cancelled) return
      const { file, conversationId } = job
      try {
        if (!job.path) {
          patchMessage(conversationId, localId, { upload: { stage: 'uploading', progress: 0 } })
          const ticket = await messengerApi.requestUpload(conversationId, { file_name: file.name, size: file.size })
          if (job.cancelled) return
          let lastPercent = 0
          const handle = uploadChatFile(ticket.upload_url, file, (fraction) => {
            const percent = Math.floor(fraction * 100)
            if (percent === lastPercent) return
            lastPercent = percent
            patchMessage(conversationId, localId, { upload: { stage: 'uploading', progress: fraction } })
          })
          job.abort = handle.abort
          await handle.promise
          job.abort = undefined
          job.path = ticket.path
        }
        if (job.cancelled) return
        patchMessage(conversationId, localId, { upload: { stage: 'sending', progress: 1 } })
        const saved = await messengerApi.sendMessage(conversationId, '', {
          path: job.path,
          name: file.name,
          mime_type: file.type || 'application/octet-stream',
        })
        uploadJobsRef.current.delete(localId)
        confirmSent(conversationId, localId, saved)
      } catch (err) {
        job.abort = undefined
        if (job.cancelled || (err instanceof ChatUploadError && err.aborted)) return
        job.failed = true
        patchMessage(conversationId, localId, { pending: false, failed: true, upload: undefined })
        if (activeIdRef.current === conversationId) {
          setActionError(
            err instanceof ChatUploadError ? err.message : errorText(err, `${file.name} was not sent.`),
          )
        }
      }
    },
    [patchMessage, confirmSent],
  )

  const enqueueUpload = useCallback(
    (localId: string) => {
      uploadChainRef.current = uploadChainRef.current.then(() => runUpload(localId))
    },
    [runUpload],
  )

  const sendFiles = useCallback(
    (files: File[], conversationId: string) => {
      if (!myId || files.length === 0) return
      const current = conversationsRef.current.find((c) => c.id === conversationId)
      if (current && current.can_post === false) return
      const now = Date.now()
      const placeholders: UiMessage[] = files.map((file, index) => {
        const localId = newLocalId()
        uploadJobsRef.current.set(localId, { file, conversationId })
        return {
          id: localId,
          conversation_id: conversationId,
          sender_id: myId,
          body: '',
          created_at: new Date(now + index).toISOString(),
          deleted: false,
          attachment: { name: file.name, size: file.size, mime_type: file.type || 'application/octet-stream' },
          pending: true,
          upload: { stage: 'queued', progress: 0 },
        }
      })
      scrollModeRef.current = 'smooth'
      setThread((t) =>
        t.conversationId === conversationId ? { ...t, messages: sortMessages([...t.messages, ...placeholders]) } : t,
      )
      placeholders.forEach((p) => enqueueUpload(p.id))
    },
    [myId, enqueueUpload],
  )

  const retryUpload = (localId: string) => {
    const job = uploadJobsRef.current.get(localId)
    if (!job) return
    job.failed = false
    job.cancelled = false
    setActionError(null)
    patchMessage(job.conversationId, localId, {
      pending: true,
      failed: false,
      upload: { stage: job.path ? 'sending' : 'queued', progress: job.path ? 1 : 0 },
    })
    enqueueUpload(localId)
  }

  /** Stop an upload (or drop a failed one) and delete anything already stored. */
  const cancelUpload = (localId: string) => {
    const job = uploadJobsRef.current.get(localId)
    if (job) {
      job.cancelled = true
      job.abort?.()
      uploadJobsRef.current.delete(localId)
      if (job.path) void messengerApi.discardUpload(job.conversationId, job.path).catch(() => undefined)
    }
    setThread((t) => ({ ...t, messages: t.messages.filter((m) => m.id !== localId) }))
  }

  const sendText = useCallback(
    async (text: string, retryId?: string) => {
      const conversationId = activeIdRef.current
      if (!conversationId || !myId) return
      const current = conversationsRef.current.find((c) => c.id === conversationId)
      if (current && current.can_post === false) return
      const body = text.trim()
      if (!body || body.length > MAX_MESSAGE_LENGTH) return
      const localId = retryId ?? newLocalId()
      const placeholder: UiMessage = {
        id: localId,
        conversation_id: conversationId,
        sender_id: myId,
        body,
        created_at: new Date().toISOString(),
        deleted: false,
        pending: true,
      }
      scrollModeRef.current = 'smooth'
      setActionError(null)
      setThread((t) =>
        t.conversationId === conversationId
          ? { ...t, messages: sortMessages([...t.messages.filter((m) => m.id !== localId), placeholder]) }
          : t,
      )
      try {
        const saved = await messengerApi.sendMessage(conversationId, body)
        confirmSent(conversationId, localId, saved)
      } catch (err) {
        setThread((t) =>
          t.conversationId === conversationId
            ? {
                ...t,
                messages: t.messages.map((m) => (m.id === localId ? { ...m, pending: false, failed: true } : m)),
              }
            : t,
        )
        setActionError(errorText(err, 'Your message was not sent.'))
      }
    },
    [myId, confirmSent],
  )

  const removeFailed = (messageId: string) => {
    if (uploadJobsRef.current.has(messageId)) {
      cancelUpload(messageId)
      return
    }
    setThread((t) => ({ ...t, messages: t.messages.filter((m) => m.id !== messageId) }))
  }

  const retryFailed = (message: UiMessage) => {
    if (uploadJobsRef.current.has(message.id)) retryUpload(message.id)
    else void sendText(message.body, message.id)
  }

  const unsend = async (message: UiMessage) => {
    const prompt = message.attachment
      ? 'Unsend this file for everyone? It will be deleted.'
      : 'Unsend this message for everyone?'
    if (!window.confirm(prompt)) return
    try {
      const updated = await messengerApi.unsendMessage(message.id)
      if (editingId === message.id) cancelEdit()
      setThread((t) => ({
        ...t,
        messages: t.messages.map((m) =>
          m.id === updated.id
            ? { ...m, body: '', deleted: true, attachment: null, reactions: [], pinned: false, pinned_at: null, pinned_by: null, edited: false, edited_at: null }
            : m,
        ),
        pins: t.pins.filter((pin) => pin.id !== updated.id),
      }))
      scheduleListRefresh()
    } catch (err) {
      setActionError(errorText(err, 'Could not unsend the message.'))
    }
  }

  const startEdit = (message: UiMessage) => {
    if (message.deleted || isLocal(message) || message.sender_id !== myId) return
    setEditingId(message.id)
    setEditDraft(message.body || '')
    setActionError(null)
  }

  const cancelEdit = () => {
    setEditingId(null)
    setEditDraft('')
    setSavingEdit(false)
    closeMention()
  }

  const saveEdit = async (message: UiMessage) => {
    if (editingId !== message.id || savingEdit) return
    const text = editDraft.trim()
    if (!text && !message.attachment) {
      setActionError('Message cannot be empty.')
      return
    }
    if (text.length > MAX_MESSAGE_LENGTH) {
      setActionError(`Messages are limited to ${MAX_MESSAGE_LENGTH} characters.`)
      return
    }
    if (text === (message.body || '').trim()) {
      cancelEdit()
      return
    }
    setSavingEdit(true)
    try {
      const updated = await messengerApi.editMessage(message.id, text)
      setThread((t) => ({
        ...t,
        messages: t.messages.map((m) =>
          m.id === updated.id
            ? { ...m, body: updated.body, edited: updated.edited, edited_at: updated.edited_at }
            : m,
        ),
        pins: t.pins.map((pin) =>
          pin.id === updated.id
            ? { ...pin, body: updated.body, edited: updated.edited, edited_at: updated.edited_at }
            : pin,
        ),
      }))
      cancelEdit()
      scheduleListRefresh()
    } catch (err) {
      setSavingEdit(false)
      setActionError(errorText(err, 'Could not edit the message.'))
    }
  }

  const toggleReaction = async (message: UiMessage, emoji: string) => {
    if (message.deleted || isLocal(message)) return
    setReactionPickerFor(null)
    const previous = message.reactions ?? []
    // Optimistic update so the chip feels instant.
    const existing = previous.find((item) => item.emoji === emoji)
    const mine = Boolean(existing?.reacted_by_me)
    let optimistic: ChatReaction[]
    if (mine && existing) {
      optimistic = previous
        .map((item) =>
          item.emoji === emoji
            ? { ...item, count: item.count - 1, reacted_by_me: false }
            : item,
        )
        .filter((item) => item.count > 0)
    } else if (existing) {
      optimistic = previous.map((item) =>
        item.emoji === emoji ? { ...item, count: item.count + 1, reacted_by_me: true } : item,
      )
    } else {
      optimistic = [...previous, { emoji, count: 1, reacted_by_me: true }].sort(
        (a, b) => b.count - a.count || a.emoji.localeCompare(b.emoji),
      )
    }
    setThread((t) => ({
      ...t,
      messages: t.messages.map((m) => (m.id === message.id ? { ...m, reactions: optimistic } : m)),
    }))
    try {
      const updated = await messengerApi.toggleReaction(message.id, emoji)
      setThread((t) => ({
        ...t,
        messages: t.messages.map((m) =>
          m.id === updated.id ? { ...m, reactions: updated.reactions ?? [] } : m,
        ),
      }))
    } catch (err) {
      setThread((t) => ({
        ...t,
        messages: t.messages.map((m) => (m.id === message.id ? { ...m, reactions: previous } : m)),
      }))
      setActionError(errorText(err, 'Could not update the reaction.'))
    }
  }

  const togglePin = async (message: UiMessage) => {
    if (message.deleted || isLocal(message)) return
    const nextPinned = !message.pinned
    try {
      const updated = await messengerApi.setMessagePinned(message.id, nextPinned)
      setThread((t) => ({
        ...t,
        messages: t.messages.map((m) =>
          m.id === updated.id
            ? { ...m, pinned: updated.pinned, pinned_at: updated.pinned_at, pinned_by: updated.pinned_by }
            : m,
        ),
        pins: withPinnedMessage(t.pins, updated),
      }))
    } catch (err) {
      setActionError(errorText(err, nextPinned ? 'Could not pin the message.' : 'Could not unpin the message.'))
    }
  }

  const jumpToPinned = (messageId: string) => {
    const el = document.getElementById(`chat-message-${messageId}`)
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }

  const insertComposerEmoji = (emoji: string) => {
    const el = textareaRef.current
    if (!activeId) {
      setDraft(`${draft}${emoji}`)
      return
    }
    if (!el) {
      setDraft(`${draft}${emoji}`)
      return
    }
    const start = el.selectionStart ?? draft.length
    const end = el.selectionEnd ?? draft.length
    const next = `${draft.slice(0, start)}${emoji}${draft.slice(end)}`
    setDraft(next)
    requestAnimationFrame(() => {
      const pos = start + emoji.length
      el.focus()
      el.setSelectionRange(pos, pos)
    })
  }

  const closeMention = () => {
    setMentionTarget(null)
    setMentionQuery('')
    setMentionStart(0)
    setMentionIndex(0)
  }

  const mentionsEnabled = (conversationId: string | null = activeId) => {
    const conversation = conversationsRef.current.find((item) => item.id === conversationId)
    if (!conversation) return false
    const kind = conversationKind(conversation)
    return kind === 'group' || kind === 'channel'
  }

  const mentionMembers = (): ChatMemberRef[] => {
    const conversation = conversationsRef.current.find((item) => item.id === activeId)
    return conversation?.members ?? []
  }

  const syncMentionFrom = (target: 'composer' | 'edit', el: HTMLTextAreaElement | null) => {
    if (!el || !mentionsEnabled()) {
      closeMention()
      return
    }
    const query = mentionQueryAt(el.value, el.selectionStart ?? el.value.length)
    if (!query) {
      if (mentionTarget === target) closeMention()
      return
    }
    setMentionTarget(target)
    setMentionStart(query.start)
    setMentionQuery(query.query)
    setMentionIndex(0)
  }

  const restoreCaret = (el: HTMLTextAreaElement | null, start: number, end = start) => {
    requestAnimationFrame(() => {
      if (!el) return
      el.focus()
      el.setSelectionRange(start, end)
    })
  }

  const applyFormatTo = (target: 'composer' | 'edit', kind: FormatKind) => {
    const el = target === 'edit' ? editTextareaRef.current : textareaRef.current
    const value = target === 'edit' ? editDraft : draft
    const start = el?.selectionStart ?? value.length
    const end = el?.selectionEnd ?? value.length
    const wrap = FORMAT_WRAP[kind]
    const next = wrapSelection(value, start, end, wrap.left, wrap.right)
    if (target === 'edit') setEditDraft(next.value)
    else setDraft(next.value)
    restoreCaret(el, next.start, next.end)
  }

  const insertMentionAt = (target: 'composer' | 'edit', member: ChatMemberRef) => {
    const el = target === 'edit' ? editTextareaRef.current : textareaRef.current
    const value = target === 'edit' ? editDraft : draft
    const cursor = el?.selectionStart ?? value.length
    const token = `${mentionToken(member)} `
    const next = `${value.slice(0, mentionStart)}${token}${value.slice(cursor)}`
    if (target === 'edit') setEditDraft(next)
    else setDraft(next)
    closeMention()
    restoreCaret(el, mentionStart + token.length)
  }

  const startMention = (target: 'composer' | 'edit') => {
    if (!mentionsEnabled()) return
    const el = target === 'edit' ? editTextareaRef.current : textareaRef.current
    const value = target === 'edit' ? editDraft : draft
    const start = el?.selectionStart ?? value.length
    const existing = mentionQueryAt(value, start)
    if (existing) {
      setMentionTarget(target)
      setMentionStart(existing.start)
      setMentionQuery(existing.query)
      setMentionIndex(0)
      el?.focus()
      return
    }
    const end = el?.selectionEnd ?? value.length
    const insert = start === 0 || /[\s([{]/.test(value[start - 1] ?? '') ? '@' : ' @'
    const next = insertAtCursor(value, start, end, insert)
    if (target === 'edit') setEditDraft(next.value)
    else setDraft(next.value)
    setMentionTarget(target)
    setMentionStart(next.cursor - 1)
    setMentionQuery('')
    setMentionIndex(0)
    restoreCaret(el, next.cursor)
  }

  const handleFormatKey = (event: ReactKeyboardEvent<HTMLTextAreaElement>, target: 'composer' | 'edit'): boolean => {
    const key = event.key.toLowerCase()
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return false
    if (key === 'b') {
      event.preventDefault()
      applyFormatTo(target, 'bold')
      return true
    }
    if (key === 'i') {
      event.preventDefault()
      applyFormatTo(target, 'italic')
      return true
    }
    if (key === 'u') {
      event.preventDefault()
      applyFormatTo(target, 'underline')
      return true
    }
    return false
  }

  const handleMentionKey = (event: ReactKeyboardEvent<HTMLTextAreaElement>, target: 'composer' | 'edit'): boolean => {
    if (mentionTarget !== target) return false
    const choices = filterMentionMembers(mentionMembers(), mentionQuery)
    if (event.key === 'Escape') {
      event.preventDefault()
      closeMention()
      return true
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setMentionIndex((index) => (choices.length === 0 ? 0 : (index + 1) % choices.length))
      return true
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      setMentionIndex((index) => (choices.length === 0 ? 0 : (index - 1 + choices.length) % choices.length))
      return true
    }
    if ((event.key === 'Enter' || event.key === 'Tab') && choices.length > 0 && !event.shiftKey) {
      event.preventDefault()
      insertMentionAt(target, choices[Math.min(mentionIndex, choices.length - 1)])
      return true
    }
    return false
  }

  const leaveGroup = async (conversation: ChatConversation) => {
    if (!window.confirm('Leave this group? You will stop receiving its messages.')) return
    setLeaving(true)
    try {
      await messengerApi.leaveConversation(conversation.id)
      setConversations((prev) => prev.filter((c) => c.id !== conversation.id))
      selectConversation(null)
      notifyChatUnreadChanged()
    } catch (err) {
      setActionError(errorText(err, 'Could not leave the group.'))
    } finally {
      setLeaving(false)
    }
  }

  const hideConversation = async (conversation: ChatConversation) => {
    const isChannel = conversationKind(conversation) === 'channel'
    const permanently = isChannel && Boolean(conversation.can_manage)
    const label = isChannel ? 'channel' : 'chat'
    const prompt = permanently
      ? 'Delete this channel for everyone? Its messages will be deleted, and the name can be used again.'
      : `Delete this ${label} from your list? The conversation stays for everyone else, and it will come back if someone sends a new message.`
    if (!window.confirm(prompt)) {
      return
    }
    setHiding(true)
    setRowMenuId(null)
    justHiddenIdRef.current = conversation.id
    listEpochRef.current += 1
    if (activeId === conversation.id) selectConversation(null)
    setConversations((prev) => prev.filter((c) => c.id !== conversation.id))
    try {
      await messengerApi.hideConversation(conversation.id)
      notifyChatUnreadChanged()
      await loadConversations()
    } catch (err) {
      justHiddenIdRef.current = null
      setActionError(errorText(err, isChannel ? 'Could not delete the channel.' : 'Could not delete the chat.'))
      void loadConversations()
    } finally {
      setHiding(false)
    }
  }

  const toggleMute = async (conversation: ChatConversation) => {
    const nextMuted = !conversation.muted
    setMuting(true)
    setRowMenuId(null)
    try {
      const updated = await messengerApi.setConversationMuted(conversation.id, nextMuted)
      setConversationMuted(conversation.id, Boolean(updated.muted))
      setConversations((prev) => prev.map((row) => (row.id === updated.id ? { ...row, ...updated } : row)))
      notifyChatUnreadChanged()
    } catch (err) {
      setActionError(errorText(err, nextMuted ? 'Could not mute the chat.' : 'Could not allow notifications.'))
    } finally {
      setMuting(false)
    }
  }

  const startConversation = async (payload: NewChatCreate | { memberIds: string[]; title: string }) => {
    const request: NewChatCreate =
      'kind' in payload
        ? payload
        : { kind: payload.memberIds.length > 1 ? 'group' : 'direct', memberIds: payload.memberIds, title: payload.title, icon: null, imageFile: null, postingRestricted: false }
    setCreating(true)
    setCreateError(null)
    try {
      let conversation = await messengerApi.createConversation({
        member_ids: request.memberIds,
        ...(request.title ? { title: request.title } : {}),
        ...(request.kind === 'channel' ? { kind: 'channel', posting_restricted: request.postingRestricted } : {}),
        ...(request.icon ? { icon: request.icon } : {}),
      })
      upsertConversation(conversation)
      setShowNewChat(false)
      setSearch('')
      selectConversation(conversation.id)
      if (request.imageFile) {
        try {
          conversation = await uploadConversationImage(conversation.id, request.imageFile)
          upsertConversation(conversation)
        } catch (err) {
          setActionError(errorText(err, 'The chat was created, but the image could not be uploaded.'))
        }
      }
    } catch (err) {
      setCreateError(errorText(err, request.kind === 'channel' ? 'Could not create the channel.' : 'Could not start the conversation.'))
    } finally {
      setCreating(false)
    }
  }

  const openNewChat = (mode: 'chat' | 'channel' = 'chat') => {
    setCreateError(null)
    setNewChatMode(mode)
    setShowNewChat(true)
    void loadUsers()
  }

  const saveChatSettings = async (patch: {
    title: string
    icon: string | null
    imageFile: File | null
    clearImage: boolean
    postingRestricted?: boolean
    memberIds?: string[]
  }) => {
    if (!activeConversation) return
    setSavingSettings(true)
    setSettingsError(null)
    try {
      const isDirect = conversationKind(activeConversation) === 'direct'
      let updated = await messengerApi.updateConversation(activeConversation.id, {
        ...(isDirect ? {} : { title: patch.title }),
        ...(patch.icon ? { icon: patch.icon } : { clear_icon: true }),
        ...(patch.postingRestricted !== undefined ? { posting_restricted: patch.postingRestricted } : {}),
      })
      if (conversationKind(activeConversation) === 'channel' && patch.memberIds) {
        updated = await messengerApi.setChannelMembers(activeConversation.id, patch.memberIds)
      }
      if (patch.imageFile) {
        updated = await uploadConversationImage(activeConversation.id, patch.imageFile)
      } else if (patch.clearImage && activeConversation.image_url) {
        updated = await messengerApi.clearConversationImage(activeConversation.id)
      }
      upsertConversation(updated)
      setShowSettings(false)
    } catch (err) {
      setSettingsError(errorText(err, 'Could not save these settings.'))
    } finally {
      setSavingSettings(false)
    }
  }

  // --- Composer -------------------------------------------------------------

  const setDraft = (value: string) => {
    if (!activeId) return
    setDrafts((prev) => ({ ...prev, [activeId]: value }))
    if (value.trim() && Date.now() - lastTypingSentRef.current > TYPING_SEND_EVERY_MS && myId) {
      lastTypingSentRef.current = Date.now()
      typingChannelRef.current?.sendTyping({ user_id: myId, name: myName })
    }
  }

  const stageFiles = (list: FileList | File[] | null | undefined) => {
    if (!activeId || !list) return
    const incoming = Array.from(list)
    if (incoming.length === 0) return
    const problems: string[] = []
    const accepted: StagedFile[] = []
    const room = MAX_FILES_PER_SEND - stagedFiles.length
    for (const file of incoming) {
      if (file.size > MAX_FILE_BYTES) {
        problems.push(`${file.name} is larger than ${formatFileSize(MAX_FILE_BYTES)}.`)
      } else if (file.size === 0) {
        problems.push(`${file.name} is empty or is a folder.`)
      } else if (accepted.length >= room) {
        problems.push(`You can send up to ${MAX_FILES_PER_SEND} files at a time.`)
        break
      } else {
        accepted.push({
          id: newLocalId(),
          file,
          previewUrl: file.type.startsWith('image/') ? URL.createObjectURL(file) : null,
        })
      }
    }
    if (accepted.length > 0) {
      setStaged((prev) => ({ ...prev, [activeId]: [...(prev[activeId] ?? []), ...accepted] }))
    }
    setActionError(problems.length > 0 ? problems.join(' ') : null)
    textareaRef.current?.focus()
  }

  const unstageFile = (stagedId: string) => {
    if (!activeId) return
    setStaged((prev) => {
      const list = prev[activeId] ?? []
      const target = list.find((s) => s.id === stagedId)
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl)
      return { ...prev, [activeId]: list.filter((s) => s.id !== stagedId) }
    })
  }

  const submitDraft = () => {
    if (!activeId) return
    const current = conversationsRef.current.find((c) => c.id === activeId)
    if (current && current.can_post === false) return
    const text = draft
    const hasText = text.trim().length > 0
    if (!hasText && stagedFiles.length === 0) return
    if (text.trim().length > MAX_MESSAGE_LENGTH) return
    if (hasText) {
      setDrafts((prev) => ({ ...prev, [activeId]: '' }))
      closeMention()
      void sendText(text)
    }
    if (stagedFiles.length > 0) {
      const files = stagedFiles
      setStaged((prev) => {
        const next = { ...prev }
        delete next[activeId]
        return next
      })
      files.forEach((s) => {
        if (s.previewUrl) URL.revokeObjectURL(s.previewUrl)
      })
      sendFiles(
        files.map((s) => s.file),
        activeId,
      )
    }
    lastTypingSentRef.current = 0
    textareaRef.current?.focus()
  }

  const onComposerPaste = (event: ReactClipboardEvent<HTMLTextAreaElement>) => {
    const files = event.clipboardData?.files
    if (files && files.length > 0) {
      event.preventDefault()
      stageFiles(files)
    }
  }

  const dragHasFiles = (event: ReactDragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files')
  const canDropFiles =
    Boolean(activeId) &&
    !thread.loading &&
    !thread.error &&
    conversationsRef.current.find((c) => c.id === activeId)?.can_post !== false

  const onThreadDragEnter = (event: ReactDragEvent<HTMLElement>) => {
    if (!dragHasFiles(event) || !canDropFiles) return
    event.preventDefault()
    dragDepthRef.current += 1
    setDragActive(true)
  }

  const onThreadDragOver = (event: ReactDragEvent<HTMLElement>) => {
    if (!dragHasFiles(event) || !canDropFiles) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
  }

  const onThreadDragLeave = (event: ReactDragEvent<HTMLElement>) => {
    if (!dragHasFiles(event)) return
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) setDragActive(false)
  }

  const onThreadDrop = (event: ReactDragEvent<HTMLElement>) => {
    if (!dragHasFiles(event)) return
    event.preventDefault()
    dragDepthRef.current = 0
    setDragActive(false)
    if (canDropFiles) stageFiles(event.dataTransfer.files)
  }

  /** Keep the newest message in view when an image or video above it finishes loading. */
  const keepPinnedToBottom = useCallback(() => {
    const el = scrollRef.current
    if (el && nearBottomRef.current) el.scrollTop = el.scrollHeight
  }, [])

  const onComposerKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (handleMentionKey(event, 'composer') || handleFormatKey(event, 'composer')) return
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      submitDraft()
    }
  }

  useLayoutEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, COMPOSER_MAX_HEIGHT)}px`
  }, [draft, activeId])

  // --- Effects --------------------------------------------------------------

  useEffect(() => {
    void loadConversations()
    void loadUsers()
  }, [loadConversations, loadUsers])

  // Desktop: open the most recent chat on first visit, like Messenger.
  useEffect(() => {
    if (autoSelectedRef.current || listLoading) return
    autoSelectedRef.current = true
    if (!activeId && conversations.length > 0 && (compact || isDesktopWidth())) {
      selectConversation(conversations[0].id, true)
    }
  }, [compact, listLoading, activeId, conversations, selectConversation])

  useEffect(() => {
    setShowNewPill(false)
    setActionError(null)
    setDragActive(false)
    setComposerEmojiOpen(false)
    setReactionPickerFor(null)
    setMentionTarget(null)
    setMentionQuery('')
    setMentionStart(0)
    setMentionIndex(0)
    setEditingId(null)
    setEditDraft('')
    setSavingEdit(false)
    setShowSettings(false)
    setSettingsError(null)
    dragDepthRef.current = 0
    nearBottomRef.current = true
    if (!activeId) {
      setThread(EMPTY_THREAD)
      return
    }
    void loadThread(activeId)
  }, [activeId, loadThread])

  const activeConversation = useMemo(
    () => (activeId ? conversations.find((c) => c.id === activeId) ?? null : null),
    [activeId, conversations],
  )

  useEffect(() => {
    if (justHiddenIdRef.current && activeId !== justHiddenIdRef.current) {
      justHiddenIdRef.current = null
    }
  }, [activeId])

  // Deep link to a thread that is not in the list yet (just created by someone else).
  useEffect(() => {
    if (!activeId || listLoading || activeConversation || missingId === activeId) return
    if (justHiddenIdRef.current === activeId) return
    let cancelled = false
    messengerApi
      .getConversation(activeId)
      .then((conversation) => {
        if (!cancelled && justHiddenIdRef.current !== conversation.id) upsertConversation(conversation)
      })
      .catch(() => {
        if (!cancelled) setMissingId(activeId)
      })
    return () => {
      cancelled = true
    }
  }, [activeId, listLoading, activeConversation, missingId, upsertConversation])

  const handleRealtime = (event: MessengerRealtimeEvent) => {
    if (event.kind === 'message' && event.row) {
      const message = fromRealtimeRow(event.row)
      if (message.conversation_id === activeIdRef.current) {
        if (event.eventType === 'INSERT') {
          applyIncoming(message.conversation_id, [message], true)
        } else if (event.eventType === 'UPDATE') {
          setThread((t) =>
            t.conversationId === message.conversation_id
              ? {
                  ...t,
                  messages: t.messages.map((m) =>
                    m.id === message.id
                      ? {
                          ...m,
                          body: message.body,
                          deleted: message.deleted,
                          attachment: message.attachment,
                          reactions: message.deleted ? [] : m.reactions,
                          pinned: message.deleted ? false : message.pinned,
                          pinned_at: message.deleted ? null : message.pinned_at,
                          pinned_by: message.deleted ? null : message.pinned_by,
                          edited: message.deleted ? false : message.edited,
                          edited_at: message.deleted ? null : message.edited_at,
                        }
                      : m,
                  ),
                  pins: message.deleted
                    ? t.pins.filter((pin) => pin.id !== message.id)
                    : withPinnedMessage(t.pins, message),
                }
              : t,
          )
        }
      }
      scheduleListRefresh()
      return
    }
    if (event.kind === 'reaction' && event.row) {
      const row = event.row
      // Own toggles are already applied optimistically from the API response.
      if (row.user_id === myId) return
      setThread((t) => ({
        ...t,
        messages: t.messages.map((m) =>
          m.id === row.message_id
            ? { ...m, reactions: applyReactionRow(m.reactions, row, myId) }
            : m,
        ),
      }))
      return
    }
    if (event.kind === 'conversation' && event.row) {
      scheduleListRefresh()
      return
    }
    if (event.kind === 'member' && event.row) {
      const row = event.row
      if (event.eventType === 'UPDATE') {
        // Our own read position is already applied locally by markRead.
        if (row.user_id === myId) return
        setConversations((prev) =>
          prev.map((c) =>
            c.id === row.conversation_id
              ? {
                  ...c,
                  members: c.members.map((m) =>
                    m.id === row.user_id ? { ...m, last_read_at: row.last_read_at } : m,
                  ),
                }
              : c,
          ),
        )
      } else {
        scheduleListRefresh()
      }
    }
  }
  const realtimeHandlerRef = useRef(handleRealtime)
  realtimeHandlerRef.current = handleRealtime

  useEffect(() => {
    if (!myId) return
    return subscribeMessengerRealtime((event) => realtimeHandlerRef.current(event), setRealtimeOn)
  }, [myId])

  useEffect(() => {
    if (setupError) return
    const timer = window.setInterval(
      () => {
        if (document.visibilityState === 'visible') void loadConversations()
      },
      realtimeOn ? LIST_POLL_SLOW_MS : LIST_POLL_FAST_MS,
    )
    return () => window.clearInterval(timer)
  }, [realtimeOn, setupError, loadConversations])

  useEffect(() => {
    if (!activeId || setupError) return
    const timer = window.setInterval(
      () => {
        if (document.visibilityState === 'visible') void pollThread()
      },
      realtimeOn ? THREAD_POLL_SLOW_MS : THREAD_POLL_FAST_MS,
    )
    return () => window.clearInterval(timer)
  }, [activeId, realtimeOn, setupError, pollThread])

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return
      void loadConversations()
      void pollThread()
      if (activeIdRef.current) scheduleMarkRead(activeIdRef.current)
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
    }
  }, [loadConversations, pollThread, scheduleMarkRead])

  // Typing indicator channel for the open conversation.
  useEffect(() => {
    setTyping({})
    if (!activeId || !myId || setupError) return
    const channel = joinTypingChannel(activeId, (payload) => {
      if (payload.user_id === myId) return
      setTyping((prev) => ({ ...prev, [payload.user_id]: { name: payload.name, until: Date.now() + TYPING_TTL_MS } }))
    })
    typingChannelRef.current = channel
    return () => {
      channel.leave()
      if (typingChannelRef.current === channel) typingChannelRef.current = null
    }
  }, [activeId, myId, setupError])

  const typingCount = Object.keys(typing).length
  useEffect(() => {
    if (typingCount === 0) return
    const timer = window.setInterval(() => {
      const now = Date.now()
      setTyping((prev) => {
        const next = Object.fromEntries(Object.entries(prev).filter(([, v]) => v.until > now))
        return Object.keys(next).length === Object.keys(prev).length ? prev : next
      })
    }, 1000)
    return () => window.clearInterval(timer)
  }, [typingCount])

  // Uploads already started keep running if the user opens another page; they still get sent.
  useEffect(() => {
    return () => {
      if (listRefreshTimerRef.current !== null) window.clearTimeout(listRefreshTimerRef.current)
      if (markReadTimerRef.current !== null) window.clearTimeout(markReadTimerRef.current)
      Object.values(stagedRef.current)
        .flat()
        .forEach((s) => {
          if (s.previewUrl) URL.revokeObjectURL(s.previewUrl)
        })
    }
  }, [])

  // Warn before closing the tab while files are still uploading.
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      const busy = Array.from(uploadJobsRef.current.values()).some((job) => !job.failed && !job.cancelled)
      if (!busy) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [])

  // Keep the view pinned: restore position after loading history, else follow new messages.
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    if (restoreScrollRef.current) {
      const { height, top } = restoreScrollRef.current
      restoreScrollRef.current = null
      el.scrollTop = el.scrollHeight - height + top
      return
    }
    const mode = scrollModeRef.current
    if (!mode) return
    scrollModeRef.current = null
    if (mode === 'instant') el.scrollTop = el.scrollHeight
    else el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
    nearBottomRef.current = true
    setShowNewPill(false)
  }, [thread.messages])

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (el && typingCount > 0 && nearBottomRef.current) el.scrollTop = el.scrollHeight
  }, [typingCount])

  useEffect(() => {
    if (paused) return
    if (activeId && !thread.loading && thread.conversationId === activeId && (compact || isDesktopWidth())) {
      textareaRef.current?.focus()
    }
  }, [activeId, compact, paused, thread.loading, thread.conversationId])

  const onThreadScroll = (event: UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget
    nearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120
    if (nearBottomRef.current && showNewPill) setShowNewPill(false)
    if (el.scrollTop < 80) void loadOlder()
  }

  const jumpToLatest = () => {
    const el = scrollRef.current
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
    setShowNewPill(false)
  }

  // --- Derived view data ----------------------------------------------------

  const searchTerm = search.trim().toLowerCase()

  const filteredConversations = useMemo(() => {
    if (!searchTerm) return conversations
    return conversations.filter((c) => {
      if (conversationTitle(c, myId).toLowerCase().includes(searchTerm)) return true
      return c.members.some(
        (m) => m.name.toLowerCase().includes(searchTerm) || (m.email || '').toLowerCase().includes(searchTerm),
      )
    })
  }, [conversations, searchTerm, myId])

  const filteredChannels = useMemo(
    () => filteredConversations.filter((c) => conversationKind(c) === 'channel'),
    [filteredConversations],
  )
  const filteredChats = useMemo(
    () => filteredConversations.filter((c) => conversationKind(c) !== 'channel'),
    [filteredConversations],
  )

  const peopleMatches = useMemo(() => {
    if (!searchTerm) return []
    const directPartners = new Set(
      conversations
        .filter((c) => !c.is_group)
        .flatMap((c) => {
          if (isSelfDirect(c, myId)) return [myId]
          return otherMembers(c, myId).map((m) => m.id)
        }),
    )
    return users
      .filter((u) => !directPartners.has(u.id))
      .filter((u) => u.name.toLowerCase().includes(searchTerm) || (u.email || '').toLowerCase().includes(searchTerm))
      .slice(0, 8)
  }, [users, conversations, searchTerm, myId])

  const memberById = useMemo(
    () => new Map((activeConversation?.members ?? []).map((m) => [m.id, m])),
    [activeConversation],
  )

  const seenInfo = useMemo(() => {
    if (!activeConversation) return null
    const confirmed = thread.messages.filter((m) => !isLocal(m))
    const last = confirmed[confirmed.length - 1]
    if (!last || last.sender_id !== myId) return null
    const readers = otherMembers(activeConversation, myId).filter(
      (m) => toTime(m.last_read_at) >= toTime(last.created_at),
    )
    return { messageId: last.id, readers }
  }, [activeConversation, thread.messages, myId])

  const typingNames = Object.values(typing).map((t) => t.name.split(/\s+/)[0])
  const typingLabel =
    typingNames.length === 0
      ? ''
      : typingNames.length === 1
        ? `${typingNames[0]} is typing`
        : typingNames.length === 2
          ? `${typingNames[0]} and ${typingNames[1]} are typing`
          : 'Several people are typing'

  // --- Render ---------------------------------------------------------------

  if (setupError) {
    return (
      <div className="card mx-auto max-w-2xl p-8 text-center">
        <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-gray-100 text-gray-500 dark:bg-surface-muted dark:text-slate-400">
          {ICONS.chat}
        </div>
        <h1 className="text-2xl font-bold text-gray-900 dark:text-slate-100">Team Chat is almost ready</h1>
        <p className="mt-3 text-sm text-gray-600 dark:text-slate-400">{setupError}</p>
      </div>
    )
  }

  const renderConversationRow = (conversation: ChatConversation) => {
    const title = conversationTitle(conversation, myId)
    const unread = conversation.unread_count > 0
    const isActive = conversation.id === activeId
    const menuOpen = rowMenuId === conversation.id
    return (
      <li key={conversation.id} className="relative">
        <div
          className={`flex w-full items-center gap-1 rounded-xl pr-1 transition-colors ${
            isActive ? 'bg-gray-100 dark:bg-surface-hover' : 'hover:bg-gray-50 dark:hover:bg-surface-hover/60'
          }`}
        >
        <button
          type="button"
          onClick={() => {
            setRowMenuId(null)
            selectConversation(conversation.id)
          }}
          className="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-3 py-2.5 text-left"
          aria-current={isActive ? 'true' : undefined}
        >
          <ConversationAvatar conversation={conversation} myId={myId} />
          <span className="min-w-0 flex-1">
            <span className="flex items-baseline justify-between gap-2">
              <span
                className={`flex min-w-0 items-center gap-1 truncate text-sm ${
                  unread ? 'font-bold text-gray-900 dark:text-slate-50' : 'font-medium text-gray-900 dark:text-slate-100'
                }`}
              >
                <span className="truncate">{title}</span>
                {conversation.muted && (
                  <span className="shrink-0 text-gray-400 dark:text-slate-500" title="Muted">
                    {ICONS.mute}
                  </span>
                )}
              </span>
              <span className="flex shrink-0 items-center gap-1.5">
                <span
                  className={`text-[11px] ${
                    unread ? 'font-semibold text-[#F97316]' : 'text-gray-400 dark:text-slate-500'
                  }`}
                >
                  {formatListTime(conversation.last_message_at || conversation.created_at)}
                </span>
                {unread && (
                  <span className="inline-flex h-5 min-w-[1.25rem] items-center justify-center rounded-full bg-[#F97316] px-1.5 text-[11px] font-bold text-white">
                    {conversation.unread_count > 99 ? '99+' : conversation.unread_count}
                  </span>
                )}
              </span>
            </span>
          </span>
        </button>
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation()
            setRowMenuId((current) => (current === conversation.id ? null : conversation.id))
          }}
          className="mr-1 rounded-full p-1.5 text-gray-400 hover:bg-white hover:text-gray-700 dark:hover:bg-surface dark:hover:text-slate-100"
          aria-label={`Chat options for ${title}`}
          title="Chat options"
        >
          {ICONS.more}
        </button>
        </div>
        {menuOpen && (
          <div className="absolute right-2 top-10 z-20 w-48 overflow-hidden rounded-xl border border-gray-200 bg-white py-1 shadow-lg dark:border-border dark:bg-surface">
            <button
              type="button"
              onClick={() => void toggleMute(conversation)}
              disabled={muting}
              className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50 dark:text-slate-200 dark:hover:bg-surface-hover"
            >
              {conversation.muted ? ICONS.unmute : ICONS.mute}
              {conversation.muted ? 'Allow notifications' : 'Mute notifications'}
            </button>
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation()
                void hideConversation(conversation)
              }}
              disabled={hiding}
              className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-red-700 hover:bg-red-50 disabled:opacity-50 dark:text-red-400 dark:hover:bg-red-500/10"
            >
              {ICONS.unsend}
              {conversationKind(conversation) === 'channel' ? 'Delete channel' : 'Delete chat'}
            </button>
          </div>
        )}
      </li>
    )
  }

  const listPane = (
    <aside
      className={`flex min-h-0 w-full shrink-0 flex-col border-gray-200 dark:border-border ${
        compact ? '' : 'md:w-80 md:border-r'
      } ${activeId ? (compact ? 'hidden' : 'hidden md:flex') : 'flex'}`}
    >
      <div className={`flex items-center justify-between px-4 pb-2 ${compact ? 'pt-3' : 'pt-4'}`}>
        <h1 className={`font-bold text-gray-900 dark:text-slate-100 ${compact ? 'text-base' : 'text-xl'}`}>Chats</h1>
        <div className="flex items-center gap-1">
          <TeamChatSoundToggle className="bg-gray-100 dark:bg-surface-muted" />
          {!compact && !fillWindow && float && (
            <button
              type="button"
              onClick={startFloating}
              className="rounded-full bg-gray-100 px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-200 dark:bg-surface-muted dark:text-slate-200 dark:hover:bg-surface-hover"
              title="Keep Team Chat open while using other tools"
            >
              Float
            </button>
          )}
          <button
            type="button"
            onClick={() => openNewChat('channel')}
            className="rounded-full bg-gray-100 px-2.5 py-2 text-sm font-bold text-gray-700 hover:bg-gray-200 dark:bg-surface-muted dark:text-slate-200 dark:hover:bg-surface-hover"
            aria-label="New channel"
            title="New channel"
          >
            #
          </button>
          <button
            type="button"
            onClick={() => openNewChat('chat')}
            className="rounded-full bg-gray-100 p-2 text-gray-700 hover:bg-gray-200 dark:bg-surface-muted dark:text-slate-200 dark:hover:bg-surface-hover"
            aria-label="New message"
            title="New message"
          >
            {ICONS.compose}
          </button>
        </div>
      </div>
      <div className="px-4 pb-3">
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search chats and people"
          className="w-full rounded-full border border-transparent bg-gray-100 px-4 py-2 text-sm text-gray-900 placeholder:text-gray-500 focus:border-gray-300 focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#81B81D]/40 dark:bg-surface-muted dark:text-slate-100 dark:placeholder:text-slate-500"
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {listLoading ? (
          <ul className="space-y-1 px-1" aria-hidden="true">
            {[0, 1, 2, 3, 4].map((i) => (
              <li key={i} className="flex animate-pulse items-center gap-3 rounded-xl px-2 py-2.5">
                <span className="h-10 w-10 rounded-full bg-gray-200 dark:bg-slate-700" />
                <span className="flex-1">
                  <span className="block h-3 w-1/2 rounded bg-gray-200 dark:bg-slate-700" />
                </span>
              </li>
            ))}
          </ul>
        ) : listError && conversations.length === 0 ? (
          <div className="px-4 py-6 text-center text-sm text-amber-700">
            <p>{listError}</p>
            <button
              type="button"
              onClick={() => void loadConversations()}
              className="mt-3 rounded-lg border border-gray-300 px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50 dark:border-border dark:text-slate-200 dark:hover:bg-surface-hover"
            >
              Try again
            </button>
          </div>
        ) : (
          <>
            {filteredConversations.length > 0 ? (
              <div className="space-y-3">
                {filteredChannels.length > 0 && (
                  <div>
                    <button
                      type="button"
                      onClick={() => {
                        setChannelsOpen((open) => {
                          const next = !open
                          writeSectionOpen(CHANNELS_SECTION_KEY, next)
                          return next
                        })
                      }}
                      className="mb-1 flex w-full items-center gap-1 rounded-lg px-3 py-1 text-left text-[11px] font-semibold uppercase tracking-wide text-gray-400 hover:bg-gray-50 hover:text-gray-600 dark:text-slate-500 dark:hover:bg-surface-hover dark:hover:text-slate-300"
                      aria-expanded={channelsOpen || Boolean(searchTerm)}
                    >
                      <span className={`transition-transform ${channelsOpen || searchTerm ? '' : '-rotate-90'}`}>{ICONS.chevron}</span>
                      <span className="flex-1">Channels</span>
                      {!channelsOpen && !searchTerm && filteredChannels.some((c) => c.unread_count > 0) && (
                        <span className="h-2 w-2 rounded-full bg-[#F97316]" aria-label="Unread channel messages" />
                      )}
                    </button>
                    {(channelsOpen || Boolean(searchTerm)) && (
                      <ul className="space-y-0.5">{filteredChannels.map(renderConversationRow)}</ul>
                    )}
                  </div>
                )}
                {filteredChats.length > 0 && (
                  <div>
                    <button
                      type="button"
                      onClick={() => {
                        setChatsOpen((open) => {
                          const next = !open
                          writeSectionOpen(CHATS_SECTION_KEY, next)
                          return next
                        })
                      }}
                      className="mb-1 flex w-full items-center gap-1 rounded-lg px-3 py-1 text-left text-[11px] font-semibold uppercase tracking-wide text-gray-400 hover:bg-gray-50 hover:text-gray-600 dark:text-slate-500 dark:hover:bg-surface-hover dark:hover:text-slate-300"
                      aria-expanded={chatsOpen || Boolean(searchTerm)}
                    >
                      <span className={`transition-transform ${chatsOpen || searchTerm ? '' : '-rotate-90'}`}>{ICONS.chevron}</span>
                      <span className="flex-1">Chats</span>
                      {!chatsOpen && !searchTerm && filteredChats.some((c) => c.unread_count > 0) && (
                        <span className="h-2 w-2 rounded-full bg-[#F97316]" aria-label="Unread chat messages" />
                      )}
                    </button>
                    {(chatsOpen || Boolean(searchTerm)) && (
                      <ul className="space-y-0.5">{filteredChats.map(renderConversationRow)}</ul>
                    )}
                  </div>
                )}
              </div>
            ) : conversations.length === 0 && !searchTerm ? (
              <div className="px-4 py-10 text-center">
                <p className="text-sm font-medium text-gray-900 dark:text-slate-100">No chats yet</p>
                <p className="mt-1 text-xs text-gray-500 dark:text-slate-400">Message a teammate or create a #channel.</p>
                <div className="mt-4 flex items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => openNewChat('chat')}
                    className="rounded-lg bg-[#F97316] px-4 py-2 text-sm font-semibold text-white hover:bg-[#EA580C]"
                  >
                    Start a chat
                  </button>
                  <button
                    type="button"
                    onClick={() => openNewChat('channel')}
                    className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 dark:border-border dark:text-slate-200 dark:hover:bg-surface-hover"
                  >
                    New #channel
                  </button>
                </div>
              </div>
            ) : searchTerm && peopleMatches.length === 0 ? (
              <p className="px-4 py-6 text-center text-sm text-gray-500 dark:text-slate-400">No chats or people match.</p>
            ) : null}

            {peopleMatches.length > 0 && (
              <div className="mt-3">
                <p className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wide text-gray-400 dark:text-slate-500">
                  People
                </p>
                <ul className="space-y-0.5">
                  {peopleMatches.map((u) => (
                    <li key={u.id}>
                      <button
                        type="button"
                        disabled={creating}
                        onClick={() => void startConversation({ memberIds: [u.id], title: '' })}
                        className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left hover:bg-gray-50 disabled:opacity-60 dark:hover:bg-surface-hover/60"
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
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {createError && !showNewChat && (
              <p className="mx-3 mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">{createError}</p>
            )}
          </>
        )}
      </div>
    </aside>
  )

  const emptyThread = (
    <section className="hidden min-w-0 flex-1 flex-col items-center justify-center p-8 text-center md:flex">
      <div className="mb-4 flex h-20 w-20 items-center justify-center rounded-full bg-gray-100 text-gray-400 dark:bg-surface-muted dark:text-slate-500">
        {ICONS.chat}
      </div>
      <h2 className="text-lg font-semibold text-gray-900 dark:text-slate-100">Your messages</h2>
      <p className="mt-1 max-w-xs text-sm text-gray-500 dark:text-slate-400">
        Pick a chat on the left, or start a new conversation with a teammate.
      </p>
      <div className="mt-5 flex items-center gap-2">
        <button
          type="button"
          onClick={() => openNewChat('chat')}
          className="rounded-lg bg-[#F97316] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#EA580C]"
        >
          New message
        </button>
        <button
          type="button"
          onClick={() => openNewChat('channel')}
          className="rounded-lg border border-gray-300 px-5 py-2.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 dark:border-border dark:text-slate-200 dark:hover:bg-surface-hover"
        >
          New #channel
        </button>
      </div>
    </section>
  )

  const renderThread = () => {
    if (!activeId) return emptyThread

    if (!activeConversation) {
      const unavailable = missingId === activeId || Boolean(thread.error)
      return (
        <section className="flex min-w-0 flex-1 flex-col items-center justify-center p-8 text-center">
          {unavailable ? (
            <>
              <p className="text-sm text-gray-600 dark:text-slate-400">
                {thread.error || 'This conversation is no longer available.'}
              </p>
              <button
                type="button"
                onClick={() => selectConversation(null)}
                className="mt-4 rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 dark:border-border dark:text-slate-200 dark:hover:bg-surface-hover"
              >
                Back to chats
              </button>
            </>
          ) : (
            <p className="text-sm text-gray-500 dark:text-slate-400">Loading conversation…</p>
          )}
        </section>
      )
    }

    const title = conversationTitle(activeConversation, myId)
    const others = otherMembers(activeConversation, myId)
    const onlineOthers = others.filter((m) => m.online).length
    const kind = conversationKind(activeConversation)
    const subtitle =
      kind === 'channel'
        ? `${activeConversation.posting_restricted ? 'Announcements only' : 'Channel'} · ${activeConversation.members.length} members${
            onlineOthers > 0 ? ` · ${onlineOthers} active now` : ''
          }`
        : activeConversation.is_group
          ? `${activeConversation.members.length} members${onlineOthers > 0 ? ` · ${onlineOthers} active now` : ''}`
          : isSelfDirect(activeConversation, myId)
            ? 'Notes to self'
            : others[0]?.online
              ? 'Active now'
              : others[0]?.email || 'Offline'
    const overLimit = draft.trim().length > MAX_MESSAGE_LENGTH
    const canPost = activeConversation.can_post !== false
    const canSend = canPost && (draft.trim().length > 0 || stagedFiles.length > 0) && !overLimit
    const composerDisabled = thread.loading || Boolean(thread.error) || !canPost

    return (
      <section
        className="relative flex min-h-0 min-w-0 flex-1 flex-col"
        onDragEnter={onThreadDragEnter}
        onDragOver={onThreadDragOver}
        onDragLeave={onThreadDragLeave}
        onDrop={onThreadDrop}
      >
        {dragActive && (
          <div className="pointer-events-none absolute inset-2 z-20 flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-[#F97316] bg-white/90 text-center backdrop-blur-sm dark:bg-slate-900/95">
            <span className="text-[#F97316]">{ICONS.upload}</span>
            <p className="mt-2 text-sm font-semibold text-gray-900 dark:text-slate-100">Drop files to send to {title}</p>
            <p className="mt-0.5 text-xs text-gray-500 dark:text-slate-400">
              Up to {MAX_FILES_PER_SEND} files, {formatFileSize(MAX_FILE_BYTES)} each
            </p>
          </div>
        )}
        <header className="flex items-center gap-3 border-b border-gray-200 px-3 py-3 dark:border-border sm:px-4">
          <button
            type="button"
            onClick={() => selectConversation(null)}
            className={`rounded-full p-1.5 text-gray-600 hover:bg-gray-100 dark:text-slate-300 dark:hover:bg-surface-hover ${
              compact ? '' : 'md:hidden'
            }`}
            aria-label="Back to chats"
          >
            {ICONS.back}
          </button>
          <ConversationAvatar conversation={activeConversation} myId={myId} />
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-base font-semibold text-gray-900 dark:text-slate-100">{title}</h2>
            <p
              className={`truncate text-xs ${
                !activeConversation.is_group && others[0]?.online ? 'text-emerald-600 dark:text-emerald-400' : 'text-gray-500 dark:text-slate-400'
              }`}
              title={activeConversation.is_group ? activeConversation.members.map((m) => m.name).join(', ') : undefined}
            >
              {subtitle}
            </p>
          </div>
          {(activeConversation.can_customize || (activeConversation.can_manage && kind !== 'direct')) && (
            <button
              type="button"
              onClick={() => {
                setSettingsError(null)
                setShowSettings(true)
                void loadUsers()
              }}
              className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-gray-600 hover:bg-gray-100 hover:text-gray-900 dark:text-slate-300 dark:hover:bg-surface-hover dark:hover:text-slate-100"
              title={kind === 'channel' ? 'Channel settings' : kind === 'direct' ? 'Chat settings' : 'Group settings'}
            >
              {ICONS.settings}
              <span className="hidden sm:inline">Settings</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void toggleMute(activeConversation)}
            disabled={muting}
            className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-gray-600 hover:bg-gray-100 hover:text-gray-900 disabled:opacity-50 dark:text-slate-300 dark:hover:bg-surface-hover dark:hover:text-slate-100"
            title={activeConversation.muted ? 'Allow notifications' : 'Mute notifications'}
          >
            {activeConversation.muted ? ICONS.unmute : ICONS.mute}
            <span className="hidden sm:inline">
              {muting ? 'Saving…' : activeConversation.muted ? 'Unmute' : 'Mute'}
            </span>
          </button>
          <button
            type="button"
            onClick={() => void hideConversation(activeConversation)}
            disabled={hiding}
            className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-gray-600 hover:bg-red-50 hover:text-red-700 disabled:opacity-50 dark:text-slate-300 dark:hover:bg-red-500/10 dark:hover:text-red-400"
            title={kind === 'channel' ? 'Delete channel' : 'Delete chat'}
          >
            {ICONS.unsend}
            <span className="hidden sm:inline">{hiding ? 'Deleting…' : 'Delete'}</span>
          </button>
          {kind === 'group' && (
            <button
              type="button"
              onClick={() => void leaveGroup(activeConversation)}
              disabled={leaving}
              className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-gray-600 hover:bg-red-50 hover:text-red-700 disabled:opacity-50 dark:text-slate-300 dark:hover:bg-red-500/10 dark:hover:text-red-400"
              title="Leave group"
            >
              {ICONS.leave}
              <span className="hidden sm:inline">{leaving ? 'Leaving…' : 'Leave'}</span>
            </button>
          )}
        </header>

        {thread.pins.length > 0 && (
          <div className="border-b border-gray-200 bg-[#81B81D]/10 px-3 py-2 dark:border-border dark:bg-[#81B81D]/15 sm:px-4">
            <div className="flex items-start gap-2">
              <span className="mt-0.5 text-[#5f8a12] dark:text-[#b6e05a]">{ICONS.pin}</span>
              <div className="min-w-0 flex-1">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-[#5f8a12] dark:text-[#b6e05a]">
                  {thread.pins.length === 1 ? 'Pinned message' : `${thread.pins.length} pinned messages`}
                </p>
                <button
                  type="button"
                  onClick={() => jumpToPinned(thread.pins[0].id)}
                  className="mt-0.5 block w-full truncate text-left text-sm text-gray-800 hover:underline dark:text-slate-100"
                  title={pinPreview(thread.pins[0])}
                >
                  {pinPreview(thread.pins[0])}
                </button>
                {thread.pins.length > 1 && (
                  <div className="mt-1 flex flex-col gap-0.5">
                    {thread.pins.slice(1).map((pin) => (
                      <button
                        key={pin.id}
                        type="button"
                        onClick={() => jumpToPinned(pin.id)}
                        className="truncate text-left text-xs text-gray-600 hover:underline dark:text-slate-300"
                        title={pinPreview(pin)}
                      >
                        {pinPreview(pin)}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => void togglePin({ ...thread.pins[0], pending: false })}
                className="shrink-0 rounded-lg px-2 py-1 text-xs font-medium text-gray-600 hover:bg-white/70 dark:text-slate-300 dark:hover:bg-surface-hover"
              >
                Unpin
              </button>
            </div>
          </div>
        )}

        <div className="relative min-h-0 flex-1">
          <div
            ref={scrollRef}
            onScroll={onThreadScroll}
            className="h-full overflow-y-auto px-3 py-4 sm:px-5"
            role="log"
            aria-live="polite"
            aria-label={`Messages with ${title}`}
          >
            {thread.loading ? (
              <p className="py-10 text-center text-sm text-gray-500 dark:text-slate-400">Loading messages…</p>
            ) : thread.error ? (
              <div className="py-10 text-center">
                <p className="text-sm text-amber-700">{thread.error}</p>
                <button
                  type="button"
                  onClick={() => activeId && void loadThread(activeId)}
                  className="mt-3 rounded-lg border border-gray-300 px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50 dark:border-border dark:text-slate-200 dark:hover:bg-surface-hover"
                >
                  Try again
                </button>
              </div>
            ) : (
              <>
                {thread.hasMore ? (
                  <div className="pb-3 text-center">
                    <button
                      type="button"
                      onClick={() => void loadOlder()}
                      disabled={thread.loadingOlder}
                      className="rounded-full bg-gray-100 px-3 py-1 text-xs font-medium text-gray-600 hover:bg-gray-200 disabled:opacity-60 dark:bg-surface-muted dark:text-slate-300"
                    >
                      {thread.loadingOlder ? 'Loading…' : 'Load earlier messages'}
                    </button>
                  </div>
                ) : (
                  <div className="flex flex-col items-center pb-6 pt-2 text-center">
                    <ConversationAvatar conversation={activeConversation} myId={myId} size="lg" />
                    <p className="mt-2 text-sm font-semibold text-gray-900 dark:text-slate-100">{title}</p>
                    <p className="text-xs text-gray-500 dark:text-slate-400">
                      {thread.messages.length === 0
                        ? kind === 'channel'
                          ? 'This channel is ready for updates.'
                          : 'Say hello 👋 — messages appear here instantly.'
                        : `Conversation started ${formatDaySeparator(activeConversation.created_at).toLowerCase()}`}
                    </p>
                  </div>
                )}

                {thread.messages.map((message, index) => {
                  const prev = thread.messages[index - 1]
                  const next = thread.messages[index + 1]
                  const mine = message.sender_id === myId
                  const newDay = !prev || dayKey(prev.created_at) !== dayKey(message.created_at)
                  const joinsPrev =
                    Boolean(prev) &&
                    !newDay &&
                    prev.sender_id === message.sender_id &&
                    toTime(message.created_at) - toTime(prev.created_at) < GROUP_WINDOW_MS
                  const joinsNext =
                    Boolean(next) &&
                    dayKey(next.created_at) === dayKey(message.created_at) &&
                    next.sender_id === message.sender_id &&
                    toTime(next.created_at) - toTime(message.created_at) < GROUP_WINDOW_MS
                  const sender = message.sender_id ? memberById.get(message.sender_id) : undefined
                  const senderName = sender?.name || 'Former user'
                  const corner = mine
                    ? `${joinsPrev ? 'rounded-tr-md' : ''} ${joinsNext ? 'rounded-br-md' : ''}`
                    : `${joinsPrev ? 'rounded-tl-md' : ''} ${joinsNext ? 'rounded-bl-md' : ''}`
                  const showSeen = seenInfo?.messageId === message.id

                  return (
                    <div key={message.id} id={`chat-message-${message.id}`}>
                      {newDay && (
                        <div className="my-4 flex items-center gap-3" role="separator">
                          <span className="h-px flex-1 bg-gray-200 dark:bg-slate-700" />
                          <span className="text-[11px] font-semibold uppercase tracking-wide text-gray-400 dark:text-slate-500">
                            {formatDaySeparator(message.created_at)}
                          </span>
                          <span className="h-px flex-1 bg-gray-200 dark:bg-slate-700" />
                        </div>
                      )}
                      {!mine && activeConversation.is_group && !joinsPrev && (
                        <p className="mb-0.5 ml-10 mt-2 text-[11px] font-medium text-gray-500 dark:text-slate-400">{senderName}</p>
                      )}
                      <div className={`group flex items-end gap-2 ${mine ? 'justify-end' : 'justify-start'} ${joinsPrev ? 'mt-0.5' : 'mt-2'}`}>
                        {!mine && (
                          <span className="w-8 shrink-0">
                            {!joinsNext && <ChatAvatar id={message.sender_id || 'unknown'} name={senderName} size="sm" />}
                          </span>
                        )}
                        {!message.deleted && !isLocal(message) && (
                          <button
                            type="button"
                            onClick={() => void togglePin(message)}
                            className={`mb-1 rounded-full p-1.5 opacity-0 transition-opacity hover:bg-gray-100 focus:opacity-100 group-hover:opacity-100 dark:hover:bg-surface-hover ${
                              message.pinned
                                ? 'text-[#5f8a12] opacity-100 dark:text-[#b6e05a]'
                                : 'text-gray-400 hover:text-gray-700 dark:hover:text-slate-200'
                            } ${mine ? 'order-first' : ''}`}
                            aria-label={message.pinned ? 'Unpin message' : 'Pin message'}
                            title={message.pinned ? 'Unpin' : 'Pin'}
                          >
                            {ICONS.pin}
                          </button>
                        )}
                        {mine && !message.deleted && !isLocal(message) && editingId !== message.id && (
                          <button
                            type="button"
                            onClick={() => startEdit(message)}
                            className="mb-1 rounded-full p-1.5 text-gray-400 opacity-0 transition-opacity hover:bg-gray-100 hover:text-gray-700 focus:opacity-100 group-hover:opacity-100 dark:hover:bg-surface-hover dark:hover:text-slate-200"
                            aria-label="Edit message"
                            title="Edit"
                          >
                            {ICONS.edit}
                          </button>
                        )}
                        {mine && !message.deleted && !isLocal(message) && (
                          <button
                            type="button"
                            onClick={() => void unsend(message)}
                            className="mb-1 rounded-full p-1.5 text-gray-400 opacity-0 transition-opacity hover:bg-gray-100 hover:text-red-600 focus:opacity-100 group-hover:opacity-100 dark:hover:bg-surface-hover"
                            aria-label="Unsend message"
                            title="Unsend"
                          >
                            {ICONS.unsend}
                          </button>
                        )}
                        <div className={`relative flex max-w-[78%] flex-col gap-1 ${mine ? 'items-end' : 'items-start'} sm:max-w-[65%]`}>
                          {message.deleted ? (
                            <div
                              className={`rounded-2xl border border-dashed border-gray-300 px-3.5 py-2 text-sm italic text-gray-400 dark:border-slate-600 dark:text-slate-500 ${corner}`}
                              title={formatFullTimestamp(message.created_at)}
                            >
                              {mine ? 'You unsent a message' : `${senderName.split(/\s+/)[0]} unsent a message`}
                            </div>
                          ) : (
                            <>
                              {!isLocal(message) && (
                                <MessageReactionBar
                                  mine={mine}
                                  pickerOpen={reactionPickerFor === message.id}
                                  onTogglePicker={() =>
                                    setReactionPickerFor((id) => (id === message.id ? null : message.id))
                                  }
                                  onReact={(emoji) => void toggleReaction(message, emoji)}
                                  onClosePicker={() => setReactionPickerFor(null)}
                                />
                              )}
                              {message.attachment &&
                                (isLocal(message) ? (
                                  <div className={message.failed ? 'rounded-2xl opacity-70 ring-2 ring-red-400' : ''}>
                                    <FileCard
                                      attachment={message.attachment}
                                      mine
                                      footer={<UploadStatus message={message} />}
                                      action={
                                        message.upload && message.upload.stage !== 'sending' ? (
                                          <button
                                            type="button"
                                            onClick={() => cancelUpload(message.id)}
                                            className="shrink-0 rounded-full p-1.5 text-white/80 hover:bg-white/15 hover:text-white"
                                            aria-label={`Cancel upload of ${message.attachment.name}`}
                                            title="Cancel upload"
                                          >
                                            {ICONS.close}
                                          </button>
                                        ) : undefined
                                      }
                                    />
                                  </div>
                                ) : (
                                  <div title={formatFullTimestamp(message.created_at)} className="max-w-full">
                                    <AttachmentView
                                      messageId={message.id}
                                      attachment={message.attachment}
                                      mine={mine}
                                      onError={setActionError}
                                      onMediaLoad={keepPinnedToBottom}
                                    />
                                  </div>
                                ))}
                              {editingId === message.id ? (
                                <div className={`relative w-full min-w-[14rem] rounded-2xl px-3 py-2 ${mine ? 'bg-[#404040] text-white' : 'bg-gray-100 dark:bg-slate-700'}`}>
                                  <ChatFormatToolbar
                                    disabled={savingEdit}
                                    mentionsEnabled={kind === 'group' || kind === 'channel'}
                                    onFormat={(format) => applyFormatTo('edit', format)}
                                    onMention={() => startMention('edit')}
                                  />
                                  {mentionTarget === 'edit' && (
                                    <ChatMentionPicker
                                      members={filterMentionMembers(activeConversation.members, mentionQuery)}
                                      activeIndex={mentionIndex}
                                      onHover={setMentionIndex}
                                      onPick={(member) => insertMentionAt('edit', member)}
                                    />
                                  )}
                                  <textarea
                                    ref={editTextareaRef}
                                    value={editDraft}
                                    onChange={(e) => {
                                      setEditDraft(e.target.value)
                                      syncMentionFrom('edit', e.target)
                                    }}
                                    onClick={(e) => syncMentionFrom('edit', e.currentTarget)}
                                    onKeyUp={(e) => {
                                      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') {
                                        syncMentionFrom('edit', e.currentTarget)
                                      }
                                    }}
                                    onKeyDown={(event) => {
                                      if (handleMentionKey(event, 'edit') || handleFormatKey(event, 'edit')) return
                                      if (event.key === 'Escape') {
                                        event.preventDefault()
                                        cancelEdit()
                                      } else if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                                        event.preventDefault()
                                        void saveEdit(message)
                                      }
                                    }}
                                    rows={Math.min(8, Math.max(2, editDraft.split('\n').length))}
                                    maxLength={MAX_MESSAGE_LENGTH + 200}
                                    disabled={savingEdit}
                                    aria-label="Edit message"
                                    className="w-full resize-none bg-transparent text-[0.9375rem] leading-snug text-white outline-none placeholder:text-white/50"
                                    autoFocus
                                  />
                                  <div className="mt-1 flex items-center justify-end gap-2">
                                    <button
                                      type="button"
                                      onClick={cancelEdit}
                                      disabled={savingEdit}
                                      className="rounded-md px-2 py-1 text-[11px] font-semibold text-white/80 hover:bg-white/10 disabled:opacity-50"
                                    >
                                      Cancel
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void saveEdit(message)}
                                      disabled={savingEdit || (!editDraft.trim() && !message.attachment)}
                                      className="rounded-md bg-[#F97316] px-2 py-1 text-[11px] font-semibold text-white hover:bg-[#EA580C] disabled:opacity-50"
                                    >
                                      {savingEdit ? 'Saving…' : 'Save'}
                                    </button>
                                  </div>
                                </div>
                              ) : message.body ? (
                                <div
                                  className={`whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2 text-[0.9375rem] leading-snug ${corner} ${
                                    mine
                                      ? `bg-[#404040] text-white ${message.pending ? 'opacity-70' : ''} ${message.failed ? 'opacity-60 ring-2 ring-red-400' : ''}`
                                      : 'bg-gray-100 text-gray-900 dark:bg-slate-700 dark:text-slate-100'
                                  } ${message.pinned ? 'ring-1 ring-[#81B81D]/70' : ''} ${
                                    !mine && messageMentionsUser(message.body, myId, memberById.get(myId)?.name)
                                      ? 'ring-2 ring-[#F97316]/70'
                                      : ''
                                  }`}
                                  title={formatFullTimestamp(message.created_at)}
                                >
                                  {message.pinned && (
                                    <p className={`mb-1 text-[10px] font-semibold uppercase tracking-wide ${mine ? 'text-[#d7f0a2]' : 'text-[#5f8a12] dark:text-[#b6e05a]'}`}>
                                      Pinned
                                    </p>
                                  )}
                                  <ChatMessageBody
                                    text={message.body}
                                    members={activeConversation.members}
                                    myId={myId}
                                    mine={mine}
                                  />
                                </div>
                              ) : null}
                              {(message.reactions?.length ?? 0) > 0 && (
                                <div className={`flex flex-wrap gap-1 ${mine ? 'justify-end' : 'justify-start'}`}>
                                  {message.reactions!.map((reaction) => (
                                    <button
                                      key={reaction.emoji}
                                      type="button"
                                      onClick={() => void toggleReaction(message, reaction.emoji)}
                                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition-colors ${
                                        reaction.reacted_by_me
                                          ? 'border-[#81B81D] bg-[#81B81D]/15 text-gray-800 dark:text-slate-100'
                                          : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50 dark:border-border dark:bg-surface dark:text-slate-200 dark:hover:bg-surface-hover'
                                      }`}
                                      aria-label={`${reaction.emoji} ${reaction.count}${reaction.reacted_by_me ? ', including you' : ''}`}
                                      title={reaction.reacted_by_me ? 'Remove your reaction' : 'Add this reaction'}
                                    >
                                      <span>{reaction.emoji}</span>
                                      <span className="font-semibold tabular-nums">{reaction.count}</span>
                                    </button>
                                  ))}
                                </div>
                              )}
                            </>
                          )}
                        </div>
                      </div>
                      <div className={`flex ${mine ? 'justify-end' : 'pl-10'}`}>
                          {message.failed ? (
                            <p className="mt-1 text-[11px] text-red-600">
                              Not sent ·{' '}
                              <button type="button" className="font-semibold underline" onClick={() => retryFailed(message)}>
                                Retry
                              </button>{' '}
                              ·{' '}
                              <button type="button" className="font-semibold underline" onClick={() => removeFailed(message.id)}>
                                Remove
                              </button>
                            </p>
                          ) : message.pending ? (
                            message.upload ? null : (
                              <p className="mt-1 text-[11px] text-gray-400 dark:text-slate-500">Sending…</p>
                            )
                          ) : !joinsNext || showSeen ? (
                            <p className="mt-1 flex items-center gap-1 text-[11px] text-gray-400 dark:text-slate-500">
                              <span>{formatMessageTime(message.created_at)}</span>
                              {message.edited && <span>· Edited</span>}
                              {showSeen && seenInfo && (
                                seenInfo.readers.length === 0 ? (
                                  <span>· Sent</span>
                                ) : activeConversation.is_group ? (
                                  <SeenByReaders readers={seenInfo.readers} />
                                ) : (
                                  <span>· Seen</span>
                                )
                              )}
                            </p>
                          ) : message.edited ? (
                            <p className="mt-1 text-[11px] text-gray-400 dark:text-slate-500">Edited</p>
                          ) : null}
                      </div>
                    </div>
                  )
                })}

                {typingLabel && (
                  <div className="mt-3 flex items-end gap-2" aria-live="polite">
                    <span className="w-8 shrink-0" />
                    <div className="flex items-center gap-2 rounded-2xl bg-gray-100 px-3.5 py-2.5 dark:bg-slate-700">
                      <span className="flex gap-1" aria-hidden="true">
                        <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-gray-400 [animation-delay:-0.3s]" />
                        <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-gray-400 [animation-delay:-0.15s]" />
                        <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-gray-400" />
                      </span>
                      <span className="text-xs text-gray-500 dark:text-slate-300">{typingLabel}</span>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>

          {showNewPill && (
            <button
              type="button"
              onClick={jumpToLatest}
              className="absolute bottom-3 left-1/2 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-[#F97316] px-3.5 py-1.5 text-xs font-semibold text-white shadow-lg hover:bg-[#EA580C]"
            >
              {ICONS.arrowDown}
              New messages
            </button>
          )}
        </div>

        <div className="border-t border-gray-200 px-3 py-3 dark:border-border sm:px-4">
          {!canPost && (
            <p className="mb-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              Only channel admins can post here. You can still read updates.
            </p>
          )}
          {actionError && (
            <p className="mb-2 flex items-start justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
              <span>{actionError}</span>
              <button type="button" onClick={() => setActionError(null)} className="font-semibold" aria-label="Dismiss">
                ×
              </button>
            </p>
          )}
          {stagedFiles.length > 0 && (
            <ul className="mb-2 flex gap-2 overflow-x-auto pb-1" aria-label="Files to send">
              {stagedFiles.map((s) => (
                <li
                  key={s.id}
                  className="relative flex w-52 shrink-0 items-center gap-2 rounded-xl border border-gray-200 bg-gray-50 p-2 pr-8 dark:border-border dark:bg-surface-muted"
                >
                  {s.previewUrl ? (
                    <img src={s.previewUrl} alt="" className="h-10 w-10 shrink-0 rounded-lg object-cover" />
                  ) : (
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-white text-[10px] font-bold tracking-wide text-gray-600 dark:bg-slate-600 dark:text-slate-200">
                      {fileBadge(s.file.name)}
                    </span>
                  )}
                  <span className="min-w-0">
                    <span className="block truncate text-xs font-medium text-gray-900 dark:text-slate-100" title={s.file.name}>
                      {s.file.name}
                    </span>
                    <span className="block text-[11px] text-gray-500 dark:text-slate-400">{formatFileSize(s.file.size)}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => unstageFile(s.id)}
                    className="absolute right-1.5 top-1.5 rounded-full p-1 text-gray-400 hover:bg-gray-200 hover:text-gray-700 dark:hover:bg-surface-hover dark:hover:text-slate-200"
                    aria-label={`Remove ${s.file.name}`}
                    title="Remove"
                  >
                    {ICONS.close}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <ChatFormatToolbar
            disabled={composerDisabled}
            mentionsEnabled={kind === 'group' || kind === 'channel'}
            onFormat={(format) => applyFormatTo('composer', format)}
            onMention={() => startMention('composer')}
          />
          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              submitDraft()
            }}
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              tabIndex={-1}
              onChange={(e) => {
                stageFiles(e.target.files)
                e.target.value = ''
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={composerDisabled}
              className="mb-0.5 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-800 disabled:cursor-not-allowed disabled:opacity-50 dark:text-slate-400 dark:hover:bg-surface-hover dark:hover:text-slate-100"
              aria-label="Attach files"
              title={`Attach files (up to ${formatFileSize(MAX_FILE_BYTES)} each)`}
            >
              {ICONS.attach}
            </button>
            <div className="relative mb-0.5">
              <button
                type="button"
                onClick={() => setComposerEmojiOpen((open) => !open)}
                disabled={composerDisabled}
                className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-800 disabled:cursor-not-allowed disabled:opacity-50 dark:text-slate-400 dark:hover:bg-surface-hover dark:hover:text-slate-100"
                aria-label="Insert emoji"
                title="Emoji"
                aria-expanded={composerEmojiOpen}
              >
                {ICONS.emoji}
              </button>
              <EmojiPicker
                open={composerEmojiOpen}
                placement="above"
                className="left-0"
                onClose={() => setComposerEmojiOpen(false)}
                onPick={insertComposerEmoji}
              />
            </div>
            <div className="relative min-w-0 flex-1">
              {mentionTarget === 'composer' && (
                <ChatMentionPicker
                  members={filterMentionMembers(activeConversation.members, mentionQuery)}
                  activeIndex={mentionIndex}
                  onHover={setMentionIndex}
                  onPick={(member) => insertMentionAt('composer', member)}
                />
              )}
              <textarea
                ref={textareaRef}
                value={draft}
                onChange={(e) => {
                  setDraft(e.target.value)
                  syncMentionFrom('composer', e.target)
                }}
                onClick={(e) => syncMentionFrom('composer', e.currentTarget)}
                onKeyUp={(e) => {
                  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') {
                    syncMentionFrom('composer', e.currentTarget)
                  }
                }}
                onKeyDown={onComposerKeyDown}
                onPaste={onComposerPaste}
                rows={1}
                maxLength={MAX_MESSAGE_LENGTH + 200}
                disabled={composerDisabled}
                placeholder={canPost ? `Message ${title}` : 'Only admins can post in this channel'}
                aria-label="Type a message"
                className="max-h-40 min-h-[2.5rem] w-full resize-none rounded-2xl border border-transparent bg-gray-100 px-4 py-2 text-[0.9375rem] leading-snug text-gray-900 placeholder:text-gray-500 focus:border-gray-300 focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#81B81D]/40 disabled:opacity-60 dark:bg-surface-muted dark:text-slate-100 dark:placeholder:text-slate-500"
              />
            </div>
            <button
              type="submit"
              disabled={!canSend}
              className="mb-0.5 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#F97316] text-white transition-colors hover:bg-[#EA580C] disabled:cursor-not-allowed disabled:bg-gray-300 dark:disabled:bg-slate-600"
              aria-label="Send message"
              title="Send (Enter)"
            >
              {ICONS.send}
            </button>
          </form>
          <div className="mt-1 flex justify-between px-1 text-[10px] text-gray-400 dark:text-slate-500">
            <span className={compact || fillWindow ? 'hidden' : 'hidden sm:inline'}>
              Enter to send · Shift+Enter for a new line · @ to mention · Ctrl+B / I / U to format · Drop or paste files (up to {formatFileSize(MAX_FILE_BYTES)})
            </span>
            {draft.length > MAX_MESSAGE_LENGTH - 500 && (
              <span className={overLimit ? 'font-semibold text-red-600' : ''}>
                {draft.trim().length}/{MAX_MESSAGE_LENGTH}
              </span>
            )}
          </div>
        </div>
      </section>
    )
  }

  return (
    <>
      <div
        className={`flex overflow-hidden p-0 ${compact || fillWindow ? 'h-full' : 'card'}`}
        style={
          compact || fillWindow
            ? undefined
            : { height: 'calc(100vh / var(--app-zoom, 1) - 8.75rem)', minHeight: '30rem' }
        }
      >
        {listPane}
        <div className={`min-h-0 min-w-0 flex-1 ${activeId ? 'flex' : compact ? 'hidden' : 'hidden md:flex'}`}>
          {renderThread()}
        </div>
      </div>
      {showNewChat && (
        <NewChatModal
          users={users}
          myId={myId}
          usersLoading={usersLoading && users.length === 0}
          usersError={usersError}
          creating={creating}
          error={createError}
          initialMode={newChatMode}
          onClose={() => setShowNewChat(false)}
          onCreate={(payload) => void startConversation(payload)}
          onModeChange={() => setCreateError(null)}
        />
      )}
      {showSettings && activeConversation && (
        <ChatSettingsModal
          conversation={activeConversation}
          myId={myId}
          users={users}
          usersLoading={usersLoading}
          usersError={usersError}
          saving={savingSettings}
          error={settingsError}
          onClose={() => setShowSettings(false)}
          onSave={(patch) => void saveChatSettings(patch)}
        />
      )}
    </>
  )
}

export default function TeamChat() {
  const float = useOptionalTeamChatFloat()
  if (float?.enabled) return <TeamChatFloatingPlaceholder />
  return <TeamChatView />
}
