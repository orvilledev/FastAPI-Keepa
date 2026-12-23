import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import AppLogo from '../common/AppLogo'
import { useTeamChatFloat } from '../../contexts/TeamChatFloatContext'
import { useChatUnreadCount } from '../../hooks/useChatUnreadCount'
import {
  TEAM_CHAT_FLOAT_MAXIMIZED_INSET,
  clampTeamChatFloatPosition,
  defaultTeamChatFloatPosition,
  teamChatFloatWindowSize,
} from '../../lib/teamChatFloat'
import { TeamChatView } from './TeamChat'

export default function TeamChatFloatPanel({ myId }: { myId: string }) {
  const navigate = useNavigate()
  const {
    open,
    minimized,
    maximized,
    conversationId,
    position,
    setConversationId,
    setPosition,
    minimizeFloat,
    maximizeFloat,
    restoreFloat,
    dock,
  } = useTeamChatFloat()
  const unread = useChatUnreadCount(Boolean(myId) && open)
  const panelRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ pointerId: number; startX: number; startY: number; originX: number; originY: number } | null>(
    null,
  )
  const [dragging, setDragging] = useState(false)
  const [viewportTick, setViewportTick] = useState(0)
  const isMaximized = maximized && !minimized
  const panelSize = useMemo(
    () => teamChatFloatWindowSize(minimized, maximized),
    [maximized, minimized, viewportTick],
  )

  const resolvedPosition = isMaximized
    ? { x: TEAM_CHAT_FLOAT_MAXIMIZED_INSET, y: TEAM_CHAT_FLOAT_MAXIMIZED_INSET }
    : clampTeamChatFloatPosition(
        position ?? defaultTeamChatFloatPosition(panelSize.width, panelSize.height),
        panelSize.width,
        panelSize.height,
      )

  useEffect(() => {
    const onResize = () => {
      setViewportTick((tick) => tick + 1)
      if (isMaximized) return
      const nextSize = teamChatFloatWindowSize(minimized, maximized)
      const current = position ?? defaultTeamChatFloatPosition(nextSize.width, nextSize.height)
      setPosition(clampTeamChatFloatPosition(current, nextSize.width, nextSize.height))
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [isMaximized, maximized, minimized, position, setPosition])

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || isMaximized) return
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
    setDragging(true)
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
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
    <div
      ref={panelRef}
      className="fixed z-[65] flex flex-col overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-[0_18px_50px_rgba(15,23,42,0.22)] dark:border-border dark:bg-surface"
      style={{
        left: resolvedPosition.x,
        top: resolvedPosition.y,
        width: panelSize.width,
        height: panelSize.height,
      }}
      role="dialog"
      aria-label={minimized ? 'Minimized Team Chat' : isMaximized ? 'Maximized Team Chat' : 'Floating Team Chat'}
    >
      <div
        className={`flex items-center gap-2 border-b border-gray-200 bg-gray-50 px-3 py-2 dark:border-border dark:bg-surface-muted ${
          isMaximized ? '' : dragging ? 'cursor-grabbing' : 'cursor-grab'
        }`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        <AppLogo alt="" className="h-6 w-6 shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold text-gray-900 dark:text-slate-100">MSW Overwatch</div>
          <div className="truncate text-[11px] text-gray-500 dark:text-slate-400">
            Team Chat{minimized ? ' · Minimized' : isMaximized ? ' · Maximized' : ''}
          </div>
        </div>
        {unread > 0 && (
          <span className="inline-flex h-5 min-w-[1.25rem] items-center justify-center rounded-full bg-[#F97316] px-1 text-[11px] font-bold text-white">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
        <button
          type="button"
          onClick={handleDock}
          className="rounded-md px-2 py-1 text-xs font-medium text-gray-600 hover:bg-white dark:text-slate-300 dark:hover:bg-surface"
          title="Dock Team Chat to the full page"
        >
          Dock
        </button>
        {!minimized && (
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
        )}
        {isMaximized ? (
          <button
            type="button"
            onClick={restoreFloat}
            className="rounded-md p-1 text-gray-600 hover:bg-white dark:text-slate-300 dark:hover:bg-surface"
            aria-label="Restore Team Chat"
            title="Restore"
          >
            <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M8 8h9v9H8V8zm-3 3h3m-3 0v9h9v-3"
              />
            </svg>
          </button>
        ) : (
          <>
            {minimized && (
              <button
                type="button"
                onClick={restoreFloat}
                className="rounded-md p-1 text-gray-600 hover:bg-white dark:text-slate-300 dark:hover:bg-surface"
                aria-label="Restore Team Chat"
                title="Restore"
              >
                <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M8 8h9v9H8V8zm-3 3h3m-3 0v9h9v-3"
                  />
                </svg>
              </button>
            )}
            <button
              type="button"
              onClick={maximizeFloat}
              className="rounded-md p-1 text-gray-600 hover:bg-white dark:text-slate-300 dark:hover:bg-surface"
              aria-label="Maximize Team Chat"
              title="Maximize"
            >
              <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 6h12v12H6V6z" />
              </svg>
            </button>
          </>
        )}
        <button
          type="button"
          onClick={handleDock}
          className="rounded-md p-1 text-gray-600 hover:bg-white dark:text-slate-300 dark:hover:bg-surface"
          aria-label="Close floating Team Chat and dock it"
          title="Close and dock"
        >
          <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>
      <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
        <TeamChatView
          variant="float"
          conversationId={conversationId}
          onConversationChange={setConversationId}
        />
      </div>
    </div>
  )
}
