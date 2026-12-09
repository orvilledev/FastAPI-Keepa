import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  claimDailyTrivia,
  markDailyTriviaShown,
  shouldShowDailyTrivia,
} from '../../lib/dailyTrivia'
import { canAccessDailyTrivia } from '../../lib/dailyTriviaAccess'
import { useUser } from '../../contexts/UserContext'

export default function DailyTriviaModal() {
  const { authUser, authLoading, userInfo, userInfoLoading, isSuperadmin } = useUser()
  const [trivia, setTrivia] = useState<string | null>(null)
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    if (authLoading || userInfoLoading || !authUser) return
    const email = userInfo?.email || authUser.email || ''
    if (!canAccessDailyTrivia(email, isSuperadmin)) return
    if (!shouldShowDailyTrivia(email)) return
    const fact = claimDailyTrivia(email)
    if (!fact) return
    setTrivia(fact)
    markDailyTriviaShown(email)
    const show = window.setTimeout(() => setVisible(true), 40)
    return () => window.clearTimeout(show)
  }, [authUser, authLoading, userInfo?.email, userInfoLoading, isSuperadmin])

  const dismiss = () => {
    setVisible(false)
    window.setTimeout(() => setTrivia(null), 180)
  }

  if (!trivia) return null

  const node = (
    <div
      className={`fixed inset-0 z-[75] flex items-center justify-center p-4 transition-opacity duration-200 ${
        visible ? 'bg-slate-900/50 opacity-100 backdrop-blur-[2px]' : 'bg-slate-900/0 opacity-0'
      }`}
      role="dialog"
      aria-modal="true"
      aria-labelledby="daily-trivia-title"
      aria-describedby="daily-trivia-body"
      onClick={dismiss}
    >
      <div
        className={`relative w-full max-w-lg overflow-hidden rounded-[28px] border-2 border-[#7DD3C0] bg-gradient-to-br from-[#E8FFF8] via-white to-[#FFF4D6] shadow-[0_24px_60px_rgba(15,23,42,0.28)] transition-all duration-300 dark:border-teal-700/50 dark:from-slate-900 dark:via-slate-950 dark:to-slate-900 ${
          visible ? 'translate-y-0 scale-100 opacity-100' : 'translate-y-4 scale-95 opacity-0'
        }`}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="pointer-events-none absolute -left-8 top-8 h-28 w-28 rounded-full bg-[#5EEAD4]/40 blur-2xl" />
        <div className="pointer-events-none absolute -right-10 -top-8 h-32 w-32 rounded-full bg-[#FDE68A]/55 blur-2xl" />
        <div className="pointer-events-none absolute -bottom-8 right-10 h-24 w-36 rounded-full bg-[#FDA4AF]/35 blur-2xl" />

        <div className="relative px-5 pb-5 pt-6 sm:px-7 sm:pb-6 sm:pt-7">
          <div className="flex items-start gap-4">
            <div className="relative shrink-0">
              <div className="absolute inset-0 animate-pulse rounded-full bg-[#FDE68A]/80 blur-md" />
              <div className="relative overflow-hidden rounded-full border-4 border-white bg-[#FFF7CC] shadow-lg ring-4 ring-[#7DD3C0]/35 dark:border-slate-700">
                <img
                  src={`${import.meta.env.BASE_URL}trivia-teacher.jpg`}
                  alt=""
                  className="h-24 w-24 object-cover sm:h-28 sm:w-28"
                  draggable={false}
                />
              </div>
            </div>

            <div className="min-w-0 flex-1 pt-1">
              <h2
                id="daily-trivia-title"
                className="mt-1 text-[1.85rem] font-black leading-[1.05] tracking-tight text-[#0F766E] sm:text-4xl dark:text-teal-200"
              >
                Did you know…
              </h2>
            </div>
          </div>

          <div className="relative mt-5">
            <div className="absolute -top-2 left-10 h-4 w-4 rotate-45 border-l-2 border-t-2 border-[#99F6E4] bg-white dark:border-teal-700 dark:bg-slate-800" />
            <div
              id="daily-trivia-body"
              className="rounded-3xl border-2 border-[#99F6E4] bg-white/95 px-5 py-4 text-lg font-medium leading-relaxed text-slate-700 shadow-sm dark:border-teal-700 dark:bg-slate-800 dark:text-slate-100"
            >
              <span className="mr-2 inline-block -rotate-2 rounded-full bg-[#FDE68A] px-2.5 py-0.5 text-xs font-black uppercase tracking-wide text-[#854D0E]">
                Trivia time
              </span>
              {trivia}
            </div>
          </div>

          <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm font-semibold text-slate-500 dark:text-slate-300">
              Come back tomorrow for a new surprise!
            </p>
            <button
              type="button"
              onClick={dismiss}
              className="rounded-full bg-[#0F766E] px-5 py-2.5 text-sm font-black text-white shadow-md transition hover:-translate-y-0.5 hover:bg-[#0D9488] hover:shadow-lg active:translate-y-0"
            >
              Wow, thanks!
            </button>
          </div>
        </div>
      </div>
    </div>
  )

  return createPortal(node, document.body)
}
