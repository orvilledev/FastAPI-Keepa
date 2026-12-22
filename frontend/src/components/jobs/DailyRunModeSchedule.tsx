import { useCallback, useEffect, useRef, useState } from 'react'
import {
  schedulerApi,
  type DailyRunInputMode,
  type ModeScheduleDateOverride,
  type ModeScheduleExtraRun,
  type ModeScheduleRecipientRule,
  type ModeScheduleResponse,
  type ModeScheduleTimeRule,
} from '../../services/api'
import EmailRecipientsPicker from './EmailRecipientsPicker'

type VendorCode = 'dnk' | 'clk' | 'obz' | 'ref' | 'bor' | 'sff' | 'tev' | 'cha' | 'jfs'

interface DailyRunModeScheduleProps {
  vendor: VendorCode
  manualMode: DailyRunInputMode
  onScheduleChange?: (schedule: ModeScheduleResponse | null) => void
}

const MAX_EXTRA_RUNS_PER_DAY = 4

const WEEKDAYS = [
  { value: 'mon', label: 'Monday' },
  { value: 'tue', label: 'Tuesday' },
  { value: 'wed', label: 'Wednesday' },
  { value: 'thu', label: 'Thursday' },
  { value: 'fri', label: 'Friday' },
  { value: 'sat', label: 'Saturday' },
  { value: 'sun', label: 'Sunday' },
] as const

function modeLabel(mode: DailyRunInputMode | string | undefined) {
  return mode === 'uploaded' ? 'Import Mode' : 'API Mode'
}

function emptyRecipientRule(): ModeScheduleRecipientRule {
  return { custom: false, email_recipients: '', email_bcc_recipients: '' }
}

function emptyTimeRule(): ModeScheduleTimeRule {
  return { custom: false, hour: null, minute: null }
}

function weekdayTimesFrom(
  source?: Record<string, ModeScheduleTimeRule>,
): Record<string, ModeScheduleTimeRule> {
  return Object.fromEntries(
    WEEKDAYS.map((day) => {
      const rule = source?.[day.value]
      return [
        day.value,
        {
          custom: Boolean(rule?.custom),
          hour: typeof rule?.hour === 'number' ? rule.hour : null,
          minute: typeof rule?.minute === 'number' ? rule.minute : null,
        },
      ]
    }),
  )
}

function formatClock(hour: number | null | undefined, minute: number | null | undefined) {
  if (typeof hour !== 'number' || typeof minute !== 'number') return ''
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

function vendorClock(runTime?: string | null) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(runTime || '')
  if (!match) return { hour: 0, minute: 0, text: '00:00' }
  const hour = Number(match[1])
  const minute = Number(match[2])
  return { hour, minute, text: formatClock(hour, minute) }
}

function displayedWeekdayTime(
  rule: ModeScheduleTimeRule | undefined,
  runTime?: string | null,
) {
  if (rule?.custom && typeof rule.hour === 'number' && typeof rule.minute === 'number') {
    return formatClock(rule.hour, rule.minute)
  }
  return vendorClock(runTime).text
}

function emptyExtraRuns(): Record<string, ModeScheduleExtraRun[]> {
  return Object.fromEntries(WEEKDAYS.map((day) => [day.value, []]))
}

function extraRunsFrom(
  source?: Record<string, ModeScheduleExtraRun[]>,
): Record<string, ModeScheduleExtraRun[]> {
  return Object.fromEntries(
    WEEKDAYS.map((day) => {
      const items = Array.isArray(source?.[day.value]) ? source?.[day.value] || [] : []
      return [
        day.value,
        items
          .filter((item) => typeof item?.hour === 'number' && typeof item?.minute === 'number')
          .map((item) => ({
            hour: item.hour,
            minute: item.minute,
            mode: item.mode === 'uploaded' ? 'uploaded' : 'api',
            custom_recipients: Boolean(item.custom_recipients),
            email_recipients: item.email_recipients || '',
            email_bcc_recipients: item.email_bcc_recipients || '',
          })),
      ]
    }),
  )
}

