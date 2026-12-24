import { messengerApi, type ChatConversation } from '../services/api'
import { ChatUploadError, uploadChatFile } from './chatFileUpload'

export async function uploadConversationImage(
  conversationId: string,
  file: File,
): Promise<ChatConversation> {
  const ticket = await messengerApi.requestImageUpload(conversationId, {
    file_name: file.name,
    size: file.size,
  })
  try {
    await uploadChatFile(ticket.upload_url, file, () => undefined, true).promise
    return await messengerApi.setConversationImage(conversationId, ticket.path)
  } catch (error) {
    try {
      await messengerApi.discardImageUpload(conversationId, ticket.path)
    } catch {
      // The leftover file only costs storage.
    }
    if (error instanceof ChatUploadError) throw error
    throw error
  }
}
