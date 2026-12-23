import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTeamChatFloat } from '../../contexts/TeamChatFloatContext'
import { useChatUnreadCount } from '../../hooks/useChatUnreadCount'
import {
  clampTeamChatFloatPosition,
  defaultTeamChatFloatPosition,
} from '../../lib/teamChatFloat'
import { TeamChatView } from './TeamChat'

const PANEL_WIDTH = 392
const PANEL_HEIGHT = 560
const BUBBLE_SIZE = 56

export default function TeamChatFloatPanel({ myId }: { myId: string }) {
  const navigate = useNavigate()
  const {
    open,
    minimized,
    conversationId,
    position,
    setConversationId,
    setPosition,
    minimizeFloat,
    restoreFloat,
    closeFloat,
    dock,
  } = useTeamChatFloat()
  const unread = useChatUnreadCount(Boolean(myId) && open)
  const panelRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ pointerId: number; startX: number; startY: number; originX: number; originY: number } | null>(
    null,
  )
  const [dragging, setDragging] = useState(false)
  const draggedRef = useRef(false)

  const panelSize = minimized
    ? { width: BUBBLE_SIZE, height: BUBBLE_SIZE }
    : {
        width: Math.min(PANEL_WIDTH, Math.max(280, window.innerWidth - 16)),
        height: Math.min(PANEL_HEIGHT, Math.max(320, Math.round(window.innerHeight * 0.72))),
      }

  const resolvedPosition = clampTeamChatFloatPosition(
    position ?? defaultTeamChatFloatPosition(panelSize.width, panelSize.height),
    panelSize.width,
    panelSize.height,
  )

  useEffect(() => {
    const onResize = () => {
      const nextSize = minimized
        ? { width: BUBBLE_SIZE, height: BUBBLE_SIZE }
        : {
            width: Math.min(PANEL_WIDTH, Math.max(280, window.innerWidth - 16)),
            height: Math.min(PANEL_HEIGHT, Math.max(320, Math.round(window.innerHeight * 0.72))),
          }
      const current = position ?? defaultTeamChatFloatPosition(nextSize.width, nextSize.height)
      setPosition(clampTeamChatFloatPosition(current, nextSize.width, nextSize.height))
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [minimized, position, setPosition])

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return
    const target = event.target as HTMLElement
    if (target.closest('button')) return
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: resolvedPosition.x,
      originY: resolvedPosition.y,
    }
    draggedRef.current = false
    setDragging(true)
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    if (Math.abs(event.clientX - drag.startX) > 3 || Math.abs(event.clientY - drag.startY) > 3) {
      draggedRef.current = true
    }
    setPosition(
      clampTeamChatFloatPosition(
        {
          x: drag.originX + (event.clientX - drag.startX),
          y: drag.originY + (event.clientY - drag.startY),
        },
        panelSize.width,
        panelSize.height,
      ),
    )
  }

  const endDrag = (event: ReactPointerEvent<HTMLElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId) return
    dragRef.current = null
    setDragging(false)
  }

  const handleDock = useCallback(() => {
    const href = conversationId ? `/chat?c=${encodeURIComponent(conversationId)}` : '/chat'
    dock()
    navigate(href)
  }, [conversationId, dock, navigate])

  if (!open) return null

  return (
    <>
      {minimized && (
        <button
          type="button"
          onClick={() => {
            if (draggedRef.current) return
            restoreFloat()
          }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          className={`fixed z-[65] flex h-14 w-14 items-center justify-center rounded-full bg-[#404040] text-white shadow-[0_12px_32px_rgba(15,23,42,0.28)] ring-2 ring-white dark:ring-slate-900 ${
            dragging ? 'cursor-grabbing' : 'cursor-grab'
          }`}
          style={{ left: resolvedPosition.x, top: resolvedPosition.y }}
          aria-label="Open floating Team Chat"
          title="Open Team Chat"
        >
          <svg className="h-6 w-6" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M8 10h8M8 14h5m8-2a9 9 0 11-18 0 9 9 0 0118 0z"
            />
          </svg>
          {unread > 0 && (
            <span className="absolute -right-1 -top-1 inline-flex h-5 min-w-[1.25rem] items-center justify-center rounded-full bg-[#F97316] px-1 text-[11px] font-bold text-white">
              {unread > 99 ? '99+' : unread}
            </span>
          )}
        </button>
      )}
      <div
        ref={panelRef}
        className={`fixed z-[65] flex flex-col overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-[0_18px_50px_rgba(15,23,42,0.22)] dark:border-border dark:bg-surface ${
          minimized ? 'pointer-events-none invisible' : ''
        }`}
        style={{
          left: resolvedPosition.x,
          top: resolvedPosition.y,
          width: minimized ? PANEL_WIDTH : panelSize.width,
          height: minimized ? PANEL_HEIGHT : panelSize.height,
        }}
        role="dialog"
        aria-label="Floating Team Chat"
        aria-hidden={minimized}
      >
        <div
          className={`flex items-center gap-2 border-b border-gray-200 bg-gray-50 px-3 py-2 dark:border-border dark:bg-surface-muted ${
            dragging ? 'cursor-grabbing' : 'cursor-grab'
          }`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        >
          <span className="min-w-0 flex-1 truncate text-sm font-semibold text-gray-900 dark:text-slate-100">
            Team Chat
          </span>
          <button
            type="button"
            onClick={handleDock}
            className="rounded-md px-2 py-1 text-xs font-medium text-gray-600 hover:bg-white dark:text-slate-300 dark:hover:bg-surface"
            title="Open full Team Chat page"
          >
            Dock
          </button>
          <button
            type="button"
            onClick={minimizeFloat}
            className="rounded-md p-1 text-gray-600 hover:bg-white dark:text-slate-300 dark:hover:bg-surface"
            aria-label="Minimize Team Chat"
            title="Minimize"
          >
            <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 12h14" />
            </svg>
          </button>
          <button
            type="button"
            onClick={closeFloat}
            className="rounded-md p-1 text-gray-600 hover:bg-white dark:text-slate-300 dark:hover:bg-surface"
            aria-label="Close floating Team Chat"
            title="Close"
          >
            <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
        <div className="min-h-0 flex-1">
          <TeamChatView
            variant="float"
            conversationId={conversationId}
            onConversationChange={setConversationId}
            paused={minimized}
          />
        </div>
      </div>
    </>
  )
}
