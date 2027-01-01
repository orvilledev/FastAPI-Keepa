import type { ReactNode } from 'react'
import {
  parseChatMarkup,
  resolveMentionName,
  type ChatInline,
  type ChatMemberRef,
} from './chatMarkup'

function renderNodes(
  nodes: ChatInline[],
  members: ChatMemberRef[],
  myId: string,
  mine: boolean,
  keyPrefix: string,
): ReactNode[] {
  return nodes.map((node, index) => {
    const key = `${keyPrefix}-${index}`
    if (node.type === 'text') return <span key={key}>{node.value}</span>
    if (node.type === 'link') {
      return (
        <a
          key={key}
          href={node.value}
          target="_blank"
          rel="noopener noreferrer"
          className="break-all underline underline-offset-2 hover:opacity-80"
        >
          {node.value}
        </a>
      )
    }
    if (node.type === 'mention') {
      const name = resolveMentionName(node.userId, node.name, members)
      const me = Boolean(node.userId && node.userId === myId)
      return (
        <span
          key={key}
          className={`rounded px-0.5 font-semibold ${
            me
              ? mine
                ? 'bg-[#F97316]/35 text-[#FFEDD5]'
                : 'bg-[#F97316]/20 text-[#C2410C] dark:text-[#FDBA74]'
              : mine
                ? 'bg-white/15 text-white'
                : 'bg-[#81B81D]/20 text-[#3f6b0b] dark:text-[#d7f0a2]'
          }`}
        >
          @{name}
        </span>
      )
    }
    const children = renderNodes(node.children, members, myId, mine, key)
    if (node.mark === 'bold') return <strong key={key}>{children}</strong>
    if (node.mark === 'italic') return <em key={key}>{children}</em>
    if (node.mark === 'underline') return <u key={key}>{children}</u>
    if (node.mark === 'strike') return <s key={key}>{children}</s>
    return (
      <mark
        key={key}
        className={`rounded px-0.5 ${mine ? 'bg-yellow-300 text-gray-900' : 'bg-yellow-200 text-gray-900 dark:bg-yellow-300/90'}`}
      >
        {children}
      </mark>
    )
  })
}

export default function ChatMessageBody({
  text,
  members,
  myId,
  mine,
}: {
  text: string
  members: ChatMemberRef[]
  myId: string
  mine: boolean
}) {
  return <>{renderNodes(parseChatMarkup(text, members), members, myId, mine, 'm')}</>
}
