import { useId, useLayoutEffect, useRef, useState } from 'react'
import ChatAvatar from './ChatAvatar'

const VISIBLE_READERS = 5
const MAX_LIST_HEIGHT = 224
const CHROME_HEIGHT = 56
const EDGE_GAP = 8

interface SeenByReadersProps {
  readers: Array<{ id: string; name: string }>
}

/** Group read receipt. Hovering or focusing it lists everyone who has seen the message. */
export default function SeenByReaders({ readers }: SeenByReadersProps) {
  const [open, setOpen] = useState(false)
  const [placement, setPlacement] = useState({ below: false, listHeight: MAX_LIST_HEIGHT })
  const anchorRef = useRef<HTMLSpanElement>(null)
  const listId = useId()
  const hiddenCount = readers.length - VISIBLE_READERS

  useLayoutEffect(() => {
    const anchor = anchorRef.current
    if (!open || !anchor) return
    const clip = anchor.closest<HTMLElement>('[role="log"]') ?? document.documentElement
    const bounds = clip.getBoundingClientRect()
    const rect = anchor.getBoundingClientRect()
    // The app root uses CSS zoom, so convert viewport units back to layout pixels.
    const scale = clip.offsetHeight ? bounds.height / clip.offsetHeight : 1
    const above = (rect.top - bounds.top) / scale - EDGE_GAP
    const below = (bounds.bottom - rect.bottom) / scale - EDGE_GAP
    const wanted = Math.min(MAX_LIST_HEIGHT, readers.length * 24) + CHROME_HEIGHT
    const openBelow = above < wanted && below > above
    const space = openBelow ? below : above
    setPlacement({
      below: openBelow,
      listHeight: Math.max(72, Math.min(MAX_LIST_HEIGHT, space - CHROME_HEIGHT)),
    })
  }, [open, readers.length])

  return (
    <span
      ref={anchorRef}
      className="relative ml-1 inline-flex cursor-default items-center gap-0.5 rounded outline-none focus-visible:ring-2 focus-visible:ring-border-strong"
      tabIndex={0}
      role="group"
      aria-label={`Seen by ${readers.map((r) => r.name).join(', ')}`}
      aria-describedby={open ? listId : undefined}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={(event) => {
        if (event.currentTarget.matches(':focus-visible')) setOpen(true)
      }}
      onBlur={() => setOpen(false)}
      onClick={() => setOpen(true)}
      onKeyDown={(event) => {
        if (event.key === 'Escape') setOpen(false)
      }}
    >
      <span className="mr-0.5">· Seen by</span>
      {readers.slice(0, VISIBLE_READERS).map((r) => (
        <ChatAvatar key={r.id} id={r.id} name={r.name} size="xs" title="" />
      ))}
      {hiddenCount > 0 && <span className="font-medium">+{hiddenCount}</span>}

      {open && (
        <span
          id={listId}
          role="tooltip"
          aria-live="off"
          className={`absolute right-0 z-30 block ${placement.below ? 'top-full pt-1.5' : 'bottom-full pb-1.5'}`}
        >
          <span className="block w-52 max-w-[70vw] rounded-lg border border-border bg-surface p-2 text-left text-xs text-content shadow-lg">
            <span className="mb-1.5 block px-1 text-[10px] font-semibold uppercase tracking-wide text-content-muted">
              Seen by {readers.length}
            </span>
            <span
              className="block overflow-y-auto overscroll-contain"
              style={{ maxHeight: placement.listHeight }}
            >
              {readers.map((r) => (
                <span key={r.id} className="flex items-center gap-2 rounded px-1 py-1">
                  <ChatAvatar id={r.id} name={r.name} size="xs" title="" />
                  <span className="min-w-0 truncate">{r.name}</span>
                </span>
              ))}
            </span>
          </span>
        </span>
      )}
    </span>
  )
}
