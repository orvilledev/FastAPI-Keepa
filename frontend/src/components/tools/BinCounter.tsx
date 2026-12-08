import { useCallback, useMemo, useRef, useState, type DragEvent, type FormEvent } from 'react'
import { binCounterApi, type BinCounterInventoryLine } from '../../services/api'

const ACCEPTED =
  '.xlsx,.xlsm,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,' +
  'application/vnd.ms-excel.sheet.macroEnabled.12'

const EMPLOYEE_SUGGESTIONS = [
  'PM-011 Matthew B Thompson',
  'PM-002 Heath Martin',
  'PM-007 Emily K Marion',
  'PM-034 J.M. Parks',
  'pm-1016 Alyssa  B Hall',
  'PM-005 Bryson Webb',
  'PM-001 Jason Parks',
  'PM-006 Zac Webb',
  'PM-052 Takako Shaw',
]

type CountRow = BinCounterInventoryLine & {
  counted_qty: number
  lineKey: string
}

type BinSession = {
  rows: CountRow[]
  completed: boolean
}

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

function lineKey(bin: string, item: string, upc: string) {
  return `${bin}||${upc || item}`
}

function normalizeScan(value: string) {
  return value.trim()
}

function matchesScan(row: Pick<CountRow, 'upc' | 'item'>, scan: string) {
  const needle = scan.trim().toLowerCase()
  if (!needle) return false
  return row.upc.trim().toLowerCase() === needle || row.item.trim().toLowerCase() === needle
}

