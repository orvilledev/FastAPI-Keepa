const DAYS = [
  {
    name: 'Monday',
    weekday: 1,
    labelDay: 'Monday',
    shipDay: 'Wednesday',
  },
  {
    name: 'Tuesday',
    weekday: 2,
    labelDay: 'Tuesday',
    shipDay: 'Thursday',
  },
  {
    name: 'Wednesday',
    weekday: 3,
    labelDay: 'Wednesday',
    shipDay: 'Friday',
  },
  {
    name: 'Thursday',
    weekday: 4,
    labelDay: 'Thursday',
    shipDay: 'Monday',
  },
  {
    name: 'Friday',
    weekday: 5,
    labelDay: 'Friday',
    shipDay: 'Tuesday',
  },
  {
    name: 'Saturday',
    weekday: 6,
    text: 'NEVER SCHEDULE FOR SATURDAY',
    blocked: true,
  },
  {
    name: 'Sunday',
    weekday: 0,
    text: 'NEVER SCHEDULE FOR SUNDAY',
    blocked: true,
  },
] as const

const OKC_TIME_ZONE = 'America/Chicago'

const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
}

/** Weekday in Oklahoma City Central Time, including daylight saving. */
function okcWeekday(now = new Date()): number {
  const weekday = new Intl.DateTimeFormat('en-US', {
    timeZone: OKC_TIME_ZONE,
    weekday: 'short',
  }).format(now)
  return WEEKDAY_INDEX[weekday] ?? now.getDay()
}

const NOTES = [
  'Make sure to leave AT LEAST one business day for vendor to get freight ready',
  'Make sure to check email to see if vendor will be closed for holiday/s',
  'Make sure to choose cheapest option unless told otherwise',
] as const

export default function DnkWeeklySchedule() {
  const today = okcWeekday()

  return (
    <section aria-labelledby="dnk-weekly-schedule" className="border-t border-gray-200 pt-5">
      <div className="overflow-hidden rounded-xl border border-gray-200 bg-white">
        <h3
          id="dnk-weekly-schedule"
          className="border-b border-gray-200 bg-gray-50 px-3 py-2 text-center text-sm font-semibold tracking-wide text-gray-900"
        >
          Weekly
        </h3>

        <div className="grid grid-cols-2 gap-px bg-gray-200 sm:grid-cols-4">
          {DAYS.map((day) => {
            const isToday = day.weekday === today
            const blocked = 'blocked' in day && day.blocked
            return (
              <article
                key={day.name}
                aria-current={isToday ? 'date' : undefined}
                className={`flex min-h-[5.75rem] flex-col ${
                  day.weekday === 0 ? 'col-span-2' : ''
                } ${blocked ? 'bg-red-50' : isToday ? 'bg-slate-50' : 'bg-white'}`}
              >
                <h4
                  className={`px-2 py-1.5 text-center text-xs font-semibold ${
                    blocked
                      ? 'bg-red-100 text-red-800'
                      : isToday
                        ? 'bg-[#404040] text-white'
                        : 'bg-gray-50 text-gray-800'
                  }`}
                >
                  {day.name}
                </h4>
                <p
                  className={`px-2 py-2 text-left text-xs leading-4 ${
                    blocked ? 'font-semibold text-red-700' : 'text-gray-700'
                  }`}
                >
                  {'shipDay' in day ? (
                    <>
                      Freight is ready for labels on {day.labelDay}, Ship on{' '}
                      <strong className="font-bold underline">{day.shipDay}</strong> if cheapest
                    </>
                  ) : (
                    day.text
                  )}
                </p>
              </article>
            )
          })}
        </div>

        <div className="border-t border-gray-200 bg-white px-3 py-2.5">
          <h4 className="text-xs font-semibold text-gray-800">Notes</h4>
          <ol className="mt-1 list-decimal space-y-0.5 pl-4 text-xs leading-4 text-gray-700">
            {NOTES.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  )
}
