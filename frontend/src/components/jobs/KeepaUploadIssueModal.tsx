import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { describeKeepaUploadIssue, formatBytes, uploaderGreeting, uploaderInitials } from '../../lib/keepaUploadPopup'

export type KeepaUploadIssueDetails = {
  vendor: string
  filename: string
  fileSizeBytes: number | null
  /** `upload` = the file was not accepted; `parse` = accepted but processing failed. */
  stage: 'upload' | 'parse'
  message: string
  upcCount: number | null
  rowCount: number | null
  uploaderName: string
}

type Props = {
  details: KeepaUploadIssueDetails | null
  onClose: () => void
  onChooseAnotherFile: () => void
}

/**
 * Friendly explanation shown when a Keepa report the user just uploaded is
 * rejected or fails to parse.
 */
export default function KeepaUploadIssueModal({ details, onClose, onChooseAnotherFile }: Props) {
  const primaryButtonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!details) return
    primaryButtonRef.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [details, onClose])

  if (!details) return null

  const issue = describeKeepaUploadIssue(details.message)
  const size = formatBytes(details.fileSizeBytes)
  const fileMeta = [
    size,
    details.upcCount ? `${details.upcCount.toLocaleString()} UPCs found` : null,
    details.rowCount ? `${details.rowCount.toLocaleString()} rows read` : null,
  ]
    .filter(Boolean)
    .join(' · ')

  const node = (
    <div
      className="fixed inset-0 z-[80] flex overflow-y-auto bg-black/55 p-4 backdrop-blur-sm kui-fade"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="kui-title"
      aria-describedby="kui-desc"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="kui-pop relative m-auto w-full max-w-lg overflow-hidden rounded-3xl bg-white shadow-2xl ring-1 ring-black/5 dark:bg-slate-900 dark:ring-white/10">
        {/* Hero */}
        <div className="relative overflow-hidden bg-gradient-to-br from-rose-400 via-rose-500 to-orange-400 px-6 pb-7 pt-8 text-center">
          <div className="pointer-events-none absolute -left-12 -top-12 h-44 w-44 rounded-full bg-white/20 blur-2xl" />
          <div className="pointer-events-none absolute -bottom-16 -right-10 h-48 w-48 rounded-full bg-yellow-200/25 blur-3xl" />
          <span className="kui-bubble pointer-events-none absolute left-[12%] top-[62%] h-3 w-3 rounded-full bg-white/40" />
          <span className="kui-bubble kui-bubble-2 pointer-events-none absolute left-[80%] top-[30%] h-2 w-2 rounded-full bg-white/50" />
          <span className="kui-bubble kui-bubble-3 pointer-events-none absolute left-[70%] top-[72%] h-4 w-4 rounded-full bg-white/30" />

          <div className="relative mx-auto flex h-24 w-24 items-center justify-center">
            <span className="kui-ring absolute inset-0 rounded-full bg-white/35" />
            <div className="kui-badge relative flex h-24 w-24 items-center justify-center rounded-full bg-white shadow-xl">
              <svg viewBox="0 0 52 52" className="kui-wiggle h-14 w-14" aria-hidden>
                <path
                  d="M26 6 L48 44 H4 Z"
                  fill="#FFF1F2"
                  stroke="#F43F5E"
                  strokeWidth="3.5"
                  strokeLinejoin="round"
                />
                <path d="M26 20 V31" stroke="#E11D48" strokeWidth="4.5" strokeLinecap="round" />
                <circle cx="26" cy="38" r="2.8" fill="#E11D48" />
              </svg>
            </div>
          </div>

          <p className="kui-rise relative mt-5 text-lg font-bold text-white/95 drop-shadow-sm">
            {uploaderGreeting(details.uploaderName)}
          </p>
          <h2 id="kui-title" className="kui-rise relative mt-0.5 text-2xl font-extrabold tracking-tight text-white drop-shadow-sm">
            Oops! This report needs a fix
          </h2>
          <p id="kui-desc" className="kui-rise kui-rise-2 relative mt-1.5 text-sm font-medium text-white/90">
            {issue.title}. Don&apos;t worry, it&apos;s an easy one to sort out.
          </p>
          <span className="kui-rise kui-rise-3 relative mt-4 inline-flex items-center gap-1.5 rounded-full bg-white/20 px-3 py-1 text-xs font-semibold text-white ring-1 ring-white/40">
            {details.vendor} · {details.stage === 'upload' ? 'Upload not accepted' : 'Parse failed'}
          </span>
        </div>

        {/* Details */}
        <div className="space-y-4 px-6 pb-6 pt-5">
          <div className="kui-rise kui-rise-2 rounded-2xl bg-rose-50 p-4 ring-1 ring-rose-200 dark:bg-rose-500/10 dark:ring-rose-500/30">
            <p className="text-xs font-bold uppercase tracking-wide text-rose-700 dark:text-rose-300">What happened</p>
            <p className="mt-1 text-sm font-medium text-gray-800 dark:text-content-primary">{issue.explanation}</p>
          </div>

          <div className="kui-rise kui-rise-3">
            <p className="mb-2 text-xs font-bold uppercase tracking-wide text-gray-500 dark:text-content-muted">
              How to fix it
            </p>
            <ol className="space-y-2">
              {issue.steps.map((step, i) => (
                <li key={step} className="flex items-start gap-2.5">
                  <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-rose-400 to-orange-400 text-[11px] font-bold text-white">
                    {i + 1}
                  </span>
                  <span className="text-sm text-gray-700 dark:text-gray-200">{step}</span>
                </li>
              ))}
            </ol>
          </div>

          <div className="kui-rise kui-rise-4 flex items-center gap-3 rounded-2xl border border-gray-200 bg-gray-50 p-3 dark:border-slate-700 dark:bg-slate-800/60">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-orange-100 text-orange-600 dark:bg-orange-500/15 dark:text-orange-300">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="h-6 w-6" aria-hidden>
                <path strokeLinecap="round" strokeLinejoin="round" d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8l-5-5z" />
                <path strokeLinecap="round" strokeLinejoin="round" d="M14 3v5h5M12 11v4M12 18h.01" />
              </svg>
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-gray-900 dark:text-content-primary" title={details.filename}>
                {details.filename}
              </p>
              {fileMeta && <p className="mt-0.5 text-xs text-gray-500 dark:text-content-muted">{fileMeta}</p>}
              <p className="mt-1.5 flex items-center gap-1.5 text-xs text-gray-600 dark:text-gray-300">
                <span
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-rose-400 to-orange-400 text-[10px] font-bold text-white"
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

          <p className="kui-rise kui-rise-4 rounded-xl bg-orange-50 px-3 py-2 text-xs font-medium text-orange-800 ring-1 ring-orange-200 dark:bg-orange-500/10 dark:text-orange-200 dark:ring-orange-500/30">
            Heads up: upload a corrected file before the next scheduled {details.vendor} run so it has data to use.
          </p>

          <details className="kui-rise kui-rise-5 group rounded-xl border border-gray-200 px-3 py-2 dark:border-slate-700">
            <summary className="cursor-pointer select-none text-xs font-semibold text-gray-500 dark:text-content-muted">
              Technical details
            </summary>
            <p className="mt-2 whitespace-pre-wrap break-words text-xs text-gray-600 dark:text-gray-300">{details.message}</p>
          </details>

          <div className="kui-rise kui-rise-5 flex flex-col gap-2 sm:flex-row">
            <button
              ref={primaryButtonRef}
              type="button"
              onClick={onChooseAnotherFile}
              className="flex-1 rounded-xl bg-gradient-to-r from-rose-500 to-orange-400 px-4 py-3 text-sm font-bold text-white shadow-lg shadow-rose-500/25 transition hover:brightness-110 focus:outline-none focus-visible:ring-4 focus-visible:ring-rose-300 active:scale-[0.99]"
            >
              Choose another file
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-gray-300 bg-white px-4 py-3 text-sm font-semibold text-gray-700 transition hover:bg-gray-50 focus:outline-none focus-visible:ring-4 focus-visible:ring-gray-200 dark:border-slate-600 dark:bg-slate-800 dark:text-gray-200"
            >
              Close
            </button>
          </div>
        </div>
      </div>

      <style>{`
        @keyframes kui-fade-in { from { opacity: 0 } to { opacity: 1 } }
        @keyframes kui-pop-in {
          0% { opacity: 0; transform: translateY(24px) scale(0.94); }
          60% { opacity: 1; transform: translateY(-3px) scale(1.01); }
          100% { opacity: 1; transform: translateY(0) scale(1); }
        }
        @keyframes kui-rise-in {
          from { opacity: 0; transform: translateY(10px); }
          to { opacity: 1; transform: translateY(0); }
        }
        @keyframes kui-badge-in {
          0% { transform: scale(0.4); }
          70% { transform: scale(1.1); }
          100% { transform: scale(1); }
        }
        @keyframes kui-wiggle-anim {
          0%, 100% { transform: rotate(0deg); }
          15% { transform: rotate(-12deg); }
          30% { transform: rotate(10deg); }
          45% { transform: rotate(-8deg); }
          60% { transform: rotate(6deg); }
          75% { transform: rotate(-3deg); }
        }
        @keyframes kui-ring-out {
          0% { transform: scale(1); opacity: 0.6; }
          100% { transform: scale(1.8); opacity: 0; }
        }
        @keyframes kui-float {
          0%, 100% { transform: translateY(0); opacity: 0.5; }
          50% { transform: translateY(-14px); opacity: 1; }
        }

        .kui-fade { animation: kui-fade-in 0.2s ease-out both; }
        .kui-pop { animation: kui-pop-in 0.5s cubic-bezier(0.2, 0.9, 0.3, 1.2) both; }
        .kui-rise { animation: kui-rise-in 0.45s ease-out both; animation-delay: 0.25s; }
        .kui-rise-2 { animation-delay: 0.35s; }
        .kui-rise-3 { animation-delay: 0.45s; }
        .kui-rise-4 { animation-delay: 0.55s; }
        .kui-rise-5 { animation-delay: 0.65s; }
        .kui-badge { animation: kui-badge-in 0.5s cubic-bezier(0.2, 0.9, 0.3, 1.3) 0.1s both; }
        .kui-wiggle { transform-origin: 50% 80%; animation: kui-wiggle-anim 0.9s ease-in-out 0.55s 2 both; }
        .kui-ring { animation: kui-ring-out 1.8s ease-out 0.5s infinite; opacity: 0; }
        .kui-bubble { animation: kui-float 3.2s ease-in-out infinite; }
        .kui-bubble-2 { animation-delay: 0.9s; }
        .kui-bubble-3 { animation-delay: 1.7s; }

        @media (prefers-reduced-motion: reduce) {
          .kui-fade, .kui-pop, .kui-rise, .kui-badge, .kui-wiggle, .kui-ring, .kui-bubble { animation: none !important; }
        }
      `}</style>
    </div>
  )

  return createPortal(node, document.body)
}
