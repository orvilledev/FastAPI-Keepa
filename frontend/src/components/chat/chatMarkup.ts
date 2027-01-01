export type ChatMark = 'bold' | 'italic' | 'underline' | 'highlight' | 'strike'

export type ChatInline =
  | { type: 'text'; value: string }
  | { type: 'link'; value: string }
  | { type: 'mention'; userId: string | null; name: string }
  | { type: 'mark'; mark: ChatMark; children: ChatInline[] }

export type ChatMemberRef = { id: string; name: string }

export type FormatKind = ChatMark

const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}'
const STORED_MENTION = new RegExp(`^@\\[([^\\]]{1,80})\\]\\((${UUID})\\)`)
const URL_AT = /^https?:\/\/[^\s<>"']+/i
const MARKERS: { mark: ChatMark; token: string }[] = [
  { mark: 'bold', token: '**' },
  { mark: 'underline', token: '__' },
  { mark: 'highlight', token: '==' },
  { mark: 'strike', token: '~~' },
]

export const FORMAT_WRAP: Record<FormatKind, { left: string; right: string }> = {
  bold: { left: '**', right: '**' },
  italic: { left: '*', right: '*' },
  underline: { left: '__', right: '__' },
  highlight: { left: '==', right: '==' },
  strike: { left: '~~', right: '~~' },
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function canStartMention(text: string, index: number): boolean {
  if (index <= 0) return true
  return /[\s([{]/.test(text[index - 1] ?? '')
}

function trimUrl(url: string): string {
  return url.replace(/[.,!?;:)\]]+$/, '')
}

function sortedMembers(members: ChatMemberRef[]): ChatMemberRef[] {
  return [...members]
    .filter((member) => member.name.trim())
    .sort((a, b) => b.name.length - a.name.length || a.name.localeCompare(b.name))
}

function matchTypedMention(text: string, index: number, members: ChatMemberRef[]): ChatMemberRef | null {
  if (text[index] !== '@' || !canStartMention(text, index)) return null
  const rest = text.slice(index + 1)
  for (const member of sortedMembers(members)) {
    const name = member.name.trim()
    if (!name) continue
    if (rest.length < name.length) continue
    if (rest.slice(0, name.length).toLowerCase() !== name.toLowerCase()) continue
    const next = rest[name.length]
    if (next && /[\w]/.test(next)) continue
    return member
  }
  return null
}

function findClosing(text: string, from: number, token: string): number {
  let index = from
  while (index < text.length) {
    const found = text.indexOf(token, index)
    if (found < 0) return -1
    if (found > from) return found
    index = found + token.length
  }
  return -1
}

function findItalicClose(text: string, from: number): number {
  for (let i = from; i < text.length; i += 1) {
    if (text[i] !== '*') continue
    if (text[i + 1] === '*') {
      i += 1
      continue
    }
    if (i > from && text[i - 1] !== ' ') return i
  }
  return -1
}

/** Parse chat markup into safe inline nodes. Unmatched markers stay as plain text. */
export function parseChatMarkup(text: string, members: ChatMemberRef[] = []): ChatInline[] {
  const nodes: ChatInline[] = []
  let buffer = ''
  let index = 0

  const flush = () => {
    if (!buffer) return
    nodes.push({ type: 'text', value: buffer })
    buffer = ''
  }

  while (index < text.length) {
    const stored = text.slice(index).match(STORED_MENTION)
    if (stored && canStartMention(text, index)) {
      flush()
      nodes.push({ type: 'mention', name: stored[1], userId: stored[2] })
      index += stored[0].length
      continue
    }

    const typed = matchTypedMention(text, index, members)
    if (typed) {
      flush()
      nodes.push({ type: 'mention', name: typed.name, userId: typed.id })
      index += 1 + typed.name.trim().length
      continue
    }

    const urlMatch = text.slice(index).match(URL_AT)
    if (urlMatch && (index === 0 || /[\s([{]/.test(text[index - 1] ?? ''))) {
      const url = trimUrl(urlMatch[0])
      if (url) {
        flush()
        nodes.push({ type: 'link', value: url })
        index += url.length
        continue
      }
    }

    let marked = false
    for (const marker of MARKERS) {
      if (!text.startsWith(marker.token, index)) continue
      const close = findClosing(text, index + marker.token.length, marker.token)
      if (close < 0) continue
      const inner = text.slice(index + marker.token.length, close)
      if (!inner || inner.includes('\n\n')) continue
      flush()
      nodes.push({ type: 'mark', mark: marker.mark, children: parseChatMarkup(inner, members) })
      index = close + marker.token.length
      marked = true
      break
    }
    if (marked) continue

    if (text[index] === '*' && text[index + 1] !== '*' && text[index + 1] !== ' ') {
      const close = findItalicClose(text, index + 1)
      if (close > index + 1) {
        const inner = text.slice(index + 1, close)
        if (inner && !inner.startsWith(' ') && !inner.includes('\n\n')) {
          flush()
          nodes.push({ type: 'mark', mark: 'italic', children: parseChatMarkup(inner, members) })
          index = close + 1
          continue
        }
      }
    }

    buffer += text[index]
    index += 1
  }

  flush()
  return nodes
}

/** Conversation-list and pin preview: show names, hide markup characters. */
export function flattenChatMarkup(text: string): string {
  let out = (text || '').replace(new RegExp(`@\\[([^\\]]{1,80})\\]\\(${UUID}\\)`, 'g'), '@$1')
  const patterns = [/\*\*(.+?)\*\*/gs, /__(.+?)__/gs, /==(.+?)==/gs, /~~(.+?)~~/gs, /(?<!\*)\*(?!\s)(.+?)(?<!\s)\*(?!\*)/gs]
  let previous = ''
  while (out !== previous) {
    previous = out
    for (const pattern of patterns) out = out.replace(pattern, '$1')
  }
  return out
}

export function resolveMentionName(userId: string | null, fallback: string, members: ChatMemberRef[]): string {
  if (!userId) return fallback
  return members.find((member) => member.id === userId)?.name || fallback
}

export function messageMentionsUser(body: string, myId: string, myName?: string): boolean {
  if (!body) return false
  if (new RegExp(`@\\[[^\\]]{1,80}\\]\\(${escapeRegExp(myId)}\\)`, 'i').test(body)) return true
  const name = (myName || '').trim()
  if (!name) return false
  return new RegExp(`(?:^|[\\s([{])@${escapeRegExp(name)}(?=$|[^\\w])`, 'i').test(body)
}

export function mentionToken(member: ChatMemberRef): string {
  const name = member.name.replace(/[\[\]]/g, '').trim() || 'user'
  return `@${name}`
}

export function mentionQueryAt(text: string, cursor: number): { start: number; query: string } | null {
  const before = text.slice(0, Math.max(0, cursor))
  const at = before.lastIndexOf('@')
  if (at < 0 || !canStartMention(before, at)) return null
  const query = before.slice(at + 1)
  if (query.startsWith('[') || query.includes('\n') || query.length > 40) return null
  return { start: at, query }
}

export function filterMentionMembers(members: ChatMemberRef[], query: string): ChatMemberRef[] {
  const needle = query.trim().toLowerCase()
  return members
    .filter((member) => member.name.trim())
    .filter((member) => !needle || member.name.toLowerCase().includes(needle))
    .slice(0, 8)
}

export function wrapSelection(
  value: string,
  start: number,
  end: number,
  left: string,
  right: string,
): { value: string; start: number; end: number } {
  const from = Math.max(0, Math.min(start, end, value.length))
  const to = Math.max(0, Math.min(Math.max(start, end), value.length))
  const selected = value.slice(from, to)
  if (selected.startsWith(left) && selected.endsWith(right) && selected.length >= left.length + right.length) {
    const inner = selected.slice(left.length, selected.length - right.length)
    return {
      value: `${value.slice(0, from)}${inner}${value.slice(to)}`,
      start: from,
      end: from + inner.length,
    }
  }
  const next = `${value.slice(0, from)}${left}${selected}${right}${value.slice(to)}`
  if (!selected) {
    const cursor = from + left.length
    return { value: next, start: cursor, end: cursor }
  }
  return { value: next, start: from, end: from + left.length + selected.length + right.length }
}

export function insertAtCursor(
  value: string,
  start: number,
  end: number,
  insert: string,
): { value: string; cursor: number } {
  const from = Math.max(0, Math.min(start, end, value.length))
  const to = Math.max(0, Math.min(Math.max(start, end), value.length))
  return {
    value: `${value.slice(0, from)}${insert}${value.slice(to)}`,
    cursor: from + insert.length,
  }
}