function nextExtraClock(
  primary: string,
  existing: ModeScheduleExtraRun[],
): { hour: number; minute: number } {
  const match = /^(\d{1,2}):(\d{2})$/.exec(primary)
  const startHour = match ? Number(match[1]) : 0
  const minute = match ? Number(match[2]) : 0
  const used = new Set(existing.map((item) => formatClock(item.hour, item.minute)))
  used.add(primary)
  for (let offset = 1; offset <= 24; offset += 1) {
    const hour = (startHour + offset) % 24
    const text = formatClock(hour, minute)
    if (!used.has(text)) return { hour, minute }
  }
  return { hour: (startHour + 1) % 24, minute }
}

function weekdayRecipientsFrom(
  source?: Record<string, ModeScheduleRecipientRule>,
): Record<string, ModeScheduleRecipientRule> {
  return Object.fromEntries(
    WEEKDAYS.map((day) => {
      const rule = source?.[day.value]
      return [
        day.value,
        {
          custom: Boolean(rule?.custom),
          email_recipients: rule?.email_recipients || '',
          email_bcc_recipients: rule?.email_bcc_recipients || '',
        },
      ]
    }),
  )
}

function recipientCount(to?: string, bcc?: string) {
  const emails = new Set(
    `${to || ''},${bcc || ''}`
      .split(',')
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean),
  )
  return emails.size
}

function RecipientEditor({
  custom,
  to,
  bcc,
  defaultTo,
  defaultBcc,
  disabled,
  open,
  onToggleOpen,
  onCustomChange,
  onRecipientsChange,
  label,
  fallbackLabel,
}: {
  custom: boolean
  to: string
  bcc: string
  defaultTo: string
  defaultBcc: string
  disabled?: boolean
  open: boolean
  onToggleOpen: () => void
  onCustomChange: (custom: boolean) => void
  onRecipientsChange: (next: { to: string; bcc: string }) => void
  label: string
  fallbackLabel: string
}) {
  const count = recipientCount(custom ? to : defaultTo, custom ? bcc : defaultBcc)
  return (
    <div className="mt-2">
      <button
        type="button"
        onClick={onToggleOpen}
        aria-expanded={open}
        className="text-xs font-medium text-gray-700 underline-offset-2 hover:underline"
      >
        {open ? 'Hide recipients' : 'Email recipients'}
        {' · '}
        {custom ? `Custom (${count})` : `${fallbackLabel} (${count})`}
      </button>
      {open && (
        <div className="mt-2 space-y-2 rounded-md border border-gray-200 bg-gray-50 p-3">
          <label className="inline-flex items-center gap-2 text-xs font-medium text-gray-800">
            <input
              type="checkbox"
              checked={custom}
              disabled={disabled}
              onChange={(event) => onCustomChange(event.target.checked)}
              className="h-4 w-4 rounded border-gray-300"
            />
            Customize email recipients for {label}
          </label>
          {custom ? (
            <>
              <EmailRecipientsPicker
                value={to}
                bccValue={bcc}
                onChange={(value) => onRecipientsChange({ to: value, bcc })}
                onBccChange={(value) => onRecipientsChange({ to, bcc: value })}
                onRecipientsChange={onRecipientsChange}
                disabled={disabled}
                emptyMeansNoRecipients
                allowVendorBcc
              />
              <p className="text-xs text-gray-500">
                Leaving this selection empty sends no email for this recurring Daily Run.
              </p>
            </>
          ) : (
            <p className="text-xs text-gray-600">
              This run uses {fallbackLabel.toLowerCase()}.
              {recipientCount(defaultTo, defaultBcc) === 0
                ? ' No recipients are selected there.'
                : ` ${[defaultTo, defaultBcc].filter(Boolean).join(', ')}`}
            </p>
          )}
        </div>
      )}
    </div>
  )
}

function weekdayModesFrom(manualMode: DailyRunInputMode): Record<string, DailyRunInputMode> {
  return Object.fromEntries(WEEKDAYS.map((day) => [day.value, manualMode]))
}

const MODE_OPTIONS: Array<{ value: DailyRunInputMode; label: string }> = [
  { value: 'api', label: 'API Mode' },
  { value: 'uploaded', label: 'Import Mode' },
]

function modeColorClasses(mode: DailyRunInputMode | string | undefined, strong = false) {
  if (mode === 'uploaded') {
    return strong
      ? 'border-[#81B81D] bg-[#81B81D] text-white'
      : 'border-[#81B81D]/70 bg-[#81B81D]/20 text-[#36510a]'
  }
  return strong
    ? 'border-[#F97316] bg-[#F97316] text-white'
    : 'border-[#F97316]/80 bg-[#F97316]/20 text-[#9A3412]'
}

