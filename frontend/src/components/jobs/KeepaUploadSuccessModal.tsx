import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { KEEPA_COLUMNS, formatBytes, uploaderGreeting, uploaderInitials } from '../../lib/keepaUploadPopup'

export type KeepaUploadSuccessDetails = {
  vendor: string
  filename: string
  fileSizeBytes: number | null
  upcCount: number
  rowCount: number | null
  reportDate: string
  processedSeconds: number | null
  completedAt: string
  uploaderName: string
}

type Props = {
  details: KeepaUploadSuccessDetails | null
  onClose: () => void
}

const CONFETTI_COLORS = ['#ffffff', '#FDE047', '#F97316', '#a3d636', '#38BDF8', '#F472B6']

const CONFETTI = Array.from({ length: 28 }, (_, i) => ({
  left: (i * 37) % 100,
  delay: (i % 7) * 0.12,
  duration: 1.8 + (i % 5) * 0.25,
  color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
  size: 6 + (i % 3) * 2,
  round: i % 4 === 0,
  drift: ((i % 5) - 2) * 14,
}))

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
}

function useCountUp(target: number, durationMs = 900): number {
  const [value, setValue] = useState(0)
  useEffect(() => {
    if (!Number.isFinite(target) || target <= 0 || prefersReducedMotion()) {
      setValue(Math.max(0, target || 0))
      return
    }
    let raf = 0
    const start = performance.now()
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / durationMs)
      setValue(Math.round(target * (1 - Math.pow(1 - t, 3))))
      if (t < 1) raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [target, durationMs])
  return value
}

