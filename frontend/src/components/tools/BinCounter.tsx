import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent } from 'react'
import {
  binCounterApi,
  type BinCounterBin,
  type BinCounterLine,
  type BinCounterSessionDetail,
  type BinCounterSessionSummary,
} from '../../services/api'

const ACCEPTED =
  '.xlsx,.xlsm,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,' +
  'application/vnd.ms-excel.sheet.macroEnabled.12'

const NETSUITE_INVENTORY_BY_ITEM_AND_BIN_URL =
  'https://4463758.app.netsuite.com/app/common/search/searchresults.nl?searchid=3846'

const EMPLOYEE_SUGGESTIONS = [
  'PM-002 Heath Martin',
  'PM-007 Emily K Marion',
  'PM-034 J.M. Parks',
  'pm-1016 Alyssa  B Hall',
  'PM-005 Bryson Webb',
  'shelby@metroshoewarehouse.com Shelby Stewart',
  'PM-001 Jason Parks',
  'Marquez Marquez Borjas',
  'PM-006 Zac Webb',
  'PM-052 Takako Shaw',
  '8361 Rhett Eden',
  'PM-011 Matthew B Thompson',
]

type ListView = 'active' | 'archive'
type ProgressFilter = '' | 'Not Started' | 'In Progress' | 'Complete'
type SortBy = 'updated_at' | 'created_at' | 'source_filename' | 'progress_status'
type SortDir = 'asc' | 'desc'

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

function normalizeScan(value: string) {
  return value.trim()
}

function formatWhen(value?: string | null) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString()
}

function errorMessage(err: unknown, fallback: string) {
  const msg =
    (err as { response?: { data?: { detail?: string } }; message?: string })?.response?.data
      ?.detail ||
    (err as { message?: string })?.message ||
    fallback
  return typeof msg === 'string' ? msg : fallback
}

