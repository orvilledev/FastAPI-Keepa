import { useState, type ReactNode } from 'react'
import type { ChatConversation } from '../../services/api'
import { avatarColor, conversationKind, initials, otherMembers } from './chatUtils'

const SIZES = {
  xs: 'h-4 w-4 text-[8px]',
  sm: 'h-7 w-7 text-[11px]',
  md: 'h-10 w-10 text-sm',
  lg: 'h-12 w-12 text-base',
} as const

const PHOTO_SIZES = {
  md: 'h-10 w-10',
  lg: 'h-12 w-12',
} as const

const DOT_SIZES = {
  xs: 'h-1.5 w-1.5',
  sm: 'h-2.5 w-2.5',
  md: 'h-3 w-3',
  lg: 'h-3.5 w-3.5',
} as const

interface ChatAvatarProps {
  id: string
  name: string
  size?: keyof typeof SIZES
  online?: boolean
  title?: string
  imageUrl?: string | null
}

export default function ChatAvatar({ id, name, size = 'md', online, title, imageUrl }: ChatAvatarProps) {
  return (
    <span className="relative inline-flex shrink-0" title={title ?? name}>
      {imageUrl ? (
        <ConversationPhoto
          url={imageUrl}
          size={size === 'lg' ? 'lg' : 'md'}
          fallback={
            <span
              className={`inline-flex items-center justify-center rounded-full font-semibold text-white ${SIZES[size]} ${avatarColor(id)}`}
              aria-hidden="true"
            >
              {initials(name)}
            </span>
          }
        />
      ) : (
        <span
          className={`inline-flex items-center justify-center rounded-full font-semibold text-white ${SIZES[size]} ${avatarColor(id)}`}
          aria-hidden="true"
        >
          {initials(name)}
        </span>
      )}
      {online !== undefined && size !== 'xs' && (
        <span
          className={`absolute bottom-0 right-0 rounded-full ring-2 ring-white dark:ring-slate-800 ${DOT_SIZES[size]} ${
            online ? 'bg-emerald-500' : 'bg-gray-300 dark:bg-slate-500'
          }`}
          aria-label={online ? 'Online' : 'Offline'}
        />
      )}
    </span>
  )
}

function ConversationPhoto({
  url,
  size,
  fallback,
}: {
  url: string
  size: 'md' | 'lg'
  fallback?: ReactNode
}) {
  const [failed, setFailed] = useState(false)
  if (failed) {
    return (
      fallback ?? (
        <span
          className={`inline-flex shrink-0 items-center justify-center rounded-full bg-slate-700 font-semibold text-white dark:bg-slate-600 ${PHOTO_SIZES[size]}`}
          aria-hidden="true"
        >
          #
        </span>
      )
    )
  }
  return (
    <img
      src={url}
      alt=""
      className={`inline-flex shrink-0 rounded-full object-cover ${PHOTO_SIZES[size]}`}
      onError={() => setFailed(true)}
    />
  )
}

interface GroupAvatarProps {
  members: Array<{ id: string; name: string }>
  size?: 'md' | 'lg'
  icon?: string | null
  imageUrl?: string | null
}

/** Two overlapping initials for group chats, a custom image, or a custom emoji icon. */
export function GroupAvatar({ members, size = 'md', icon, imageUrl }: GroupAvatarProps) {
  if (imageUrl || icon) {
    return <ChannelAvatar icon={icon} imageUrl={imageUrl} size={size} />
  }
  const box = size === 'lg' ? 'h-12 w-12' : 'h-10 w-10'
  const chip = size === 'lg' ? 'h-8 w-8 text-xs' : 'h-7 w-7 text-[11px]'
  const [first, second] = members
  return (
    <span className={`relative inline-flex shrink-0 ${box}`} aria-hidden="true">
      {second && (
        <span
          className={`absolute right-0 top-0 inline-flex items-center justify-center rounded-full font-semibold text-white ring-2 ring-white dark:ring-slate-800 ${chip} ${avatarColor(second.id)}`}
        >
          {initials(second.name)}
        </span>
      )}
      <span
        className={`absolute bottom-0 left-0 inline-flex items-center justify-center rounded-full font-semibold text-white ring-2 ring-white dark:ring-slate-800 ${
          first ? avatarColor(first.id) : 'bg-gray-400'
        } ${chip}`}
      >
        {first ? initials(first.name) : '?'}
      </span>
    </span>
  )
}

interface ChannelAvatarProps {
  icon?: string | null
  imageUrl?: string | null
  size?: 'md' | 'lg'
}

/** Custom image, hash mark, or emoji for a Team Chat channel. */
export function ChannelAvatar({ icon, imageUrl, size = 'md' }: ChannelAvatarProps) {
  if (imageUrl) {
    return <ConversationPhoto url={imageUrl} size={size} />
  }
  const box = size === 'lg' ? 'h-12 w-12 text-xl' : 'h-10 w-10 text-lg'
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center rounded-full bg-slate-700 font-semibold text-white dark:bg-slate-600 ${box}`}
      aria-hidden="true"
    >
      {icon || '#'}
    </span>
  )
}

interface ConversationAvatarProps {
  conversation: ChatConversation
  myId: string
  size?: 'md' | 'lg'
  imageUrl?: string | null
  icon?: string | null
}

/** Shared photo, icon, or default avatar for a channel, group, or direct chat. */
export function ConversationAvatar({
  conversation,
  myId,
  size = 'md',
  imageUrl,
  icon,
}: ConversationAvatarProps) {
  const photo = imageUrl === undefined ? conversation.image_url : imageUrl
  const mark = icon === undefined ? conversation.icon : icon
  const kind = conversationKind(conversation)
  const others = otherMembers(conversation, myId)
  if (kind === 'channel') {
    return <ChannelAvatar icon={mark} imageUrl={photo} size={size} />
  }
  if (conversation.is_group) {
    return (
      <GroupAvatar
        members={others.length > 0 ? others : conversation.members}
        icon={mark}
        imageUrl={photo}
        size={size}
      />
    )
  }
  const peer = others[0] || conversation.members.find((member) => member.id === myId)
  const title = peer?.name || 'Former user'
  return (
    <ChatAvatar
      id={peer?.id || conversation.id}
      name={title}
      size={size}
      online={size === 'lg' ? undefined : peer?.online ?? false}
      imageUrl={photo}
    />
  )
}
