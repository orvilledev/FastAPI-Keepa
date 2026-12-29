import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { authApi, type ToolHealthSnapshot, type ToolHealthTool } from '../../services/api'
import { useUser } from '../../contexts/UserContext'
import { canAccessToolHealth } from '../../lib/toolHealthAccess'

const SECTION_ORDER = ['Keepa', 'Warehouse Tools', 'BC Tools', 'General']
const POLL_MS = 20_000

function formatAgo(iso: string | null | undefined): string {
  if (!iso) return '—'
  const ms = Date.now() - new Date(iso).getTime()
  if (Number.isNaN(ms) || ms < 0) return 'just now'
  const sec = Math.floor(ms / 1000)
  if (sec < 60) return `${sec}s ago`
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min}m ago`
  const hr = Math.floor(min / 60)
  if (hr < 48) return `${hr}h ago`
  return `${Math.floor(hr / 24)}d ago`
}

function personName(displayName: string | null | undefined, email: string | null | undefined): string {
  const raw = displayName?.trim() || email?.split('@')[0] || ''
  if (!raw) return 'Someone'
  return raw.charAt(0).toUpperCase() + raw.slice(1)
}

function batteryFillClass(status: string, percent: number): string {
  if (status === 'unknown' || percent <= 0) return 'bg-gray-300 dark:bg-slate-600'
  if (status === 'down' || percent < 40) return 'bg-red-500'
  if (status === 'degraded' || percent < 80) return 'bg-amber-400'
  return 'bg-[#81B81D]'
}

function healthTextClass(status: string): string {
  if (status === 'down') return 'text-red-700 dark:text-red-300'
  if (status === 'degraded') return 'text-amber-700 dark:text-amber-300'
  if (status === 'unknown') return 'text-gray-500 dark:text-slate-400'
  return 'text-[#3F7A12] dark:text-[#B6E36A]'
}

function cardBorderClass(status: string): string {
  if (status === 'down') return 'border-l-red-500'
  if (status === 'degraded') return 'border-l-amber-400'
  if (status === 'unknown') return 'border-l-gray-300 dark:border-l-slate-600'
  return 'border-l-[#81B81D]'
}

function HealthBattery({
  percent,
  status,
  label,
}: {
  percent: number
  status: string
  label: string
}) {
  const width = status === 'unknown' ? 0 : Math.max(0, Math.min(100, percent))
  return (
    <div className="flex items-center gap-2" title={`${label} · ${width}%`}>
      <div
        className={`relative h-6 w-14 shrink-0 rounded-md border-2 p-[2px] ${
          status === 'down'
            ? 'border-red-400 bg-red-50 dark:bg-red-950/40'
            : 'border-gray-400 bg-gray-100 dark:border-slate-500 dark:bg-slate-800'
        }`}
        role="meter"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={width}
        aria-label={`${label} health`}
      >
        <div
          className={`absolute -right-[5px] top-1/2 h-2.5 w-[5px] -translate-y-1/2 rounded-r-sm ${
            status === 'down' ? 'bg-red-400' : 'bg-gray-400 dark:bg-slate-500'
          }`}
          aria-hidden
        />
        <div className="h-full w-full overflow-hidden rounded-[3px] bg-gray-200 dark:bg-slate-700">
          <div
            className={`h-full ${batteryFillClass(status, percent)} transition-[width] duration-700 ease-out`}
            style={{ width: `${width}%` }}
          />
        </div>
      </div>
      <span className={`text-xs font-semibold ${healthTextClass(status)}`}>{label}</span>
    </div>
  )
}

function OccupancyDot({ active, idle }: { active: number; idle: number }) {
  if (active > 0) {
    return (
      <span className="relative flex h-2.5 w-2.5">
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
        <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-500" />
      </span>
    )
  }
  if (idle > 0) {
    return <span className="inline-flex h-2.5 w-2.5 rounded-full bg-amber-400" />
  }
  return <span className="inline-flex h-2.5 w-2.5 rounded-full border border-gray-300 dark:border-slate-500" />
}

function HeatStrip({ runs, errors }: { runs: number[]; errors: number[] }) {
  const max = Math.max(1, ...runs)
  return (
    <div className="flex h-4 items-end gap-[2px]" title="Runs over the last 24 hours">
      {runs.map((count, index) => {
        const failed = (errors[index] || 0) > 0
        const height = count === 0 ? 3 : 4 + Math.round((count / max) * 12)
        return (
          <span
            key={index}
            className={`w-1.5 rounded-sm ${
              failed ? 'bg-red-400' : count > 0 ? 'bg-[#81B81D]' : 'bg-gray-200 dark:bg-slate-700'
            }`}
            style={{ height }}
          />
        )
      })}
    </div>
  )
}

function TokenBattery({
  label,
  ok,
  tokens,
  bucketMax,
}: {
  label: string
  ok: boolean
  tokens: number | null
  bucketMax: number | null
}) {
  const max = Math.max(1, bucketMax || 300)
  const shown = ok && tokens != null ? Math.max(0, tokens) : 0
  const percent = ok ? Math.max(0, Math.min(100, Math.round((shown / max) * 100))) : 0
  const fill = !ok ? 'bg-gray-300' : percent <= 12 ? 'bg-red-500' : percent <= 35 ? 'bg-amber-400' : 'bg-[#81B81D]'
  return (
    <div className="rounded-lg border border-gray-200 bg-white px-3 py-2 dark:border-border dark:bg-surface">
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-gray-700 dark:text-content-secondary">{label}</span>
        <span className="font-mono text-xs tabular-nums text-gray-900 dark:text-slate-100">
          {ok && tokens != null ? tokens.toLocaleString() : 'offline'}
        </span>
      </div>
      <div className="relative h-5 w-full rounded-md border-2 border-gray-400 bg-gray-100 p-[2px] dark:border-slate-500 dark:bg-slate-800">
        <div className="absolute -right-[5px] top-1/2 h-2.5 w-[5px] -translate-y-1/2 rounded-r-sm bg-gray-400 dark:bg-slate-500" />
        <div className="h-full overflow-hidden rounded-[3px] bg-gray-200 dark:bg-slate-700">
          <div className={`h-full ${fill} transition-[width] duration-700 ease-out`} style={{ width: `${percent}%` }} />
        </div>
      </div>
    </div>
  )
}

function StatTile({
  icon,
  label,
  value,
  hint,
  tone = 'neutral',
}: {
  icon: ReactNode
  label: string
  value: string | number
  hint?: string
  tone?: 'neutral' | 'good' | 'warn' | 'bad'
}) {
  const toneClass =
    tone === 'good'
      ? 'border-[#81B81D]/40 bg-[#81B81D]/10'
      : tone === 'warn'
        ? 'border-amber-300 bg-amber-50 dark:border-amber-500/40 dark:bg-amber-500/10'
        : tone === 'bad'
          ? 'border-red-300 bg-red-50 dark:border-red-500/40 dark:bg-red-500/10'
          : 'border-gray-200 bg-gray-50 dark:border-border dark:bg-surface-muted'
  return (
    <div className={`rounded-xl border px-3 py-3 ${toneClass}`}>
      <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-gray-500 dark:text-content-muted">
        <span className="text-gray-600 dark:text-content-secondary">{icon}</span>
        {label}
      </div>
      <div className="mt-1 text-2xl font-bold tabular-nums text-gray-900 dark:text-slate-100">{value}</div>
      {hint && <p className="mt-0.5 text-xs text-gray-500 dark:text-content-muted">{hint}</p>}
    </div>
  )
}

const Icons = {
  pulse: (
    <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 12h3l2-5 4 10 2-5h7" />
    </svg>
  ),
  battery: (
    <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <rect x="3" y="8" width="16" height="8" rx="1.5" strokeWidth={2} />
      <path strokeWidth={2} d="M19 11h2v2h-2" />
    </svg>
  ),
  users: (
    <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
    </svg>
  ),
  alert: (
    <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v4m0 4h.01M10.3 4.3L2.8 18a2 2 0 001.7 3h15a2 2 0 001.7-3L13.7 4.3a2 2 0 00-3.4 0z" />
    </svg>
  ),
  globe: (
    <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <circle cx="12" cy="12" r="9" strokeWidth={2} />
      <path strokeWidth={2} d="M3 12h18M12 3a14 14 0 010 18M12 3a14 14 0 000 18" />
    </svg>
  ),
  monitor: (
    <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <rect x="3" y="5" width="18" height="12" rx="2" strokeWidth={2} />
      <path strokeWidth={2} d="M8 21h8M12 17v4" />
    </svg>
  ),
}

export default function ToolHealth() {
  const { isSuperadmin, userInfoLoading, userInfo, authUser } = useUser()
  const canViewToolHealth = canAccessToolHealth(userInfo?.email || authUser?.email, isSuperadmin)
  const [snapshot, setSnapshot] = useState<ToolHealthSnapshot | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)

  const load = async () => {
    try {
      setError('')
      setLoading(true)
      const data = await authApi.getToolHealth()
      setSnapshot(data)
    } catch (err: unknown) {
      const msg =
        err && typeof err === 'object' && 'response' in err
          ? (err as { response?: { data?: { detail?: string } } }).response?.data?.detail
          : undefined
      setError(typeof msg === 'string' ? msg : 'Failed to load tool health')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (userInfoLoading || !canViewToolHealth) return
    void load()
  }, [userInfoLoading, canViewToolHealth])

  useEffect(() => {
    if (!canViewToolHealth || userInfoLoading) return
    const timer = window.setInterval(() => void load(), POLL_MS)
    return () => window.clearInterval(timer)
  }, [canViewToolHealth, userInfoLoading])

  const grouped = useMemo(() => {
    const tools = snapshot?.tools || []
    return SECTION_ORDER.map((section) => ({
      section,
      tools: tools.filter((tool) => tool.section === section),
    })).filter((group) => group.tools.length > 0)
  }, [snapshot])

  const selected = snapshot?.tools.find((tool) => tool.id === selectedId) || null

  if (userInfoLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="text-gray-500">Loading…</div>
      </div>
    )
  }

  if (!canViewToolHealth) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="text-center">
          <div className="mb-4 text-4xl">🔒</div>
          <h2 className="mb-2 text-2xl font-bold text-gray-900">Access Restricted</h2>
          <p className="text-gray-600">This page is limited to superadmin, Stephanie, and Sunshine.</p>
        </div>
      </div>
    )
  }

  const summary = snapshot?.summary
  const app = snapshot?.app
  const attention = summary?.attention || []
  const dbOk = Boolean(app?.database.ok)
  const keepaOk = (app?.keepa.ok_keys || 0) > 0
  const attentionCount = attention.length

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-slate-100">Tool Health</h1>
          <p className="mt-1 text-sm text-gray-600 dark:text-content-muted">
            Live occupancy and health for every tool. Green batteries are healthy, amber is degraded, red needs attention.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 dark:border-border dark:text-content-secondary dark:hover:bg-surface-muted"
        >
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      {error && <p className="text-sm text-red-700">{error}</p>}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile
          icon={Icons.pulse}
          label="App pulse"
          value={dbOk ? 'Healthy' : snapshot ? 'Down' : '—'}
          hint={
            app?.database.latency_ms != null
              ? `Database ${app.database.latency_ms} ms`
              : 'API and database'
          }
          tone={!snapshot ? 'neutral' : dbOk ? 'good' : 'bad'}
        />
        <StatTile
          icon={Icons.battery}
          label="Tools healthy"
          value={summary ? `${summary.healthy_count} / ${summary.tool_count}` : '—'}
          hint={summary ? `${summary.unknown_count} with no recent runs` : undefined}
          tone={!summary ? 'neutral' : summary.down_count > 0 ? 'bad' : summary.degraded_count > 0 ? 'warn' : 'good'}
        />
        <StatTile
          icon={Icons.users}
          label="In use now"
          value={summary?.in_use_count ?? '—'}
          hint={
            app
              ? `${app.presence.online_total} sessions · ${summary?.working_count ?? 0} working`
              : 'Open tool pages'
          }
        />
        <StatTile
          icon={Icons.alert}
          label="Needs attention"
          value={snapshot ? attentionCount : '—'}
          hint={attentionCount ? 'Open a red or amber card' : 'Nothing flagged'}
          tone={!snapshot ? 'neutral' : attentionCount > 0 ? 'bad' : 'good'}
        />
      </div>

      {app && (
        <div className="card space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-medium uppercase tracking-wide text-gray-500">App dependencies</p>
            <div className="flex flex-wrap gap-2 text-xs">
              <span className={`rounded-full px-2 py-0.5 font-semibold ${dbOk ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-800'}`}>
                Database {dbOk ? 'up' : 'down'}
              </span>
              <span className={`rounded-full px-2 py-0.5 font-semibold ${app.scheduler.running ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-800'}`}>
                Scheduler {app.scheduler.running ? 'running' : 'stopped'}
              </span>
              <span className={`rounded-full px-2 py-0.5 font-semibold ${keepaOk ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}`}>
                Keepa {app.keepa.ok_keys}/{app.keepa.pool_size} keys
              </span>
              <span className="rounded-full bg-gray-100 px-2 py-0.5 font-semibold text-gray-700 dark:bg-surface-muted dark:text-content-secondary">
                Email {app.email.effective_transport || 'unknown'}
              </span>
              {app.maintenance.maintenance_mode && (
                <span className="rounded-full bg-amber-100 px-2 py-0.5 font-semibold text-amber-800">Maintenance on</span>
              )}
            </div>
          </div>
          {app.keepa.keys.length > 0 && (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5">
              {app.keepa.keys.map((meter) => (
                <TokenBattery
                  key={meter.index}
                  label={meter.label}
                  ok={meter.ok}
                  tokens={meter.tokens_left}
                  bucketMax={meter.bucket_max}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {attention.length > 0 && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4 dark:border-red-500/40 dark:bg-red-500/10">
          <p className="text-sm font-semibold text-red-800 dark:text-red-200">Needs attention</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {attention.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setSelectedId(item.id)}
                className="rounded-lg border border-red-200 bg-white px-3 py-1.5 text-left text-sm text-red-800 hover:bg-red-100 dark:border-red-500/40 dark:bg-surface dark:text-red-200"
              >
                <span className="font-semibold">{item.name}</span>
                <span className="ml-2 text-xs">{item.reason}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {grouped.map((group) => (
        <section key={group.section} className="space-y-3">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-gray-500">{group.section}</h2>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {group.tools.map((tool) => (
              <ToolCard key={tool.id} tool={tool} onOpen={() => setSelectedId(tool.id)} />
            ))}
          </div>
        </section>
      ))}

      {snapshot?.as_of && (
        <p className="text-xs text-gray-500">
          Updated {formatAgo(snapshot.as_of)} · auto-refreshes every 20s · Active = interaction in the last ~2 min
        </p>
      )}

      {selected && (
        <ToolDetail tool={selected} onClose={() => setSelectedId(null)} />
      )}
    </div>
  )
}

function ToolCard({ tool, onOpen }: { tool: ToolHealthTool; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className={`card card-hover border-l-4 p-4 text-left ${cardBorderClass(tool.health_status)}`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <OccupancyDot active={tool.active_count} idle={tool.idle_count} />
            <h3 className="truncate font-semibold text-gray-900 dark:text-slate-100">{tool.name}</h3>
          </div>
          <p className="mt-0.5 text-xs text-gray-500">{tool.section}</p>
        </div>
        <HealthBattery percent={tool.health_percent} status={tool.health_status} label={tool.health_label} />
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-600 dark:text-content-secondary">
        <span>
          {tool.open_count} open · {tool.active_count} active · {tool.idle_count} idle
        </span>
        {tool.web_count > 0 && (
          <span className="inline-flex items-center gap-1">
            {Icons.globe} {tool.web_count}
          </span>
        )}
        {tool.electron_count > 0 && (
          <span className="inline-flex items-center gap-1">
            {Icons.monitor} {tool.electron_count}
          </span>
        )}
        {tool.working && (
          <span className="rounded-full bg-sky-100 px-2 py-0.5 font-semibold text-sky-800">Working</span>
        )}
        {tool.stuck && (
          <span className="rounded-full bg-red-100 px-2 py-0.5 font-semibold text-red-800">Stuck</span>
        )}
      </div>

      {tool.users.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">
          {tool.users.slice(0, 4).map((user, index) => (
            <span
              key={`${user.email || user.display_name || 'user'}-${index}`}
              className="rounded-full bg-gray-100 px-2 py-0.5 text-[11px] text-gray-700 dark:bg-surface-muted dark:text-content-secondary"
            >
              {personName(user.display_name, user.email)}
            </span>
          ))}
          {tool.users.length > 4 && (
            <span className="text-[11px] text-gray-500">+{tool.users.length - 4}</span>
          )}
        </div>
      )}

      <div className="mt-3 flex items-end justify-between gap-3">
        <div className="text-xs text-gray-500">
          <div>Last used {formatAgo(tool.last_used_at)}</div>
          <div>
            {tool.runs_24h} runs · {tool.errors_24h} errors · {tool.unique_users_24h} users today
          </div>
        </div>
        <HeatStrip runs={tool.hourly_runs} errors={tool.hourly_errors} />
      </div>
    </button>
  )
}

function ToolDetail({ tool, onClose }: { tool: ToolHealthTool; onClose: () => void }) {
  const { isSuperadmin } = useUser()
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/30" onClick={onClose}>
      <aside
        className="flex h-full w-full max-w-md flex-col overflow-y-auto bg-white p-5 shadow-xl dark:bg-surface"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-xl font-bold text-gray-900 dark:text-slate-100">{tool.name}</h2>
            <p className="text-sm text-gray-500">{tool.section}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-2 py-1 text-sm text-gray-500 hover:bg-gray-100 dark:hover:bg-surface-muted"
          >
            Close
          </button>
        </div>

        <div className="mt-4">
          <HealthBattery percent={tool.health_percent} status={tool.health_status} label={tool.health_label} />
        </div>

        <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
          <div>
            <dt className="text-xs text-gray-500">Open now</dt>
            <dd className="font-semibold">{tool.open_count}</dd>
          </div>
          <div>
            <dt className="text-xs text-gray-500">Working</dt>
            <dd className="font-semibold">{tool.working ? 'Yes' : 'No'}</dd>
          </div>
          <div>
            <dt className="text-xs text-gray-500">Runs today</dt>
            <dd className="font-semibold">{tool.runs_24h}</dd>
          </div>
          <div>
            <dt className="text-xs text-gray-500">Errors today</dt>
            <dd className="font-semibold">{tool.errors_24h}</dd>
          </div>
        </dl>

        {tool.working_detail && (
          <p className="mt-3 rounded-lg bg-sky-50 px-3 py-2 text-sm text-sky-900">{tool.working_detail}</p>
        )}
        {tool.last_error && (
          <p
            className={`mt-3 rounded-lg px-3 py-2 text-sm ${
              tool.health_status === 'healthy'
                ? 'bg-gray-50 text-gray-600 dark:bg-surface-muted dark:text-content-secondary'
                : 'bg-red-50 text-red-800'
            }`}
          >
            {tool.health_status === 'healthy' ? `Earlier error, since recovered: ${tool.last_error}` : tool.last_error}
          </p>
        )}
        {tool.dependencies_down.length > 0 && (
          <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
            Dependency issue: {tool.dependencies_down.join(', ')}
          </p>
        )}

        <div className="mt-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">On this tool now</p>
          {tool.users.length === 0 ? (
            <p className="mt-2 text-sm text-gray-500">Nobody has this page open.</p>
          ) : (
            <ul className="mt-2 space-y-2">
              {tool.users.map((user, index) => (
                <li key={`${user.email || 'user'}-${index}`} className="rounded-lg border border-gray-200 px-3 py-2 text-sm dark:border-border">
                  <div className="font-medium">{personName(user.display_name, user.email)}</div>
                  <div className="text-xs text-gray-500">
                    {user.status} · {user.client_type} · {formatAgo(user.last_activity_at)}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="mt-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">Recent runs</p>
          {tool.recent_events.length === 0 ? (
            <p className="mt-2 text-sm text-gray-500">
              {tool.client_side
                ? 'This tool runs in the browser. Occupancy is live; run history appears after audited actions.'
                : 'No audited runs in the last 24 hours.'}
            </p>
          ) : (
            <ul className="mt-2 space-y-2">
              {tool.recent_events.map((event, index) => (
                <li key={`${event.created_at}-${index}`} className="rounded-lg border border-gray-200 px-3 py-2 text-sm dark:border-border">
                  <div className={event.failed ? 'font-medium text-red-700' : 'font-medium text-gray-900 dark:text-slate-100'}>
                    {event.label || event.action}
                  </div>
                  <div className="text-xs text-gray-500">
                    {personName(event.user_display_name, event.user_email)} · {formatAgo(event.created_at)}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="mt-5 flex flex-wrap gap-2">
          <Link
            to={tool.path}
            className="rounded-lg bg-[#404040] px-3 py-1.5 text-sm font-medium text-white hover:bg-[#3B3B3B]"
          >
            Open tool
          </Link>
          {isSuperadmin && (
            <Link
              to="/admin/audit-log"
              className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 dark:border-border dark:text-content-secondary"
            >
              Audit Log
            </Link>
          )}
        </div>
      </aside>
    </div>
  )
}
