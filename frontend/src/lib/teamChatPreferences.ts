/** In-memory mute flags so unread badges and popups can skip muted chats quickly. */

const mutedConversationIds = new Set<string>()

export function rememberMutedConversations(
  conversations: Array<{ id: string; muted?: boolean }>,
): void {
  mutedConversationIds.clear()
  for (const conversation of conversations) {
    if (conversation.muted) mutedConversationIds.add(conversation.id)
  }
}

export function setConversationMuted(conversationId: string, muted: boolean): void {
  if (muted) mutedConversationIds.add(conversationId)
  else mutedConversationIds.delete(conversationId)
}

export function isConversationMuted(conversationId: string | null | undefined): boolean {
  return Boolean(conversationId) && mutedConversationIds.has(String(conversationId))
}