export default function BinCounter() {
  const [file, setFile] = useState<File | null>(null)
  const [isDragging, setIsDragging] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const [sourceFilename, setSourceFilename] = useState('')
  const [allLines, setAllLines] = useState<BinCounterInventoryLine[]>([])
  const [allBins, setAllBins] = useState<string[]>([])
  const [sessions, setSessions] = useState<Record<string, BinSession>>({})

  const [binInput, setBinInput] = useState('')
  const [activeBin, setActiveBin] = useState<string | null>(null)
  const [upcInput, setUpcInput] = useState('')
  const [lastScanMsg, setLastScanMsg] = useState<string | null>(null)

  const [employee, setEmployee] = useState('PM-011 Matthew B Thompson')
  const [department, setDepartment] = useState('Admin')
  const [memo, setMemo] = useState('')
  const [externalId, setExternalId] = useState('')
  const [defaultLocation, setDefaultLocation] = useState('FULFILLMENT CENTER')

  const fileInputRef = useRef<HTMLInputElement>(null)
  const binInputRef = useRef<HTMLInputElement>(null)
  const upcInputRef = useRef<HTMLInputElement>(null)

  const completedBins = useMemo(
    () => allBins.filter((bin) => sessions[bin]?.completed),
    [allBins, sessions],
  )
  const allBinsComplete = allBins.length > 0 && completedBins.length === allBins.length

  const activeSession = activeBin ? sessions[activeBin] : undefined
  const activeRows = activeSession?.rows ?? []

  const activeSummary = useMemo(() => {
    let over = 0
    let short = 0
    let match = 0
    let expected = 0
    let counted = 0
    for (const row of activeRows) {
      expected += row.qty_on_hand
      counted += row.counted_qty
      const diff = row.counted_qty - row.qty_on_hand
      if (diff > 0) over += 1
      else if (diff < 0) short += 1
      else match += 1
    }
    return { over, short, match, expected, counted }
  }, [activeRows])

  const resetAll = useCallback(() => {
    setFile(null)
    setError(null)
    setNotice(null)
    setSourceFilename('')
    setAllLines([])
    setAllBins([])
    setSessions({})
    setBinInput('')
    setActiveBin(null)
    setUpcInput('')
    setLastScanMsg(null)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }, [])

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
      const parsed = await binCounterApi.parse(file)
      const seed: Record<string, BinSession> = {}
      for (const bin of parsed.bins) {
        const rows = parsed.lines
          .filter((line) => line.bin_number === bin)
          .map((line) => ({
            ...line,
            counted_qty: 0,
            lineKey: lineKey(line.bin_number, line.item, line.upc),
          }))
        seed[bin] = { rows, completed: false }
      }
      setAllLines(parsed.lines)
      setAllBins(parsed.bins)
      setSessions(seed)
      setSourceFilename(parsed.source_filename)
      setActiveBin(null)
      setBinInput('')
      setUpcInput('')
      setLastScanMsg(null)
      const loc =
        parsed.lines.find((l) => l.location)?.location?.trim() || 'FULFILLMENT CENTER'
      setDefaultLocation(loc)
      setNotice(
        `Loaded ${parsed.line_count.toLocaleString()} lines across ${parsed.bin_count} bins from ${parsed.source_filename}.`,
      )
      window.setTimeout(() => binInputRef.current?.focus(), 50)
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { detail?: string } }; message?: string })?.response?.data
          ?.detail ||
        (err as { message?: string })?.message ||
        'Failed to parse inventory workbook.'
      setError(typeof msg === 'string' ? msg : 'Failed to parse inventory workbook.')
    } finally {
      setUploading(false)
    }
  }, [file, uploading])

  const openBin = useCallback(
    (rawBin: string) => {
      const bin = normalizeScan(rawBin)
      if (!bin) {
        setError('Enter or scan a Bin #.')
        return
      }
      const exact = allBins.find((b) => b.toLowerCase() === bin.toLowerCase())
      if (!exact) {
        setError(`Bin "${bin}" is not in the uploaded file.`)
        setActiveBin(null)
        return
      }
      if (sessions[exact]?.completed) {
        setError(null)
        setNotice(`Bin ${exact} was already completed. You can re-open it to review or adjust counts.`)
      } else {
        setError(null)
        setNotice(null)
      }
      setActiveBin(exact)
      setBinInput(exact)
      setUpcInput('')
      setLastScanMsg(null)
      // Re-open completed bins for edits
      setSessions((prev) => {
        const existing = prev[exact]
        if (!existing) return prev
        return { ...prev, [exact]: { ...existing, completed: false } }
      })
      window.setTimeout(() => upcInputRef.current?.focus(), 50)
    },
    [allBins, sessions],
  )

  const handleBinSubmit = useCallback(
    (e: FormEvent) => {
      e.preventDefault()
      openBin(binInput)
    },
    [binInput, openBin],
  )

  const applyScan = useCallback(
    (scanRaw: string) => {
      if (!activeBin) {
        setError('Open a Bin # first.')
        return
      }
      const scan = normalizeScan(scanRaw)
      if (!scan) return

      setSessions((prev) => {
        const session = prev[activeBin]
        if (!session) return prev
        const rows = [...session.rows]
        const idx = rows.findIndex((row) => matchesScan(row, scan))
        if (idx >= 0) {
          const row = { ...rows[idx], counted_qty: rows[idx].counted_qty + 1 }
          rows[idx] = row
          const diff = row.counted_qty - row.qty_on_hand
          const status =
            diff > 0 ? `over by ${diff}` : diff < 0 ? `short by ${Math.abs(diff)}` : 'matched'
          setLastScanMsg(`${row.upc || row.item}: counted ${row.counted_qty} (expected ${row.qty_on_hand}) — ${status}`)
          setError(null)
          return { ...prev, [activeBin]: { ...session, rows, completed: false } }
        }

        // Unexpected item in this bin → treat as expected 0 overage
        const unexpected: CountRow = {
          item: scan,
          upc: scan,
          bin_number: activeBin,
          pick_zone: session.rows[0]?.pick_zone || '',
          location: session.rows[0]?.location || defaultLocation,
          qty_on_hand: 0,
          qty_available: 0,
          counted_qty: 1,
          lineKey: lineKey(activeBin, scan, scan),
        }
        rows.push(unexpected)
        setLastScanMsg(`Unexpected ${scan}: counted 1 (expected 0) — over by 1`)
        setError(null)
        return { ...prev, [activeBin]: { ...session, rows, completed: false } }
      })
      setUpcInput('')
      window.setTimeout(() => upcInputRef.current?.focus(), 0)
    },
    [activeBin, defaultLocation],
  )

  const handleUpcSubmit = useCallback(
    (e: FormEvent) => {
      e.preventDefault()
      applyScan(upcInput)
    },
    [applyScan, upcInput],
  )

  const adjustCounted = useCallback(
    (key: string, nextQty: number) => {
      if (!activeBin) return
      const qty = Number.isFinite(nextQty) && nextQty >= 0 ? Math.floor(nextQty) : 0
      setSessions((prev) => {
        const session = prev[activeBin]
        if (!session) return prev
        const rows = session.rows.map((row) =>
          row.lineKey === key ? { ...row, counted_qty: qty } : row,
        )
        return { ...prev, [activeBin]: { ...session, rows, completed: false } }
      })
    },
    [activeBin],
  )

  const completeBin = useCallback(() => {
    if (!activeBin) return
    setSessions((prev) => {
      const session = prev[activeBin]
      if (!session) return prev
      return { ...prev, [activeBin]: { ...session, completed: true } }
    })
    setNotice(`Bin ${activeBin} marked complete. Scan the next Bin #.`)
    setLastScanMsg(null)
    setActiveBin(null)
    setBinInput('')
    setUpcInput('')
    window.setTimeout(() => binInputRef.current?.focus(), 50)
  }, [activeBin])

  const buildCountPayload = useCallback(() => {
    const counts: Array<{
      item: string
      upc: string
      bin_number: string
      location: string
      pick_zone: string
      expected_qty: number
      counted_qty: number
    }> = []
    for (const bin of allBins) {
      const session = sessions[bin]
      if (!session?.completed) continue
      for (const row of session.rows) {
        counts.push({
          item: row.item,
          upc: row.upc,
          bin_number: row.bin_number,
          location: row.location || defaultLocation,
          pick_zone: row.pick_zone,
          expected_qty: row.qty_on_hand,
          counted_qty: row.counted_qty,
        })
      }
    }
    return counts
  }, [allBins, defaultLocation, sessions])

  const handleDownload = useCallback(async () => {
    if (!allBinsComplete || downloading) return
    setDownloading(true)
    setError(null)
    try {
      const counts = buildCountPayload()
      const result = await binCounterApi.report({
        counts,
        employee: employee.trim(),
        department: department.trim() || 'Admin',
        memo: memo.trim(),
        external_id: externalId.trim() || memo.trim(),
        default_location: defaultLocation.trim() || 'FULFILLMENT CENTER',
      })
      downloadBlob(result.blob, result.filename)
      setNotice(
        `Downloaded ${result.filename} — ${result.differenceCount} differences ` +
          `(${result.overageCount} over, ${result.shortageCount} short), ` +
          `${result.adjustmentRowCount} adjustment rows.`,
      )
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { detail?: string } }; message?: string })?.response?.data
          ?.detail ||
        (err as { message?: string })?.message ||
        'Failed to generate Bin Counter report.'
      setError(typeof msg === 'string' ? msg : 'Failed to generate Bin Counter report.')
    } finally {
      setDownloading(false)
    }
  }, [
    allBinsComplete,
    buildCountPayload,
    defaultLocation,
    department,
    downloading,
    employee,
    externalId,
    memo,
  ])

  const hasSession = allBins.length > 0

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <header>
        <h1 className="text-2xl font-bold text-gray-900">Bin Counter</h1>
        <p className="mt-1 text-sm text-gray-600">
          Upload an Inventory by Item and Bin export, count each Bin # by scanning UPC / Item #,
          then download a Differences report with a NetSuite Adjustment import tab.
        </p>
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

      {!hasSession && (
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
          <svg
            xmlns="http://www.w3.org/2000/svg"
            className="mx-auto h-12 w-12 text-gray-400"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={1.5}
              d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12"
            />
          </svg>
          <p className="mt-3 text-sm text-gray-600">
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
              {uploading ? 'Loading…' : 'Start Bin Count'}
            </button>
          </div>
          <p className="mt-4 text-xs text-gray-500">
            Expected columns: Item, UPC Code, Bin Number, Pick Zone, Location, Quantity On Hand,
            Quantity Available.
          </p>
        </section>
      )}

      {hasSession && (
        <>
          <section className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-sm font-medium text-gray-900">{sourceFilename}</p>
                <p className="text-xs text-gray-500">
                  {completedBins.length} / {allBins.length} bins completed ·{' '}
                  {allLines.length.toLocaleString()} expected lines
                </p>
              </div>
              <button
                type="button"
                onClick={resetAll}
                className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
              >
                New upload
              </button>
            </div>
            <div className="mt-3 h-2 overflow-hidden rounded-full bg-gray-100">
              <div
                className="h-full rounded-full bg-emerald-500 transition-all"
                style={{
                  width: `${allBins.length ? (completedBins.length / allBins.length) * 100 : 0}%`,
                }}
              />
            </div>
          </section>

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
                Each scan adds 1 to the count for the open bin.
              </p>
              <div className="mt-3 flex gap-2">
                <input
                  id="upc-item"
                  ref={upcInputRef}
                  value={upcInput}
                  onChange={(e) => setUpcInput(e.target.value)}
                  disabled={!activeBin}
                  className="w-full rounded-md border border-gray-300 px-3 py-2 font-mono text-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 disabled:bg-gray-50"
                  placeholder={activeBin ? 'Scan UPC or Item #' : 'Open a Bin # first'}
                  autoComplete="off"
                />
                <button
                  type="submit"
                  disabled={!activeBin}
                  className="shrink-0 rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  Count
                </button>
              </div>
              {lastScanMsg && (
                <p className="mt-2 text-xs text-gray-700">{lastScanMsg}</p>
              )}
            </form>
          </section>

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
                <button
                  type="button"
                  onClick={completeBin}
                  className="rounded-md bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700"
                >
                  Complete Bin
                </button>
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
                      const diff = row.counted_qty - row.qty_on_hand
                      const status =
                        diff > 0 ? 'Overage' : diff < 0 ? 'Shortage' : 'Match'
                      const rowClass =
                        diff > 0
                          ? 'bg-emerald-50'
                          : diff < 0
                            ? 'bg-red-50'
                            : ''
                      return (
                        <tr key={row.lineKey} className={rowClass}>
                          <td className="px-3 py-2 font-mono text-xs text-gray-900">{row.item}</td>
                          <td className="px-3 py-2 font-mono text-xs text-gray-700">{row.upc}</td>
                          <td className="px-3 py-2 text-center">{row.qty_on_hand}</td>
                          <td className="px-3 py-2 text-center">
                            <input
                              type="number"
                              min={0}
                              value={row.counted_qty}
                              onChange={(e) =>
                                adjustCounted(row.lineKey, Number(e.target.value))
                              }
                              className="w-20 rounded border border-gray-300 px-2 py-1 text-center"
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
              Used on the Adjustment tab (NetSuite Inventory Adjustment import). Department is the
              adjustment account used in the sample file (Admin for Fulfillment Center).
            </p>
            <div className="mt-4 grid gap-3 md:grid-cols-2">
              <label className="block text-sm">
                <span className="font-medium text-gray-700">Received by Employee</span>
                <input
                  list="bin-counter-employees"
                  value={employee}
                  onChange={(e) => setEmployee(e.target.value)}
                  className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                />
                <datalist id="bin-counter-employees">
                  {EMPLOYEE_SUGGESTIONS.map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
              </label>
              <label className="block text-sm">
                <span className="font-medium text-gray-700">Department / Adjustment Account</span>
                <input
                  value={department}
                  onChange={(e) => setDepartment(e.target.value)}
                  className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                  placeholder="Admin"
                />
              </label>
              <label className="block text-sm">
                <span className="font-medium text-gray-700">Memo</span>
                <input
                  value={memo}
                  onChange={(e) => setMemo(e.target.value)}
                  className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                  placeholder="Auto: bin count M.D.YYYY"
                />
              </label>
              <label className="block text-sm">
                <span className="font-medium text-gray-700">Inv. Adjustment External ID</span>
                <input
                  value={externalId}
                  onChange={(e) => setExternalId(e.target.value)}
                  className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                  placeholder="Defaults to Memo"
                />
              </label>
              <label className="block text-sm md:col-span-2">
                <span className="font-medium text-gray-700">Default Location</span>
                <input
                  value={defaultLocation}
                  onChange={(e) => setDefaultLocation(e.target.value)}
                  className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                />
              </label>
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={!allBinsComplete || downloading}
                onClick={() => void handleDownload()}
                className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {downloading ? 'Building report…' : 'Download Differences + Adjustment'}
              </button>
              {!allBinsComplete && (
                <p className="text-xs text-amber-700">
                  Complete all {allBins.length} uploaded bins before downloading the report.
                </p>
              )}
            </div>
          </section>

          <section className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
            <h2 className="text-base font-semibold text-gray-900">Bins in upload</h2>
            <div className="mt-3 flex flex-wrap gap-2">
              {allBins.map((bin) => {
                const done = sessions[bin]?.completed
                const isActive = bin === activeBin
                return (
                  <button
                    key={bin}
                    type="button"
                    onClick={() => openBin(bin)}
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