function formatSeconds(seconds: number | null): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '—'
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))}s`
  const m = Math.floor(seconds / 60)
  const s = Math.round(seconds % 60)
  return `${m}m ${s}s`
}

function CheckIcon({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 20 20" fill="currentColor" className={className} aria-hidden>
      <path
        fillRule="evenodd"
        d="M16.7 5.3a1 1 0 010 1.4l-7.5 7.5a1 1 0 01-1.4 0L3.3 9.7a1 1 0 011.4-1.4l3.8 3.8 6.8-6.8a1 1 0 011.4 0z"
        clipRule="evenodd"
      />
    </svg>
  )
}

/**
 * Celebration shown when a Keepa report the user just uploaded finishes parsing
 * with status Completed.
 */
export default function KeepaUploadSuccessModal({ details, onClose }: Props) {
  const upcs = useCountUp(details?.upcCount ?? 0)
  const rows = useCountUp(details?.rowCount ?? 0)
  const closeButtonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!details) return
    closeButtonRef.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [details, onClose])

  if (!details) return null

  const size = formatBytes(details.fileSizeBytes)
  const fileMeta = [size, `Report date ${details.reportDate}`, `Finished ${details.completedAt}`]
    .filter(Boolean)
    .join(' · ')

  const node = (
    <div
      className="fixed inset-0 z-[80] flex overflow-y-auto bg-black/55 p-4 backdrop-blur-sm kus-fade"
      role="dialog"
      aria-modal="true"
      aria-labelledby="kus-title"
      aria-describedby="kus-desc"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="kus-pop relative m-auto w-full max-w-lg overflow-hidden rounded-3xl bg-white shadow-2xl ring-1 ring-black/5 dark:bg-slate-900 dark:ring-white/10">
        {/* Hero */}
        <div className="relative overflow-hidden bg-gradient-to-br from-[#a3d636] via-[#81B81D] to-emerald-600 px-6 pb-8 pt-9 text-center">
          <div className="pointer-events-none absolute -left-10 -top-10 h-40 w-40 rounded-full bg-white/20 blur-2xl" />
          <div className="pointer-events-none absolute -bottom-16 -right-8 h-48 w-48 rounded-full bg-yellow-200/25 blur-3xl" />

          <div className="kus-confetti pointer-events-none absolute inset-0" aria-hidden>
            {CONFETTI.map((piece, i) => (
              <span
                key={i}
                className="kus-piece absolute top-0 block"
                style={
                  {
                    left: `${piece.left}%`,
                    width: piece.size,
                    height: piece.round ? piece.size : piece.size * 1.6,
                    backgroundColor: piece.color,
                    borderRadius: piece.round ? '9999px' : '2px',
                    animationDelay: `${piece.delay}s`,
                    animationDuration: `${piece.duration}s`,
                    '--kus-drift': `${piece.drift}px`,
                  } as CSSProperties
                }
              />
            ))}
          </div>

          <div className="relative mx-auto flex h-24 w-24 items-center justify-center">
            <span className="kus-ring absolute inset-0 rounded-full bg-white/40" />
            <span className="kus-ring kus-ring-late absolute inset-0 rounded-full bg-white/30" />
            <div className="kus-badge relative flex h-24 w-24 items-center justify-center rounded-full bg-white shadow-xl">
              <svg viewBox="0 0 52 52" className="h-14 w-14" aria-hidden>
                <circle cx="26" cy="26" r="24" fill="none" stroke="#81B81D" strokeOpacity="0.18" strokeWidth="4" />
                <circle
                  className="kus-circle"
                  cx="26"
                  cy="26"
                  r="24"
                  fill="none"
                  stroke="#81B81D"
                  strokeWidth="4"
                  strokeLinecap="round"
                />
                <path
                  className="kus-check"
                  d="M15 27.5l7.5 7.5L38 19"
                  fill="none"
                  stroke="#4d7c0f"
                  strokeWidth="5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
            <svg viewBox="0 0 24 24" className="kus-sparkle absolute -right-3 -top-1 h-6 w-6 text-yellow-200" aria-hidden>
              <path fill="currentColor" d="M12 0l2.6 8.4L24 12l-9.4 3.6L12 24l-2.6-8.4L0 12l9.4-3.6z" />
            </svg>
            <svg
              viewBox="0 0 24 24"
              className="kus-sparkle kus-sparkle-late absolute -left-4 bottom-1 h-4 w-4 text-white"
              aria-hidden
            >
              <path fill="currentColor" d="M12 0l2.6 8.4L24 12l-9.4 3.6L12 24l-2.6-8.4L0 12l9.4-3.6z" />
            </svg>
          </div>

          <p className="kus-rise relative mt-5 text-lg font-bold text-white/95 drop-shadow-sm">
            {uploaderGreeting(details.uploaderName)}
          </p>
          <h2 id="kus-title" className="kus-rise relative mt-0.5 text-2xl font-extrabold tracking-tight text-white drop-shadow-sm">
            Woohoo! Keepa report uploaded
          </h2>
          <p id="kus-desc" className="kus-rise kus-rise-2 relative mt-1.5 text-sm font-medium text-white/90">
            No column issues found. Every column lined up perfectly.
          </p>
          <span className="kus-rise kus-rise-3 relative mt-4 inline-flex items-center gap-1.5 rounded-full bg-white/20 px-3 py-1 text-xs font-semibold text-white ring-1 ring-white/40">
            <span className="h-2 w-2 rounded-full bg-white kus-blink" />
            {details.vendor} · Ready for the Daily Run
          </span>
        </div>

        {/* Details */}
        <div className="space-y-4 px-6 pb-6 pt-5">
          <div className="grid grid-cols-3 gap-3">
            <div className="kus-rise kus-rise-2 rounded-2xl bg-lime-50 p-3 text-center ring-1 ring-lime-200 dark:bg-lime-500/10 dark:ring-lime-500/30">
              <div className="text-2xl font-extrabold text-[#4d7c0f] dark:text-lime-300">{upcs.toLocaleString()}</div>
              <div className="mt-0.5 text-[11px] font-semibold uppercase tracking-wide text-lime-800/80 dark:text-lime-200/80">
                UPCs ready
              </div>
            </div>
            <div className="kus-rise kus-rise-3 rounded-2xl bg-emerald-50 p-3 text-center ring-1 ring-emerald-200 dark:bg-emerald-500/10 dark:ring-emerald-500/30">
              <div className="text-2xl font-extrabold text-emerald-700 dark:text-emerald-300">
                {details.rowCount != null ? rows.toLocaleString() : '—'}
              </div>
              <div className="mt-0.5 text-[11px] font-semibold uppercase tracking-wide text-emerald-800/80 dark:text-emerald-200/80">
                Rows parsed
              </div>
            </div>
            <div className="kus-rise kus-rise-4 rounded-2xl bg-sky-50 p-3 text-center ring-1 ring-sky-200 dark:bg-sky-500/10 dark:ring-sky-500/30">
              <div className="text-2xl font-extrabold text-sky-700 dark:text-sky-300">
                {formatSeconds(details.processedSeconds)}
              </div>
              <div className="mt-0.5 text-[11px] font-semibold uppercase tracking-wide text-sky-800/80 dark:text-sky-200/80">
                Done in
              </div>
            </div>
          </div>

          <div className="kus-rise kus-rise-4 flex items-center gap-3 rounded-2xl border border-gray-200 bg-gray-50 p-3 dark:border-slate-700 dark:bg-slate-800/60">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-500 to-[#81B81D] text-white shadow">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="h-6 w-6" aria-hidden>
                <path strokeLinecap="round" strokeLinejoin="round" d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8l-5-5z" />
                <path strokeLinecap="round" strokeLinejoin="round" d="M14 3v5h5M9 13h6M9 17h6" />
              </svg>
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-gray-900 dark:text-content-primary" title={details.filename}>
                {details.filename}
              </p>
              <p className="mt-0.5 text-xs text-gray-500 dark:text-content-muted">{fileMeta}</p>
              <p className="mt-1.5 flex items-center gap-1.5 text-xs text-gray-600 dark:text-gray-300">
                <span
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-lime-400 to-[#4d7c0f] text-[10px] font-bold text-white"
                  aria-hidden
                >
                  {uploaderInitials(details.uploaderName)}
                </span>
                <span className="truncate">
                  Uploaded by{' '}
                  <span className="font-semibold text-gray-900 dark:text-content-primary">{details.uploaderName}</span>
                </span>
              </p>
            </div>
          </div>

          <div className="kus-rise kus-rise-5">
            <p className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-gray-500 dark:text-content-muted">
              <CheckIcon className="h-4 w-4 text-[#81B81D]" />
              Column check passed
            </p>
            <div className="flex flex-wrap gap-1.5">
              {KEEPA_COLUMNS.map((col) => (
                <span
                  key={col.label}
                  title={col.header}
                  className="inline-flex items-center gap-1 rounded-full bg-white px-2.5 py-1 text-xs font-medium text-gray-700 ring-1 ring-lime-300 dark:bg-slate-800 dark:text-gray-200 dark:ring-lime-500/40"
                >
                  <CheckIcon className="h-3.5 w-3.5 text-[#81B81D]" />
                  {col.label}
                </span>
              ))}
            </div>
          </div>

          <p className="kus-rise kus-rise-5 text-center text-xs text-gray-500 dark:text-content-muted">
            You&apos;re all set! The scheduled run will use this file, or queue an Express run anytime.
          </p>

          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            className="kus-rise kus-rise-5 w-full rounded-xl bg-gradient-to-r from-[#81B81D] to-emerald-600 px-4 py-3 text-sm font-bold text-white shadow-lg shadow-lime-600/25 transition hover:brightness-110 focus:outline-none focus-visible:ring-4 focus-visible:ring-lime-300 active:scale-[0.99]"
          >
            Awesome, let&apos;s go!
          </button>
        </div>
      </div>

      <style>{`
        @keyframes kus-fade-in { from { opacity: 0 } to { opacity: 1 } }
        @keyframes kus-pop-in {
          0% { opacity: 0; transform: translateY(24px) scale(0.92); }
          60% { opacity: 1; transform: translateY(-4px) scale(1.02); }
          100% { opacity: 1; transform: translateY(0) scale(1); }
        }
        @keyframes kus-rise-in {
          from { opacity: 0; transform: translateY(10px); }
          to { opacity: 1; transform: translateY(0); }
        }
        @keyframes kus-badge-in {
          0% { transform: scale(0.3) rotate(-20deg); }
          70% { transform: scale(1.12) rotate(4deg); }
          100% { transform: scale(1) rotate(0); }
        }
        @keyframes kus-draw { to { stroke-dashoffset: 0; } }
        @keyframes kus-ring-out {
          0% { transform: scale(1); opacity: 0.7; }
          100% { transform: scale(1.9); opacity: 0; }
        }
        @keyframes kus-fall {
          0% { transform: translate3d(0, -20px, 0) rotate(0deg); opacity: 1; }
          100% { transform: translate3d(var(--kus-drift), 260px, 0) rotate(540deg); opacity: 0; }
        }
        @keyframes kus-twinkle {
          0%, 100% { transform: scale(0.6) rotate(0deg); opacity: 0.4; }
          50% { transform: scale(1.15) rotate(45deg); opacity: 1; }
        }
        @keyframes kus-blink-dot { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }

        .kus-fade { animation: kus-fade-in 0.2s ease-out both; }
        .kus-pop { animation: kus-pop-in 0.55s cubic-bezier(0.2, 0.9, 0.3, 1.2) both; }
        .kus-rise { animation: kus-rise-in 0.45s ease-out both; animation-delay: 0.25s; }
        .kus-rise-2 { animation-delay: 0.35s; }
        .kus-rise-3 { animation-delay: 0.45s; }
        .kus-rise-4 { animation-delay: 0.55s; }
        .kus-rise-5 { animation-delay: 0.65s; }
        .kus-badge { animation: kus-badge-in 0.6s cubic-bezier(0.2, 0.9, 0.3, 1.3) 0.1s both; }
        .kus-circle {
          stroke-dasharray: 151;
          stroke-dashoffset: 151;
          transform: rotate(-90deg);
          transform-origin: center;
          animation: kus-draw 0.6s ease-out 0.3s forwards;
        }
        .kus-check {
          stroke-dasharray: 40;
          stroke-dashoffset: 40;
          animation: kus-draw 0.4s ease-out 0.75s forwards;
        }
        .kus-ring { animation: kus-ring-out 1.6s ease-out 0.5s infinite; opacity: 0; }
        .kus-ring-late { animation-delay: 1.3s; }
        .kus-piece { animation-name: kus-fall; animation-timing-function: ease-in; animation-iteration-count: 2; animation-fill-mode: both; }
        .kus-sparkle { animation: kus-twinkle 1.6s ease-in-out infinite; }
        .kus-sparkle-late { animation-delay: 0.8s; }
        .kus-blink { animation: kus-blink-dot 1.4s ease-in-out infinite; }

        @media (prefers-reduced-motion: reduce) {
          .kus-fade, .kus-pop, .kus-rise, .kus-badge, .kus-ring, .kus-sparkle, .kus-blink { animation: none !important; }
          .kus-circle, .kus-check { animation: none !important; stroke-dashoffset: 0; }
          .kus-confetti { display: none; }
        }
      `}</style>
    </div>
  )

  return createPortal(node, document.body)
}