export default function BinCounter() {
  const [listView, setListView] = useState<ListView>('active')
  const [sessions, setSessions] = useState<BinCounterSessionSummary[]>([])
  const [sessionTotal, setSessionTotal] = useState(0)
  const [listLoading, setListLoading] = useState(true)
  const [listError, setListError] = useState<string | null>(null)
  const [searchInput, setSearchInput] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [progressFilter, setProgressFilter] = useState<ProgressFilter>('')
  const [sortBy, setSortBy] = useState<SortBy>('updated_at')
  const [sortDir, setSortDir] = useState<SortDir>('desc')

  const [file, setFile] = useState<File | null>(null)
  const [isDragging, setIsDragging] = useState(false)
  const [uploading, setUploading] = useState(false)

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detail, setDetail] = useState<BinCounterSessionDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busyAction, setBusyAction] = useState<string | null>(null)

  const [binInput, setBinInput] = useState('')
  const [activeBin, setActiveBin] = useState<string | null>(null)
  const [upcInput, setUpcInput] = useState('')
  const [lastScanMsg, setLastScanMsg] = useState<string | null>(null)

  const [employee, setEmployee] = useState('PM-011 Matthew B Thompson')
  const [department, setDepartment] = useState('Admin')
  const [memo, setMemo] = useState('')
  const [externalId, setExternalId] = useState('')
  const [defaultLocation, setDefaultLocation] = useState('FULFILLMENT CENTER')

  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')

  const fileInputRef = useRef<HTMLInputElement>(null)
  const binInputRef = useRef<HTMLInputElement>(null)
  const upcInputRef = useRef<HTMLInputElement>(null)
  const renameInputRef = useRef<HTMLInputElement>(null)
  const metaSaveTimer = useRef<number | null>(null)
  const metaReadyRef = useRef(false)
  const lineSaveTimers = useRef<Record<string, number>>({})
  const pendingLineQty = useRef<Record<string, number>>({})

  const loadSessions = useCallback(async () => {
    setListLoading(true)
    setListError(null)
    try {
      const data = await binCounterApi.listSessions({
        archived: listView === 'archive',
        search: searchQuery,
        progressStatus: progressFilter,
        sortBy,
        sortDir,
      })
      setSessions(data.sessions)
      setSessionTotal(data.total)
    } catch (err: unknown) {
      setListError(errorMessage(err, 'Could not load Bin Counter sessions.'))
      setSessions([])
      setSessionTotal(0)
    } finally {
      setListLoading(false)
    }
  }, [listView, progressFilter, searchQuery, sortBy, sortDir])

  useEffect(() => {
    void loadSessions()
  }, [loadSessions])

  const submitSearch = useCallback(
    (e?: FormEvent) => {
      e?.preventDefault()
      setSearchQuery(searchInput.trim())
    },
    [searchInput],
  )

  const clearSearch = useCallback(() => {
    setSearchInput('')
    setSearchQuery('')
  }, [])

  const openSession = useCallback(async (sessionId: string) => {
    setDetailLoading(true)
    setError(null)
    setNotice(null)
    setSelectedId(sessionId)
    setActiveBin(null)
    setBinInput('')
    setUpcInput('')
    setLastScanMsg(null)
    try {
      const data = await binCounterApi.getSession(sessionId)
      setDetail(data)
      metaReadyRef.current = false
      setEmployee(data.session.employee || 'PM-011 Matthew B Thompson')
      setDepartment(data.session.department || 'Admin')
      setMemo(data.session.memo || '')
      setExternalId(data.session.external_id || '')
      setDefaultLocation(data.session.default_location || 'FULFILLMENT CENTER')
      window.setTimeout(() => {
        metaReadyRef.current = true
        binInputRef.current?.focus()
      }, 50)
    } catch (err: unknown) {
      setError(errorMessage(err, 'Could not open this session.'))
      setDetail(null)
      setSelectedId(null)
    } finally {
      setDetailLoading(false)
    }
  }, [])

  const refreshDetail = useCallback(async () => {
    if (!selectedId) return
    const data = await binCounterApi.getSession(selectedId)
    setDetail(data)
  }, [selectedId])

  const acceptFile = useCallback((incoming: File | null | undefined) => {
    setError(null)
    setNotice(null)
    if (!incoming) return
    const name = incoming.name.toLowerCase()
    if (!name.endsWith('.xlsx') && !name.endsWith('.xlsm')) {
      setError('Only .xlsx Excel files are supported.')
      setFile(null)
      return
    }
    setFile(incoming)
  }, [])

  const handleDrop = useCallback(
    (e: DragEvent<HTMLElement>) => {
      e.preventDefault()
      e.stopPropagation()
      setIsDragging(false)
      acceptFile(e.dataTransfer.files?.[0])
    },
    [acceptFile],
  )

  const handleUpload = useCallback(async () => {
    if (!file || uploading) return
    setUploading(true)
    setError(null)
    setNotice(null)
    try {
      const data = await binCounterApi.importSession(file)
      setFile(null)
      if (fileInputRef.current) fileInputRef.current.value = ''
      setListView('active')
      setNotice(
        `Saved ${data.session.source_filename} — ${data.session.line_count} lines across ${data.session.bin_count} bins.`,
      )
      await loadSessions()
      setDetail(data)
      setSelectedId(data.session.id)
      metaReadyRef.current = false
      setEmployee(data.session.employee || 'PM-011 Matthew B Thompson')
      setDepartment(data.session.department || 'Admin')
      setMemo(data.session.memo || '')
      setExternalId(data.session.external_id || '')
      setDefaultLocation(data.session.default_location || 'FULFILLMENT CENTER')
      setActiveBin(null)
      setBinInput('')
      window.setTimeout(() => {
        metaReadyRef.current = true
        binInputRef.current?.focus()
      }, 50)
    } catch (err: unknown) {
      setError(errorMessage(err, 'Failed to import inventory workbook.'))
    } finally {
      setUploading(false)
    }
  }, [file, loadSessions, uploading])

  const backToList = useCallback(() => {
    setSelectedId(null)
    setDetail(null)
    setActiveBin(null)
    setBinInput('')
    setUpcInput('')
    setLastScanMsg(null)
    void loadSessions()
  }, [loadSessions])

  const session = detail?.session
  const allBins = useMemo(
    () => (detail?.bins || []).map((b) => b.bin_number),
    [detail?.bins],
  )
  const binsByNumber = useMemo(() => {
    const map = new Map<string, BinCounterBin>()
    for (const bin of detail?.bins || []) map.set(bin.bin_number, bin)
    return map
  }, [detail?.bins])

  const completedBins = useMemo(
    () => (detail?.bins || []).filter((b) => b.completed).map((b) => b.bin_number),
    [detail?.bins],
  )
  const allBinsComplete =
    !!session && session.bin_count > 0 && completedBins.length === session.bin_count
  const isArchived = Boolean(session?.archived_at)

  const activeRows = useMemo(() => {
    if (!activeBin || !detail) return [] as BinCounterLine[]
    return detail.lines.filter((line) => line.bin_number === activeBin)
  }, [activeBin, detail])

  const activeSummary = useMemo(() => {
    let over = 0
    let short = 0
    let match = 0
    let expected = 0
    let counted = 0
    for (const row of activeRows) {
      expected += row.expected_qty
      counted += row.counted_qty
      const diff = row.counted_qty - row.expected_qty
      if (diff > 0) over += 1
      else if (diff < 0) short += 1
      else match += 1
    }
    return { over, short, match, expected, counted }
  }, [activeRows])

  const openBin = useCallback(
    async (rawBin: string) => {
      if (!detail || !selectedId) return
      const bin = normalizeScan(rawBin)
      if (!bin) {
        setError('Enter or scan a Bin #.')
        return
      }
      const exact = allBins.find((b) => b.toLowerCase() === bin.toLowerCase())
      if (!exact) {
        setError(`Bin "${bin}" is not in this session.`)
        setActiveBin(null)
        return
      }
      setError(null)
      if (binsByNumber.get(exact)?.completed && !isArchived) {
        try {
          await binCounterApi.reopenBin(selectedId, exact)
          await refreshDetail()
          setNotice(`Bin ${exact} reopened so you can continue counting.`)
        } catch (err: unknown) {
          setError(errorMessage(err, 'Could not reopen bin.'))
          return
        }
      } else {
        setNotice(null)
      }
      setActiveBin(exact)
      setBinInput(exact)
      setUpcInput('')
      setLastScanMsg(null)
      window.setTimeout(() => upcInputRef.current?.focus(), 50)
    },
    [allBins, binsByNumber, detail, isArchived, refreshDetail, selectedId],
  )

  const handleBinSubmit = useCallback(
    (e: FormEvent) => {
      e.preventDefault()
      void openBin(binInput)
    },
    [binInput, openBin],
  )

  const applyScan = useCallback(
    async (scanRaw: string) => {
      if (!selectedId || !activeBin || isArchived) {
        setError(isArchived ? 'Unarchive this session before scanning.' : 'Open a Bin # first.')
        return
      }
      const scan = normalizeScan(scanRaw)
      if (!scan) return
      setBusyAction('scan')
      try {
        const result = await binCounterApi.scan(selectedId, activeBin, scan)
        setLastScanMsg(result.message)
        setError(null)
        setUpcInput('')
        await refreshDetail()
        window.setTimeout(() => upcInputRef.current?.focus(), 0)
      } catch (err: unknown) {
        setError(errorMessage(err, 'Scan failed.'))
      } finally {
        setBusyAction(null)
      }
    },
    [activeBin, isArchived, refreshDetail, selectedId],
  )

  const handleUpcSubmit = useCallback(
    (e: FormEvent) => {
      e.preventDefault()
      void applyScan(upcInput)
    },
    [applyScan, upcInput],
  )

  const applyLocalCounted = useCallback((lineId: string, qty: number) => {
    setDetail((prev) => {
      if (!prev) return prev
      return {
        ...prev,
        lines: prev.lines.map((line) =>
          line.id === lineId ? { ...line, counted_qty: qty } : line,
        ),
      }
    })
  }, [])

  const flushLineCount = useCallback(
    async (lineId: string) => {
      if (!selectedId || isArchived) return
      const qty = pendingLineQty.current[lineId]
      if (qty === undefined) return
      delete pendingLineQty.current[lineId]
      try {
        const updated = await binCounterApi.updateLineCount(selectedId, lineId, qty)
        // Keep optimistic qty if the user typed again while the request was in flight.
        if (pendingLineQty.current[lineId] === undefined) {
          applyLocalCounted(lineId, updated.counted_qty)
        }
      } catch (err: unknown) {
        setError(errorMessage(err, 'Could not update counted qty.'))
        try {
          await refreshDetail()
        } catch {
          // ignore secondary refresh errors
        }
      }
    },
    [applyLocalCounted, isArchived, refreshDetail, selectedId],
  )

  const adjustCounted = useCallback(
    (lineId: string, nextQty: number, flushNow = false) => {
      if (!selectedId || isArchived) return
      const qty = Number.isFinite(nextQty) && nextQty >= 0 ? Math.floor(nextQty) : 0
      pendingLineQty.current[lineId] = qty
      applyLocalCounted(lineId, qty)

      const existing = lineSaveTimers.current[lineId]
      if (existing) window.clearTimeout(existing)

      if (flushNow) {
        delete lineSaveTimers.current[lineId]
        void flushLineCount(lineId)
        return
      }

      lineSaveTimers.current[lineId] = window.setTimeout(() => {
        delete lineSaveTimers.current[lineId]
        void flushLineCount(lineId)
      }, 350)
    },
    [applyLocalCounted, flushLineCount, isArchived, selectedId],
  )

  useEffect(() => {
    return () => {
      Object.values(lineSaveTimers.current).forEach((timer) => window.clearTimeout(timer))
      lineSaveTimers.current = {}
    }
  }, [])

  const completeBin = useCallback(async () => {
    if (!selectedId || !activeBin || isArchived) return
    setBusyAction('complete-bin')
    try {
      await binCounterApi.completeBin(selectedId, activeBin)
      setNotice(`Bin ${activeBin} marked complete. Scan the next Bin #.`)
      setLastScanMsg(null)
      setActiveBin(null)
      setBinInput('')
      setUpcInput('')
      await refreshDetail()
      window.setTimeout(() => binInputRef.current?.focus(), 50)
    } catch (err: unknown) {
      setError(errorMessage(err, 'Could not complete bin.'))
    } finally {
      setBusyAction(null)
    }
  }, [activeBin, isArchived, refreshDetail, selectedId])

  useEffect(() => {
    if (!selectedId || isArchived || !metaReadyRef.current) return
    if (metaSaveTimer.current) window.clearTimeout(metaSaveTimer.current)
    metaSaveTimer.current = window.setTimeout(() => {
      void binCounterApi
        .updateMeta(selectedId, {
          employee: employee.trim(),
          department: department.trim() || 'Admin',
          memo: memo.trim(),
          external_id: externalId.trim(),
          default_location: defaultLocation.trim() || 'FULFILLMENT CENTER',
        })
        .then((summary) => {
          setDetail((prev) => (prev ? { ...prev, session: summary } : prev))
        })
        .catch((err: unknown) => {
          setError(errorMessage(err, 'Could not save adjustment settings.'))
        })
    }, 600)
    return () => {
      if (metaSaveTimer.current) window.clearTimeout(metaSaveTimer.current)
    }
  }, [
    defaultLocation,
    department,
    employee,
    externalId,
    isArchived,
    memo,
    selectedId,
  ])

  const handleDownload = useCallback(async () => {
    if (!selectedId || !allBinsComplete) return
    setBusyAction('download')
    setError(null)
    try {
      // Flush meta first
      await binCounterApi.updateMeta(selectedId, {
        employee: employee.trim(),
        department: department.trim() || 'Admin',
        memo: memo.trim(),
        external_id: externalId.trim() || memo.trim(),
        default_location: defaultLocation.trim() || 'FULFILLMENT CENTER',
      })
      const result = await binCounterApi.downloadReport(selectedId)
      downloadBlob(result.blob, result.filename)
      setNotice(
        `Downloaded ${result.filename} — ${result.differenceCount} differences ` +
          `(${result.overageCount} over, ${result.shortageCount} short).`,
      )
    } catch (err: unknown) {
      setError(errorMessage(err, 'Failed to generate Bin Counter report.'))
    } finally {
      setBusyAction(null)
    }
  }, [
    allBinsComplete,
    defaultLocation,
    department,
    employee,
    externalId,
    memo,
    selectedId,
  ])

  const archiveSelected = useCallback(async () => {
    if (!selectedId) return
    setBusyAction('archive')
    try {
      await binCounterApi.archive(selectedId)
      setNotice('Session archived.')
      backToList()
      setListView('archive')
    } catch (err: unknown) {
      setError(errorMessage(err, 'Could not archive session.'))
    } finally {
      setBusyAction(null)
    }
  }, [backToList, selectedId])

  const unarchiveSelected = useCallback(async () => {
    if (!selectedId) return
    setBusyAction('unarchive')
    try {
      await binCounterApi.unarchive(selectedId)
      await refreshDetail()
      setNotice('Session restored to Active. You can continue counting.')
    } catch (err: unknown) {
      setError(errorMessage(err, 'Could not unarchive session.'))
    } finally {
      setBusyAction(null)
    }
  }, [refreshDetail, selectedId])

  const archiveFromList = useCallback(
    async (sessionId: string) => {
      setBusyAction(`archive-${sessionId}`)
      try {
        await binCounterApi.archive(sessionId)
        await loadSessions()
      } catch (err: unknown) {
        setListError(errorMessage(err, 'Could not archive session.'))
      } finally {
        setBusyAction(null)
      }
    },
    [loadSessions],
  )

  const unarchiveFromList = useCallback(
    async (sessionId: string) => {
      setBusyAction(`unarchive-${sessionId}`)
      try {
        await binCounterApi.unarchive(sessionId)
        await loadSessions()
      } catch (err: unknown) {
        setListError(errorMessage(err, 'Could not unarchive session.'))
      } finally {
        setBusyAction(null)
      }
    },
    [loadSessions],
  )

  const deleteFromList = useCallback(
    async (sessionId: string, label: string) => {
      const name = label.trim() || 'this session'
      if (
        !window.confirm(
          `Permanently delete “${name}”? This cannot be undone.`,
        )
      ) {
        return
      }
      setBusyAction(`delete-${sessionId}`)
      setListError(null)
      try {
        await binCounterApi.delete(sessionId)
        if (selectedId === sessionId) {
          backToList()
        }
        await loadSessions()
        setNotice(`Deleted “${name}”.`)
      } catch (err: unknown) {
        setListError(errorMessage(err, 'Could not delete session.'))
      } finally {
        setBusyAction(null)
      }
    },
    [backToList, loadSessions, selectedId],
  )

  const deleteSelected = useCallback(async () => {
    if (!selectedId || !session) return
    const name = session.source_filename?.trim() || 'this session'
    if (
      !window.confirm(
        `Permanently delete “${name}”? This cannot be undone.`,
      )
    ) {
      return
    }
    setBusyAction('delete')
    try {
      await binCounterApi.delete(selectedId)
      setNotice(`Deleted “${name}”.`)
      backToList()
    } catch (err: unknown) {
      setError(errorMessage(err, 'Could not delete session.'))
    } finally {
      setBusyAction(null)
    }
  }, [backToList, selectedId, session])

  const startRename = useCallback((row: BinCounterSessionSummary) => {
    setRenamingId(row.id)
    setRenameDraft(row.source_filename || '')
    setListError(null)
    window.setTimeout(() => {
      renameInputRef.current?.focus()
      renameInputRef.current?.select()
    }, 0)
  }, [])

  const cancelRename = useCallback(() => {
    setRenamingId(null)
    setRenameDraft('')
  }, [])

  const saveRename = useCallback(
    async (sessionId: string) => {
      const name = renameDraft.trim()
      if (!name) {
        const msg = 'Name is required.'
        setListError(msg)
        setError(msg)
        return
      }
      setBusyAction(`rename-${sessionId}`)
      setListError(null)
      setError(null)
      try {
        const updated = await binCounterApi.rename(sessionId, name)
        setSessions((prev) => prev.map((row) => (row.id === sessionId ? updated : row)))
        setDetail((prev) =>
          prev && prev.session.id === sessionId ? { ...prev, session: updated } : prev,
        )
        setRenamingId(null)
        setRenameDraft('')
        setNotice(`Renamed to “${updated.source_filename}”.`)
      } catch (err: unknown) {
        const msg = errorMessage(err, 'Could not rename session.')
        setListError(msg)
        setError(msg)
      } finally {
        setBusyAction(null)
      }
    },
    [renameDraft],
  )

  // ---------- Detail / continue view ----------
  if (selectedId) {
    return (
      <div className="mx-auto max-w-5xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <button
              type="button"
              onClick={backToList}
              className="text-sm font-medium text-indigo-700 hover:text-indigo-900"
            >
              ← Back to sessions
            </button>
            <h1 className="mt-2 text-2xl font-bold text-gray-900">Bin Counter</h1>
            {session && (
              <p className="mt-1 text-sm text-gray-600">
                {session.source_filename} · {session.progress_status} ·{' '}
                {session.bins_completed}/{session.bin_count} bins
                {isArchived ? ' · Archived' : ''}
              </p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {session && renamingId === session.id ? (
              <form
                className="flex flex-wrap items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault()
                  void saveRename(session.id)
                }}
              >
                <input
                  ref={renameInputRef}
                  value={renameDraft}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.preventDefault()
                      cancelRename()
                    }
                  }}
                  maxLength={200}
                  className="min-w-[12rem] rounded-md border border-gray-300 px-2 py-1.5 text-sm"
                  aria-label="Session name"
                />
                <button
                  type="submit"
                  disabled={busyAction === `rename-${session.id}` || !renameDraft.trim()}
                  className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  Save
                </button>
                <button
                  type="button"
                  onClick={cancelRename}
                  className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
                >
                  Cancel
                </button>
              </form>
            ) : (
              session && (
                <button
                  type="button"
                  onClick={() => startRename(session)}
                  className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
                >
                  Rename
                </button>
              )
            )}
            {isArchived ? (
              <button
                type="button"
                disabled={busyAction === 'unarchive'}
                onClick={() => void unarchiveSelected()}
                className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
              >
                Restore to Active
              </button>
            ) : (
              <button
                type="button"
                disabled={busyAction === 'archive'}
                onClick={() => void archiveSelected()}
                className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
              >
                Archive
              </button>
            )}
            <button
              type="button"
              disabled={busyAction === 'delete'}
              onClick={() => void deleteSelected()}
              className="rounded-md border border-red-300 bg-white px-3 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
            >
              Delete
            </button>
          </div>
        </header>

        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
            {error}
          </div>
        )}
        {notice && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
            {notice}
          </div>
        )}
        {detailLoading && !detail && (
          <p className="text-sm text-gray-500">Loading session…</p>
        )}

        {detail && session && (
          <>
            <section className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
              <div className="h-2 overflow-hidden rounded-full bg-gray-100">
                <div
                  className="h-full rounded-full bg-emerald-500 transition-all"
                  style={{
                    width: `${
                      session.bin_count
                        ? (session.bins_completed / session.bin_count) * 100
                        : 0
                    }%`,
                  }}
                />
              </div>
            </section>

            {!isArchived && (
              <section className="grid gap-4 md:grid-cols-2">
                <form
                  onSubmit={handleBinSubmit}
                  className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm"
                >
                  <label htmlFor="bin-number" className="block text-sm font-semibold text-gray-900">
                    Bin #
                  </label>
                  <p className="mt-0.5 text-xs text-gray-500">Scan or type the bin being counted.</p>
                  <div className="mt-3 flex gap-2">
                    <input
                      id="bin-number"
                      ref={binInputRef}
                      value={binInput}
                      onChange={(e) => setBinInput(e.target.value)}
                      className="w-full rounded-md border border-gray-300 px-3 py-2 font-mono text-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                      placeholder="02-000-01-01"
                      autoComplete="off"
                    />
                    <button
                      type="submit"
                      className="shrink-0 rounded-md bg-[#404040] px-4 py-2 text-sm font-medium text-white hover:bg-black"
                    >
                      Open
                    </button>
                  </div>
                </form>

                <form
                  onSubmit={handleUpcSubmit}
                  className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm"
                >
                  <label htmlFor="upc-item" className="block text-sm font-semibold text-gray-900">
                    UPC / Item #
                  </label>
                  <p className="mt-0.5 text-xs text-gray-500">
                    Each scan is saved immediately so you can leave and continue later.
                  </p>
                  <div className="mt-3 flex gap-2">
                    <input
                      id="upc-item"
                      ref={upcInputRef}
                      value={upcInput}
                      onChange={(e) => setUpcInput(e.target.value)}
                      disabled={!activeBin || busyAction === 'scan'}
                      className="w-full rounded-md border border-gray-300 px-3 py-2 font-mono text-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 disabled:bg-gray-50"
                      placeholder={activeBin ? 'Scan UPC or Item #' : 'Open a Bin # first'}
                      autoComplete="off"
                    />
                    <button
                      type="submit"
                      disabled={!activeBin || busyAction === 'scan'}
                      className="shrink-0 rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                    >
                      Count
                    </button>
                  </div>
                  {lastScanMsg && <p className="mt-2 text-xs text-gray-700">{lastScanMsg}</p>}
                </form>
              </section>
            )}

            {activeBin && (
              <section className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-lg font-semibold text-gray-900">
                      Counting bin <span className="font-mono">{activeBin}</span>
                    </h2>
                    <p className="mt-1 text-sm text-gray-600">
                      Expected {activeSummary.expected} · Counted {activeSummary.counted} ·{' '}
                      <span className="text-emerald-700">{activeSummary.over} over</span>
                      {' · '}
                      <span className="text-red-700">{activeSummary.short} short</span>
                      {' · '}
                      {activeSummary.match} matched
                    </p>
                  </div>
                  {!isArchived && (
                    <button
                      type="button"
                      onClick={() => void completeBin()}
                      disabled={busyAction === 'complete-bin'}
                      className="rounded-md bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
                    >
                      Complete Bin
                    </button>
                  )}
                </div>

                <div className="mt-4 overflow-x-auto">
                  <table className="min-w-full divide-y divide-gray-200 text-sm">
                    <thead className="bg-gray-50">
                      <tr>
                        <th className="px-3 py-2 text-left font-semibold text-gray-700">Item</th>
                        <th className="px-3 py-2 text-left font-semibold text-gray-700">UPC</th>
                        <th className="px-3 py-2 text-center font-semibold text-gray-700">Expected</th>
                        <th className="px-3 py-2 text-center font-semibold text-gray-700">Counted</th>
                        <th className="px-3 py-2 text-center font-semibold text-gray-700">Diff</th>
                        <th className="px-3 py-2 text-left font-semibold text-gray-700">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {activeRows.map((row) => {
                        const diff = row.counted_qty - row.expected_qty
                        const status =
                          diff > 0 ? 'Overage' : diff < 0 ? 'Shortage' : 'Match'
                        const rowClass =
                          diff > 0 ? 'bg-emerald-50' : diff < 0 ? 'bg-red-50' : ''
                        return (
                          <tr key={row.id} className={rowClass}>
                            <td className="px-3 py-2 font-mono text-xs text-gray-900">
                              {row.item}
                              {row.is_unexpected ? ' *' : ''}
                            </td>
                            <td className="px-3 py-2 font-mono text-xs text-gray-700">{row.upc}</td>
                            <td className="px-3 py-2 text-center">{row.expected_qty}</td>
                            <td className="px-3 py-2 text-center">
                              <input
                                type="number"
                                min={0}
                                value={row.counted_qty}
                                disabled={isArchived}
                                onChange={(e) =>
                                  adjustCounted(row.id, Number(e.target.value))
                                }
                                onBlur={() => adjustCounted(row.id, row.counted_qty, true)}
                                className="w-20 rounded border border-gray-300 px-2 py-1 text-center disabled:bg-gray-50"
                              />
                            </td>
                            <td className="px-3 py-2 text-center font-medium">
                              {diff > 0 ? `+${diff}` : diff}
                            </td>
                            <td className="px-3 py-2 font-medium">{status}</td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            <section className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
              <h2 className="text-base font-semibold text-gray-900">Adjustment export settings</h2>
              <p className="mt-1 text-xs text-gray-500">
                Saved with this session and used on the Adjustment tab when you download.
              </p>
              <div className="mt-4 grid gap-3 md:grid-cols-2">
                <label className="block text-sm">
                  <span className="font-medium text-gray-700">Received by Employee</span>
                  <select
                    value={employee}
                    disabled={isArchived}
                    onChange={(e) => setEmployee(e.target.value)}
                    className="mt-1 w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm disabled:bg-gray-50"
                  >
                    {!employee.trim() && (
                      <option value="">Select employee…</option>
                    )}
                    {!EMPLOYEE_SUGGESTIONS.includes(employee) && employee.trim() && (
                      <option value={employee}>{employee}</option>
                    )}
                    {EMPLOYEE_SUGGESTIONS.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block text-sm">
                  <span className="font-medium text-gray-700">Department / Adjustment Account</span>
                  <input
                    value={department}
                    disabled={isArchived}
                    onChange={(e) => setDepartment(e.target.value)}
                    className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm disabled:bg-gray-50"
                  />
                </label>
                <label className="block text-sm">
                  <span className="font-medium text-gray-700">Memo</span>
                  <input
                    value={memo}
                    disabled={isArchived}
                    onChange={(e) => setMemo(e.target.value)}
                    className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm disabled:bg-gray-50"
                    placeholder="Auto: bin count M.D.YYYY"
                  />
                </label>
                <label className="block text-sm">
                  <span className="font-medium text-gray-700">Inv. Adjustment External ID</span>
                  <input
                    value={externalId}
                    disabled={isArchived}
                    onChange={(e) => setExternalId(e.target.value)}
                    className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm disabled:bg-gray-50"
                    placeholder="Defaults to Memo"
                  />
                </label>
                <label className="block text-sm md:col-span-2">
                  <span className="font-medium text-gray-700">Default Location</span>
                  <input
                    value={defaultLocation}
                    disabled={isArchived}
                    onChange={(e) => setDefaultLocation(e.target.value)}
                    className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm disabled:bg-gray-50"
                  />
                </label>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  disabled={!allBinsComplete || busyAction === 'download'}
                  onClick={() => void handleDownload()}
                  className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  {busyAction === 'download'
                    ? 'Building report…'
                    : 'Download Differences + Adjustment'}
                </button>
                {!allBinsComplete && (
                  <p className="text-xs text-amber-700">
                    Complete all {session.bin_count} bins before downloading.
                  </p>
                )}
              </div>
            </section>

            <section className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
              <h2 className="text-base font-semibold text-gray-900">Bins in this session</h2>
              <div className="mt-3 flex flex-wrap gap-2">
                {allBins.map((bin) => {
                  const done = binsByNumber.get(bin)?.completed
                  const isActive = bin === activeBin
                  return (
                    <button
                      key={bin}
                      type="button"
                      onClick={() => void openBin(bin)}
                      className={`rounded-md border px-2.5 py-1 font-mono text-xs ${
                        isActive
                          ? 'border-indigo-500 bg-indigo-50 text-indigo-800'
                          : done
                            ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                            : 'border-gray-200 bg-gray-50 text-gray-700 hover:border-gray-300'
                      }`}
                    >
                      {bin}
                      {done ? ' ✓' : ''}
                    </button>
                  )
                })}
              </div>
            </section>
          </>
        )}
      </div>
    )
  }

  // ---------- List view ----------
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Bin Counter</h1>
          <p className="mt-1 text-sm text-gray-600">
            Upload an Inventory by Item and Bin export, count each Bin #, then come back anytime to
            continue or download the Differences + Adjustment report. Archive finished work when you
            are done.
          </p>
        </div>
        <a
          href={NETSUITE_INVENTORY_BY_ITEM_AND_BIN_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
        >
          Open Inventory by Item and Bin: Results
        </a>
      </header>

      {(error || listError) && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          {error || listError}
        </div>
      )}
      {notice && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
          {notice}
        </div>
      )}

      {listView === 'active' && (
        <section
          className={`rounded-xl border-2 border-dashed p-8 text-center transition-colors ${
            isDragging
              ? 'border-indigo-500 bg-indigo-50'
              : 'border-gray-300 bg-white hover:border-gray-400'
          }`}
          onDragOver={(e) => {
            e.preventDefault()
            e.stopPropagation()
            setIsDragging(true)
          }}
          onDragLeave={(e) => {
            e.preventDefault()
            e.stopPropagation()
            setIsDragging(false)
          }}
          onDrop={handleDrop}
        >
          <p className="text-sm text-gray-600">
            Drag and drop the <strong>Inventory by Item and Bin</strong> .xlsx here, or
          </p>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="mt-2 inline-flex items-center rounded-md bg-[#404040] px-4 py-2 text-sm font-medium text-white hover:bg-black"
          >
            Choose file
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept={ACCEPTED}
            className="hidden"
            onChange={(e) => {
              acceptFile(e.target.files?.[0])
              if (fileInputRef.current) fileInputRef.current.value = ''
            }}
          />
          {file && (
            <p className="mt-4 text-sm text-gray-800">
              Selected: <span className="font-medium">{file.name}</span>
            </p>
          )}
          <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              disabled={!file || uploading}
              onClick={() => void handleUpload()}
              className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {uploading ? 'Saving…' : 'Start Bin Count'}
            </button>
          </div>
        </section>
      )}

      <section className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setListView('active')}
              className={`rounded-md px-3 py-1.5 text-sm font-medium ${
                listView === 'active'
                  ? 'bg-[#404040] text-white'
                  : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
              }`}
            >
              Active
            </button>
            <button
              type="button"
              onClick={() => setListView('archive')}
              className={`rounded-md px-3 py-1.5 text-sm font-medium ${
                listView === 'archive'
                  ? 'bg-[#404040] text-white'
                  : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
              }`}
            >
              Archive
            </button>
          </div>
          <button
            type="button"
            onClick={() => void loadSessions()}
            className="text-sm font-medium text-gray-600 hover:text-gray-900"
          >
            Refresh
          </button>
        </div>

        <div className="mt-4 flex flex-wrap items-end gap-3">
          <form onSubmit={submitSearch} className="flex min-w-[16rem] flex-1 flex-wrap items-end gap-2">
            <label className="block min-w-[12rem] flex-1 text-sm">
              <span className="font-medium text-gray-700">Search</span>
              <input
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="File name…"
                className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
              />
            </label>
            <button
              type="submit"
              className="rounded-md bg-[#404040] px-3 py-2 text-sm font-medium text-white hover:bg-black"
            >
              Search
            </button>
            {(searchQuery || searchInput) && (
              <button
                type="button"
                onClick={clearSearch}
                className="rounded-md border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
              >
                Clear
              </button>
            )}
          </form>
          <label className="block text-sm">
            <span className="font-medium text-gray-700">Progress</span>
            <select
              value={progressFilter}
              onChange={(e) => setProgressFilter(e.target.value as ProgressFilter)}
              className="mt-1 block w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm"
            >
              <option value="">All</option>
              <option value="Not Started">Not Started</option>
              <option value="In Progress">In Progress</option>
              <option value="Complete">Complete</option>
            </select>
          </label>
          <label className="block text-sm">
            <span className="font-medium text-gray-700">Sort by</span>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortBy)}
              className="mt-1 block w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm"
            >
              <option value="updated_at">Updated</option>
              <option value="created_at">Start</option>
              <option value="source_filename">File name</option>
              <option value="progress_status">Progress</option>
            </select>
          </label>
          <label className="block text-sm">
            <span className="font-medium text-gray-700">Order</span>
            <select
              value={sortDir}
              onChange={(e) => setSortDir(e.target.value as SortDir)}
              className="mt-1 block w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm"
            >
              <option value="desc">Newest / Z–A first</option>
              <option value="asc">Oldest / A–Z first</option>
            </select>
          </label>
        </div>

        {!listLoading && (
          <p className="mt-3 text-xs text-gray-500">
            Showing {sessions.length}
            {sessionTotal !== sessions.length ? ` of ${sessionTotal}` : ''} session
            {sessionTotal === 1 ? '' : 's'}
            {searchQuery ? ` matching “${searchQuery}”` : ''}
            {progressFilter ? ` · ${progressFilter}` : ''}
          </p>
        )}

        <div className="mt-3 overflow-x-auto">
          {listLoading ? (
            <p className="text-sm text-gray-500">Loading sessions…</p>
          ) : sessions.length === 0 ? (
            <p className="text-sm text-gray-500">
              {searchQuery || progressFilter
                ? 'No sessions match your search or filters.'
                : listView === 'archive'
                  ? 'No archived sessions yet.'
                  : 'No active sessions yet. Upload a file to start.'}
            </p>
          ) : (
            <table className="min-w-full divide-y divide-gray-200 text-sm">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-3 py-2 text-left font-semibold text-gray-700">File</th>
                  <th className="px-3 py-2 text-left font-semibold text-gray-700">Progress</th>
                  <th className="px-3 py-2 text-left font-semibold text-gray-700">Start</th>
                  <th className="px-3 py-2 text-left font-semibold text-gray-700">Updated</th>
                  <th className="px-3 py-2 text-left font-semibold text-gray-700">By</th>
                  <th className="px-3 py-2 text-right font-semibold text-gray-700">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {sessions.map((row) => (
                  <tr key={row.id} className="hover:bg-gray-50">
                    <td className="px-3 py-2">
                      {renamingId === row.id ? (
                        <form
                          className="flex flex-wrap items-center gap-2"
                          onSubmit={(e) => {
                            e.preventDefault()
                            void saveRename(row.id)
                          }}
                        >
                          <input
                            ref={renameInputRef}
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') {
                                e.preventDefault()
                                cancelRename()
                              }
                            }}
                            maxLength={200}
                            className="min-w-[12rem] flex-1 rounded-md border border-gray-300 px-2 py-1 text-sm"
                            aria-label="Session name"
                          />
                          <button
                            type="submit"
                            disabled={busyAction === `rename-${row.id}` || !renameDraft.trim()}
                            className="rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            onClick={cancelRename}
                            className="rounded-md border border-gray-300 px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50"
                          >
                            Cancel
                          </button>
                        </form>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void openSession(row.id)}
                          className="text-left font-medium text-indigo-700 hover:text-indigo-900"
                        >
                          {row.source_filename || 'Untitled'}
                        </button>
                      )}
                      <div className="text-xs text-gray-500">
                        {row.line_count} lines · {row.bin_count} bins
                      </div>
                    </td>
                    <td className="px-3 py-2">
                      <div className="font-medium text-gray-800">{row.progress_status}</div>
                      <div className="text-xs text-gray-500">
                        {row.bins_completed}/{row.bin_count} bins
                      </div>
                    </td>
                    <td className="px-3 py-2 text-gray-600">{formatWhen(row.created_at)}</td>
                    <td className="px-3 py-2 text-gray-600">{formatWhen(row.updated_at)}</td>
                    <td className="px-3 py-2 text-gray-600">
                      {row.created_by_name || row.created_by_email || '—'}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <div className="flex flex-wrap justify-end gap-2">
                        {renamingId !== row.id && (
                          <button
                            type="button"
                            onClick={() => startRename(row)}
                            className="rounded-md border border-gray-300 px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50"
                          >
                            Rename
                          </button>
                        )}
                        {listView === 'active' ? (
                          <button
                            type="button"
                            disabled={busyAction === `archive-${row.id}`}
                            onClick={() => void archiveFromList(row.id)}
                            className="rounded-md border border-gray-300 px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                          >
                            Archive
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={busyAction === `unarchive-${row.id}`}
                            onClick={() => void unarchiveFromList(row.id)}
                            className="rounded-md border border-gray-300 px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                          >
                            Restore
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busyAction === `delete-${row.id}`}
                          onClick={() =>
                            void deleteFromList(row.id, row.source_filename || 'Untitled')
                          }
                          className="rounded-md border border-red-300 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </div>
  )
}
