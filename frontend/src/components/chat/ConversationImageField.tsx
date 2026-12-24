import { useEffect, useId, useRef, useState } from 'react'

export const MAX_CHAT_IMAGE_BYTES = 5 * 1024 * 1024
const ACCEPT = 'image/png,image/jpeg,image/gif,image/webp'

interface ConversationImageFieldProps {
  previewUrl: string | null
  disabled?: boolean
  onPick: (file: File) => void
  onRemove: () => void
  onError?: (message: string) => void
}

export function isAllowedChatImage(file: File): boolean {
  const type = (file.type || '').toLowerCase()
  if (['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(type)) return true
  return /\.(png|jpe?g|gif|webp)$/i.test(file.name)
}

export default function ConversationImageField({
  previewUrl,
  disabled,
  onPick,
  onRemove,
  onError,
}: ConversationImageFieldProps) {
  const inputId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [localError, setLocalError] = useState<string | null>(null)

  useEffect(() => {
    setLocalError(null)
  }, [previewUrl])

  const choose = (file: File | undefined) => {
    if (!file || disabled) return
    if (!isAllowedChatImage(file)) {
      const message = 'Upload a PNG, JPG, GIF, or WebP image.'
      setLocalError(message)
      onError?.(message)
      return
    }
    if (file.size > MAX_CHAT_IMAGE_BYTES) {
      const message = 'Images can be at most 5 MB.'
      setLocalError(message)
      onError?.(message)
      return
    }
    setLocalError(null)
    onPick(file)
  }

  return (
    <div>
      <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-slate-400">
        Custom image
      </span>
      <div className="flex items-center gap-2">
        <input
          ref={inputRef}
          id={inputId}
          type="file"
          accept={ACCEPT}
          className="sr-only"
          disabled={disabled}
          onChange={(event) => {
            choose(event.target.files?.[0])
            event.target.value = ''
          }}
        />
        <button
          type="button"
          disabled={disabled}
          onClick={() => inputRef.current?.click()}
          className="inline-flex h-9 items-center gap-2 rounded-full bg-gray-100 px-3 text-xs font-semibold text-gray-700 hover:bg-gray-200 disabled:opacity-50 dark:bg-surface-muted dark:text-slate-200 dark:hover:bg-surface-hover"
        >
          {previewUrl ? 'Change image' : 'Upload image'}
        </button>
        {previewUrl && (
          <button
            type="button"
            disabled={disabled}
            onClick={onRemove}
            className="text-xs font-semibold text-gray-500 hover:text-gray-800 disabled:opacity-50 dark:text-slate-400 dark:hover:text-slate-100"
          >
            Remove image
          </button>
        )}
      </div>
      <p className="mt-1 text-xs text-gray-500 dark:text-slate-400">
        PNG, JPG, GIF, or WebP up to 5 MB. This replaces the icon for everyone in the chat.
      </p>
      {localError && <p className="mt-1 text-xs text-red-700">{localError}</p>}
    </div>
  )
}