interface ModeSelectProps {
  value: DailyRunInputMode
  onChange: (mode: DailyRunInputMode) => void
  disabled?: boolean
  label: string
}

function ModeSelect({ value, onChange, disabled, label }: ModeSelectProps) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const closeOnOutside = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', closeOnOutside)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('mousedown', closeOnOutside)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [open])

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        disabled={disabled}
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={`inline-flex min-w-[8.5rem] items-center justify-between gap-2 rounded-md border px-2 py-1 text-sm font-semibold disabled:opacity-50 ${modeColorClasses(value)}`}
      >
        <span>{modeLabel(value)}</span>
        <svg xmlns="http://www.w3.org/2000/svg" className="h-3.5 w-3.5" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
          <path fillRule="evenodd" d="M5.23 7.21a.75.75 0 011.06.02L10 11.17l3.71-3.94a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z" clipRule="evenodd" />
        </svg>
      </button>
      {open && (
        <div
          role="listbox"
          aria-label={label}
          className="absolute right-0 z-30 mt-1 min-w-[8.5rem] space-y-1 rounded-md border border-gray-200 bg-white p-1 shadow-lg"
        >
          {MODE_OPTIONS.map((option) => {
            const selected = option.value === value
            return (
              <button
                key={option.value}
                type="button"
                role="option"
                aria-selected={selected}
                onClick={() => {
                  onChange(option.value)
                  setOpen(false)
                }}
                className={`block w-full rounded border px-2 py-1.5 text-left text-sm font-semibold ${modeColorClasses(option.value, selected)}`}
              >
                {option.label}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

export default function DailyRunModeSchedule({
  vendor,
  manualMode,
  onScheduleChange,
}: DailyRunModeScheduleProps) {
  const [saved, setSaved] = useState<ModeScheduleResponse | null>(null)
  const [enabled, setEnabled] = useState(false)
  const [weekdayModes, setWeekdayModes] = useState<Record<string, DailyRunInputMode>>(
    () => weekdayModesFrom(manualMode),
  )
  const [overrides, setOverrides] = useState<ModeScheduleDateOverride[]>([])
  const [weekdayRecipients, setWeekdayRecipients] = useState<Record<string, ModeScheduleRecipientRule>>(
    () => weekdayRecipientsFrom(),
  )
  const [weekdayTimes, setWeekdayTimes] = useState<Record<string, ModeScheduleTimeRule>>(
    () => weekdayTimesFrom(),
  )
  const [weekdayExtraRuns, setWeekdayExtraRuns] = useState<Record<string, ModeScheduleExtraRun[]>>(
    () => emptyExtraRuns(),
  )
  const [openRecipients, setOpenRecipients] = useState<Record<string, boolean>>({})
  const [newDate, setNewDate] = useState('')
  const [newMode, setNewMode] = useState<DailyRunInputMode>('api')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  const applySchedule = useCallback(
    (schedule: ModeScheduleResponse) => {
      setSaved(schedule)
      setEnabled(Boolean(schedule.enabled))
      setWeekdayModes({ ...weekdayModesFrom(manualMode), ...(schedule.weekday_modes || {}) })
      setOverrides(
        (schedule.date_overrides || []).map((item) => ({
          ...item,
          custom_recipients: Boolean(item.custom_recipients),
          email_recipients: item.email_recipients || '',
          email_bcc_recipients: item.email_bcc_recipients || '',
        })),
      )
      setWeekdayRecipients(weekdayRecipientsFrom(schedule.weekday_recipients))
      setWeekdayTimes(weekdayTimesFrom(schedule.weekday_times))
      setWeekdayExtraRuns(extraRunsFrom(schedule.weekday_extra_runs))
      onScheduleChange?.(schedule)
    },
    [manualMode, onScheduleChange],
  )

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    setSuccess('')
    schedulerApi
      .getModeSchedule(vendor)
      .then((schedule) => {
        if (!cancelled) applySchedule(schedule)
      })
      .catch((err: any) => {
        if (cancelled) return
        setError(err?.response?.data?.detail || 'Could not load the automatic mode schedule.')
        onScheduleChange?.(null)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
    // Reload when the vendor changes. Manual mode only seeds unsaved weekday defaults.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vendor])

  const addOverride = () => {
    setError('')
    if (!newDate) {
      setError('Choose a date for the override.')
      return
    }
    if (overrides.some((item) => item.date === newDate)) {
      setError(`${newDate} already has an override. Remove it before adding it again.`)
      return
    }
    if (overrides.length >= 60) {
      setError('You can add up to 60 date overrides.')
      return
    }
    setOverrides((current) =>
      [
        ...current,
        {
          date: newDate,
          mode: newMode,
          custom_recipients: false,
          email_recipients: '',
          email_bcc_recipients: '',
        },
      ].sort((a, b) => a.date.localeCompare(b.date)),
    )
    setNewDate('')
  }

  const save = async () => {
    setSaving(true)
    setError('')
    setSuccess('')
    try {
      for (const day of WEEKDAYS) {
        const extras = weekdayExtraRuns[day.value] || []
        const primary = displayedWeekdayTime(weekdayTimes[day.value], saved?.run_time)
        const seen = new Set<string>()
        for (const extra of extras) {
          const extraTime = formatClock(extra.hour, extra.minute)
          if (extraTime === primary) {
            setError(`${day.label} extra run ${extraTime} matches that weekday's first run time.`)
            setSaving(false)
            return
          }
          if (seen.has(extraTime)) {
            setError(`${day.label} already has an extra run at ${extraTime}.`)
            setSaving(false)
            return
          }
          seen.add(extraTime)
        }
      }
      const result = await schedulerApi.updateModeSchedule(
        {
          enabled,
          weekday_modes: weekdayModes,
          date_overrides: overrides.map((item) => ({
            date: item.date,
            mode: item.mode,
            custom_recipients: Boolean(item.custom_recipients),
            email_recipients: item.email_recipients || '',
            email_bcc_recipients: item.email_bcc_recipients || '',
          })),
          weekday_recipients: weekdayRecipients,
          weekday_times: weekdayTimes,
          weekday_extra_runs: weekdayExtraRuns,
        },
        vendor,
      )
      applySchedule(result)
      setSuccess(
        result.enabled
          ? `${vendor.toUpperCase()} automatic mode schedule saved and turned on.`
          : `${vendor.toUpperCase()} automatic mode schedule saved and turned off. Scheduled runs use the manual mode. Custom weekday times and recipients still apply to the recurring Daily Run.`,
      )
    } catch (err: any) {
      const detail = err?.response?.data?.detail
      setError(typeof detail === 'string' ? detail : 'Could not save the automatic mode schedule.')
    } finally {
      setSaving(false)
    }
  }

  const applyWeekdayExample = () => {
    setWeekdayModes({
      mon: 'uploaded',
      tue: 'uploaded',
      wed: 'uploaded',
      thu: 'uploaded',
      fri: 'uploaded',
      sat: 'api',
      sun: 'api',
    })
  }

  return (
    <div className="card space-y-5 border border-[#81B81D]/40 p-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-xl font-semibold text-gray-900">Automatic Mode Schedule</h2>
          <p className="mt-1 text-sm text-gray-600">
            Choose API Mode or Import Mode for each weekday of the {vendor.toUpperCase()} recurring
            scheduled Daily Run. Each weekday can also use its own run time in the vendor timezone,
            and can add extra runs later the same day. A weekday left on the vendor time follows
            Scheduler Settings.
          </p>
          <p className="mt-1 text-sm text-gray-600">
            This leaves the manual Input Mode toggle unchanged. Trigger Import Run Now keeps its
            current behavior.
          </p>
          <p className="mt-1 text-sm text-gray-600">
            Email recipients can be customized for each weekday and for each specific date. These
            recipient choices apply to the recurring scheduled Daily Run.
          </p>
        </div>
        <label className="inline-flex shrink-0 items-center gap-2 text-sm font-medium text-gray-800">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(event) => setEnabled(event.target.checked)}
            disabled={loading || saving}
            className="h-4 w-4 rounded border-gray-300"
          />
          Use automatic mode schedule
        </label>
      </div>

      {loading ? (
        <p className="text-sm text-gray-500">Loading automatic mode schedule...</p>
      ) : (
        <>
          {saved && !saved.storage_ready && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              Automatic mode schedule storage is not set up yet. Run{' '}
              <code>backend/database/migrations/create_daily_run_mode_schedules.sql</code> in
              Supabase. Until then, scheduled runs keep using the manual mode.
            </div>
          )}

          {saved?.enabled && (
            <div className="rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm text-gray-700">
              <p>
                Manual Input Mode:{' '}
                <span className={`rounded border px-2 py-0.5 font-semibold ${modeColorClasses(saved.manual_input_mode)}`}>{modeLabel(saved.manual_input_mode)}</span>
              </p>
              <p>
                Next scheduled Daily Run
                {saved.next_run_local ? ` (${saved.next_run_local})` : ` on ${saved.next_run_date}`}
                : <span className={`rounded border px-2 py-0.5 font-semibold ${modeColorClasses(saved.next_run_mode)}`}>{modeLabel(saved.next_run_mode)}</span>
              </p>
            </div>
          )}

          <div>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-3">
                <h3 className="text-sm font-semibold text-gray-800">Mode by weekday</h3>
                <span className="inline-flex items-center gap-3 text-xs font-medium">
                  <span className={`rounded border px-2 py-0.5 ${modeColorClasses('api')}`}>API Mode</span>
                  <span className={`rounded border px-2 py-0.5 ${modeColorClasses('uploaded')}`}>Import Mode</span>
                </span>
              </div>
              <button
                type="button"
                onClick={applyWeekdayExample}
                disabled={saving}
                className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
              >
                Mon–Fri Import Mode, Sat–Sun API Mode
              </button>
            </div>
            <p className="mb-2 text-xs text-gray-500">
              Each weekday can use its own run time and email recipients for the recurring Daily Run
              {saved?.timezone ? ` (${saved.timezone})` : ''}. A weekday without a custom time uses the
              vendor time{saved?.run_time ? ` ${saved.run_time}` : ''} from Scheduler Settings. A weekday
              without custom recipients uses the vendor's saved recipients. Custom times and recipients
              apply even when automatic mode switching is off. Extra runs keep their own times and
              recipients. Extra-run mode is used when automatic mode switching is on.
              {saved?.run_mode === 'every_other_day'
                ? ' Every other day keeps the vendor time from Scheduler Settings and does not use extra weekday runs.'
                : ''}
            </p>
            <div className="grid grid-cols-1 gap-2 lg:grid-cols-2">
              {WEEKDAYS.map((day) => {
                const rule = weekdayRecipients[day.value] || emptyRecipientRule()
                const timeRule = weekdayTimes[day.value] || emptyTimeRule()
                const timeValue = displayedWeekdayTime(timeRule, saved?.run_time)
                const timesApply = saved?.run_mode !== 'every_other_day'
                const openKey = `weekday-${day.value}`
                return (
                  <div key={day.value} className="rounded-lg border border-gray-200 px-3 py-2 text-sm">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-gray-800">
                        {day.label}
                      </span>
                      <div className="flex items-center gap-2">
                        <label className="flex items-center gap-1 text-xs text-gray-600">
                          <span className="sr-only">{day.label} run time</span>
                          <input
                            type="time"
                            value={timeValue}
                            disabled={saving || !timesApply}
                            aria-label={`${day.label} run time`}
                            onChange={(event) => {
                              const [hourText, minuteText] = event.target.value.split(':')
                              const hour = Number(hourText)
                              const minute = Number(minuteText)
                              if (!Number.isInteger(hour) || !Number.isInteger(minute)) return
                              const vendor = vendorClock(saved?.run_time)
                              const custom = hour !== vendor.hour || minute !== vendor.minute
                              setWeekdayTimes((current) => ({
                                ...current,
                                [day.value]: custom
                                  ? { custom: true, hour, minute }
                                  : emptyTimeRule(),
                              }))
                            }}
                            className="rounded-md border border-gray-300 px-2 py-1 text-sm text-gray-800 disabled:opacity-50"
                          />
                        </label>
                      <ModeSelect
                        value={weekdayModes[day.value] || 'api'}
                        onChange={(mode) =>
                          setWeekdayModes((current) => ({
                            ...current,
                            [day.value]: mode,
                          }))
                        }
                        disabled={saving}
                        label={`${day.label} mode`}
                      />
                      </div>
                    </div>
                    <RecipientEditor
                      custom={rule.custom}
                      to={rule.email_recipients}
                      bcc={rule.email_bcc_recipients}
                      defaultTo={saved?.default_email_recipients || ''}
                      defaultBcc={saved?.default_email_bcc_recipients || ''}
                      disabled={saving}
                      open={Boolean(openRecipients[openKey])}
                      onToggleOpen={() =>
                        setOpenRecipients((current) => ({ ...current, [openKey]: !current[openKey] }))
                      }
                      onCustomChange={(custom) =>
                        setWeekdayRecipients((current) => {
                          const previous = current[day.value] || emptyRecipientRule()
                          const hasSelection = Boolean(previous.email_recipients || previous.email_bcc_recipients)
                          return {
                            ...current,
                            [day.value]: {
                              ...previous,
                              custom,
                              email_recipients:
                                custom && !hasSelection
                                  ? saved?.default_email_recipients || ''
                                  : previous.email_recipients,
                              email_bcc_recipients:
                                custom && !hasSelection
                                  ? saved?.default_email_bcc_recipients || ''
                                  : previous.email_bcc_recipients,
                            },
                          }
                        })
                      }
                      onRecipientsChange={(next) =>
                        setWeekdayRecipients((current) => ({
                          ...current,
                          [day.value]: {
                            ...(current[day.value] || emptyRecipientRule()),
                            custom: true,
                            email_recipients: next.to,
                            email_bcc_recipients: next.bcc,
                          },
                        }))
                      }
                      label={day.label}
                      fallbackLabel="Vendor recipients"
                    />
                    {timesApply && (
                      <div className="mt-3 space-y-2 border-t border-gray-100 pt-2">
                        {(weekdayExtraRuns[day.value] || []).map((extra, extraIndex) => {
                          const extraKey = `extra-${day.value}-${extraIndex}`
                          const extraTime = formatClock(extra.hour, extra.minute)
                          const weekdayRule = weekdayRecipients[day.value] || emptyRecipientRule()
                          const fallbackCustom = weekdayRule.custom
                          return (
                            <div
                              key={extraKey}
                              className="rounded-md border border-gray-200 bg-gray-50 px-2 py-2"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="text-xs font-medium text-gray-700">
                                  Extra run {extraIndex + 1}
                                </span>
                                <div className="flex items-center gap-2">
                                  <input
                                    type="time"
                                    value={extraTime}
                                    disabled={saving}
                                    aria-label={`${day.label} extra run ${extraIndex + 1} time`}
                                    onChange={(event) => {
                                      const [hourText, minuteText] = event.target.value.split(':')
                                      const hour = Number(hourText)
                                      const minute = Number(minuteText)
                                      if (!Number.isInteger(hour) || !Number.isInteger(minute)) return
                                      setWeekdayExtraRuns((current) => ({
                                        ...current,
                                        [day.value]: (current[day.value] || []).map((item, index) =>
                                          index === extraIndex ? { ...item, hour, minute } : item,
                                        ),
                                      }))
                                    }}
                                    className="rounded-md border border-gray-300 px-2 py-1 text-sm text-gray-800 disabled:opacity-50"
                                  />
                                  <ModeSelect
                                    value={extra.mode}
                                    onChange={(mode) =>
                                      setWeekdayExtraRuns((current) => ({
                                        ...current,
                                        [day.value]: (current[day.value] || []).map((item, index) =>
                                          index === extraIndex ? { ...item, mode } : item,
                                        ),
                                      }))
                                    }
                                    disabled={saving}
                                    label={`${day.label} extra run ${extraIndex + 1} mode`}
                                  />
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setWeekdayExtraRuns((current) => ({
                                        ...current,
                                        [day.value]: (current[day.value] || []).filter(
                                          (_item, index) => index !== extraIndex,
                                        ),
                                      }))
                                    }
                                    disabled={saving}
                                    className="rounded-md border border-red-200 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
                                  >
                                    Remove
                                  </button>
                                </div>
                              </div>
                              <RecipientEditor
                                custom={extra.custom_recipients}
                                to={extra.email_recipients}
                                bcc={extra.email_bcc_recipients}
                                defaultTo={
                                  fallbackCustom
                                    ? weekdayRule.email_recipients
                                    : saved?.default_email_recipients || ''
                                }
                                defaultBcc={
                                  fallbackCustom
                                    ? weekdayRule.email_bcc_recipients
                                    : saved?.default_email_bcc_recipients || ''
                                }
                                disabled={saving}
                                open={Boolean(openRecipients[extraKey])}
                                onToggleOpen={() =>
                                  setOpenRecipients((current) => ({
                                    ...current,
                                    [extraKey]: !current[extraKey],
                                  }))
                                }
                                onCustomChange={(custom) =>
                                  setWeekdayExtraRuns((current) => ({
                                    ...current,
                                    [day.value]: (current[day.value] || []).map((item, index) => {
                                      if (index !== extraIndex) return item
                                      const hasSelection = Boolean(
                                        item.email_recipients || item.email_bcc_recipients,
                                      )
                                      return {
                                        ...item,
                                        custom_recipients: custom,
                                        email_recipients:
                                          custom && !hasSelection
                                            ? fallbackCustom
                                              ? weekdayRule.email_recipients
                                              : saved?.default_email_recipients || ''
                                            : item.email_recipients,
                                        email_bcc_recipients:
                                          custom && !hasSelection
                                            ? fallbackCustom
                                              ? weekdayRule.email_bcc_recipients
                                              : saved?.default_email_bcc_recipients || ''
                                            : item.email_bcc_recipients,
                                      }
                                    }),
                                  }))
                                }
                                onRecipientsChange={(next) =>
                                  setWeekdayExtraRuns((current) => ({
                                    ...current,
                                    [day.value]: (current[day.value] || []).map((item, index) =>
                                      index === extraIndex
                                        ? {
                                            ...item,
                                            custom_recipients: true,
                                            email_recipients: next.to,
                                            email_bcc_recipients: next.bcc,
                                          }
                                        : item,
                                    ),
                                  }))
                                }
                                label={`${day.label} extra run ${extraTime}`}
                                fallbackLabel={
                                  fallbackCustom ? `${day.label} recipients` : 'Vendor recipients'
                                }
                              />
                            </div>
                          )
                        })}
                        <button
                          type="button"
                          disabled={
                            saving || (weekdayExtraRuns[day.value] || []).length >= MAX_EXTRA_RUNS_PER_DAY
                          }
                          onClick={() => {
                            const extras = weekdayExtraRuns[day.value] || []
                            if (extras.length >= MAX_EXTRA_RUNS_PER_DAY) {
                              setError(`${day.label} can have at most ${MAX_EXTRA_RUNS_PER_DAY} extra runs.`)
                              return
                            }
                            const clock = nextExtraClock(timeValue, extras)
                            setWeekdayExtraRuns((current) => ({
                              ...current,
                              [day.value]: [
                                ...(current[day.value] || []),
                                {
                                  hour: clock.hour,
                                  minute: clock.minute,
                                  mode: weekdayModes[day.value] || 'api',
                                  custom_recipients: false,
                                  email_recipients: '',
                                  email_bcc_recipients: '',
                                },
                              ],
                            }))
                          }}
                          className="rounded-md border border-gray-300 bg-white px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                        >
                          Add another run
                        </button>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>

          <div>
            <h3 className="text-sm font-semibold text-gray-800">Specific date overrides</h3>
            <p className="mt-1 text-xs text-gray-500">
              A date override applies only on that date and takes priority over the weekday mode
              and any extra-run mode. Custom recipients on a date take priority over weekday and
              extra-run recipients. Dates use the vendor timezone
              {saved?.timezone ? ` (${saved.timezone})` : ''}. A date override keeps that weekday's
              first run time and any extra-run times.
            </p>

            {overrides.length > 0 && (
              <ul className="mt-3 space-y-2">
                {overrides.map((item) => {
                  const openKey = `date-${item.date}`
                  const weekday = WEEKDAYS[(new Date(`${item.date}T00:00:00`).getDay() + 6) % 7]
                  const weekdayRule = weekdayRecipients[weekday.value] || emptyRecipientRule()
                  const fallbackCustom = weekdayRule.custom
                  return (
                    <li
                      key={item.date}
                      className="rounded-lg border border-gray-200 px-3 py-2 text-sm"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium text-gray-800">
                          {item.date}
                          <span className="ml-2 text-xs font-normal text-gray-500">
                            {weekday.label}
                            {` · ${displayedWeekdayTime(weekdayTimes[weekday.value], saved?.run_time)}`}
                            {(weekdayExtraRuns[weekday.value] || []).length > 0
                              ? ` · extra ${(weekdayExtraRuns[weekday.value] || [])
                                  .map((extra) => formatClock(extra.hour, extra.minute))
                                  .join(', ')}`
                              : ''}
                          </span>
                        </span>
                        <div className="flex items-center gap-2">
                          <ModeSelect
                            value={item.mode}
                            onChange={(mode) =>
                              setOverrides((current) =>
                                current.map((entry) =>
                                  entry.date === item.date ? { ...entry, mode } : entry,
                                ),
                              )
                            }
                            disabled={saving}
                            label={`Mode for ${item.date}`}
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setOverrides((current) => current.filter((entry) => entry.date !== item.date))
                            }
                            disabled={saving}
                            className="rounded-md border border-red-200 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
                          >
                            Remove
                          </button>
                        </div>
                      </div>
                      <RecipientEditor
                        custom={Boolean(item.custom_recipients)}
                        to={item.email_recipients || ''}
                        bcc={item.email_bcc_recipients || ''}
                        defaultTo={fallbackCustom ? weekdayRule.email_recipients : saved?.default_email_recipients || ''}
                        defaultBcc={fallbackCustom ? weekdayRule.email_bcc_recipients : saved?.default_email_bcc_recipients || ''}
                        disabled={saving}
                        open={Boolean(openRecipients[openKey])}
                        onToggleOpen={() =>
                          setOpenRecipients((current) => ({ ...current, [openKey]: !current[openKey] }))
                        }
                        onCustomChange={(custom) =>
                          setOverrides((current) =>
                            current.map((entry) => {
                              if (entry.date !== item.date) return entry
                              const hasSelection = Boolean(entry.email_recipients || entry.email_bcc_recipients)
                              return {
                                ...entry,
                                custom_recipients: custom,
                                email_recipients:
                                  custom && !hasSelection
                                    ? fallbackCustom
                                      ? weekdayRule.email_recipients
                                      : saved?.default_email_recipients || ''
                                    : entry.email_recipients || '',
                                email_bcc_recipients:
                                  custom && !hasSelection
                                    ? fallbackCustom
                                      ? weekdayRule.email_bcc_recipients
                                      : saved?.default_email_bcc_recipients || ''
                                    : entry.email_bcc_recipients || '',
                              }
                            }),
                          )
                        }
                        onRecipientsChange={(next) =>
                          setOverrides((current) =>
                            current.map((entry) =>
                              entry.date === item.date
                                ? {
                                    ...entry,
                                    custom_recipients: true,
                                    email_recipients: next.to,
                                    email_bcc_recipients: next.bcc,
                                  }
                                : entry,
                            ),
                          )
                        }
                        label={item.date}
                        fallbackLabel={fallbackCustom ? `${weekday.label} recipients` : 'Vendor recipients'}
                      />
                    </li>
                  )
                })}
              </ul>
            )}

            <div className="mt-3 flex flex-wrap items-end gap-2">
              <label className="text-sm text-gray-700">
                <span className="mb-1 block text-xs font-medium">Date</span>
                <input
                  type="date"
                  value={newDate}
                  onChange={(event) => setNewDate(event.target.value)}
                  disabled={saving}
                  className="rounded-md border border-gray-300 px-2 py-1.5 text-sm"
                />
              </label>
              <label className="text-sm text-gray-700">
                <span className="mb-1 block text-xs font-medium">Mode</span>
                <ModeSelect
                  value={newMode}
                  onChange={setNewMode}
                  disabled={saving}
                  label="Mode for new date override"
                />
              </label>
              <button
                type="button"
                onClick={addOverride}
                disabled={saving}
                className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
              >
                Add date override
              </button>
            </div>
          </div>

          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div>
          )}
          {success && (
            <div className="rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800">{success}</div>
          )}

          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving || (saved !== null && !saved.storage_ready)}
              className="rounded-lg bg-[#404040] px-4 py-2 text-sm font-medium text-white hover:bg-[#3B3B3B] disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Save Automatic Mode Schedule'}
            </button>
          </div>
        </>
      )}
    </div>
  )
}
