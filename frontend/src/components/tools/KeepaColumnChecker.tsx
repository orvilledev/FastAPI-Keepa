import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import {
  keepaColumnCheckerApi,
  type KeepaColumnCheckResult,
  type KeepaColumnFile,
  type KeepaColumnFileStatus,
  type KeepaExpectedColumn,
} from '../../services/api'
import { keepaExpectedColumnRows } from '../../lib/keepaColumnFormat'

const ACCEPTED =
  '.xlsx,.xlsm,.xls,.csv,.zip,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv,application/zip,application/x-zip-compressed'
const ALLOWED_SUFFIXES = ['.xlsx', '.xlsm', '.xls', '.csv', '.zip']

type Filter = 'all' | KeepaColumnFileStatus

function isSupported(file: File) {
  const name = file.name.toLowerCase()
  return ALLOWED_SUFFIXES.some((suffix) => name.endsWith(suffix))
}

function formatSize(bytes: number) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

const FILE_STATUS_META: Record<KeepaColumnFileStatus, { label: string; badge: string }> = {
  pass: { label: 'Pass', badge: 'bg-green-100 text-green-800 ring-green-200' },
  fail: { label: 'Fail', badge: 'bg-red-100 text-red-800 ring-red-200' },
  error: { label: 'Error', badge: 'bg-amber-100 text-amber-800 ring-amber-200' },
}

function StatusBadge({ status }: { status: KeepaColumnFileStatus }) {
  const meta = FILE_STATUS_META[status]
  return (
    <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${meta.badge}`}>
      {meta.label}
    </span>
  )
}

function issueSummary(file: KeepaColumnFile): string {
  if (file.status === 'pass') return 'All 63 Keepa columns match, in order.'
  if (file.error) return file.error
  const sheet = file.sheets[0]
  if (!sheet) return file.issues[0]?.detail || 'Column layout does not match the Keepa format.'
  const parts: string[] = []
  if (sheet.missing.length) parts.push(`${sheet.missing.length} missing`)
  if (sheet.extra.length) parts.push(`${sheet.extra.length} extra`)
  if (sheet.out_of_order.length) parts.push(`${sheet.out_of_order.length} out of order`)
  if (sheet.renamed.length) parts.push(`${sheet.renamed.length} renamed`)
  if (sheet.duplicates.length) parts.push(`${sheet.duplicates.length} duplicate`)
  if (file.sheets.length > 1) {
    const failing = file.sheets.filter((item) => item.status !== 'pass').length
    if (failing) parts.push(`${failing} sheet${failing === 1 ? '' : 's'} with issues`)
  }
  return parts.length ? parts.join(' · ') : file.issues[0]?.detail || 'Column layout does not match the Keepa format.'
}

function FileDetails({
  file,
  expected,
  correcting,
  onCorrect,
}: {
  file: KeepaColumnFile
  expected: KeepaExpectedColumn[]
  correcting: boolean
  onCorrect: () => void
}) {
  return (
    <div className="space-y-4 p-4">
      {file.correctable && (
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={onCorrect}
            disabled={correcting}
            className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            Correct file
          </button>
          <p className="text-xs text-gray-600">
            Rebuilds this file so the 63 Keepa columns come first, in the reference order. Extra columns are kept
            and moved to the end. Missing columns are added as empty columns.
          </p>
        </div>
      )}

      {file.issues.length > 0 && (
        <ul className="space-y-1 rounded-lg border border-red-100 bg-red-50 px-3 py-2 text-sm text-red-900">
          {file.issues.map((issue) => (
            <li key={`${issue.kind}-${issue.detail}`}>{issue.detail}</li>
          ))}
        </ul>
      )}

      {file.sheets.map((sheet) => (
        <div key={sheet.name} className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="text-sm font-semibold text-gray-900">Sheet: {sheet.name}</h4>
            <StatusBadge status={sheet.status === 'pass' ? 'pass' : 'fail'} />
            <span className="text-xs text-gray-500">
              {sheet.column_count} column{sheet.column_count === 1 ? '' : 's'} · header row {sheet.header_row}
            </span>
          </div>
          {sheet.issues.length > 0 && (
            <ul className="divide-y divide-gray-100 overflow-hidden rounded-lg border border-gray-200 bg-white">
              {sheet.issues.map((issue, index) => (
                <li key={`${sheet.name}-${issue.kind}-${index}`} className="px-3 py-2 text-sm text-gray-800">
                  {issue.detail}
                </li>
              ))}
            </ul>
          )}
          <div className="overflow-x-auto rounded-lg border border-gray-200">
            <table className="min-w-full divide-y divide-gray-200 text-xs">
              <thead className="bg-gray-50 text-left font-semibold uppercase tracking-wide text-gray-500">
                <tr>
                  <th className="px-3 py-2">#</th>
                  <th className="px-3 py-2">Expected Keepa column</th>
                  <th className="px-3 py-2">Found in file</th>
                  <th className="px-3 py-2">Result</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 bg-white">
                {expected.map((column) => {
                  const found = sheet.headers[column.index - 1] || ''
                  const ok = found === column.name
                  return (
                    <tr key={column.index} className={ok ? '' : 'bg-red-50/70'}>
                      <td className="px-3 py-1.5 font-mono text-gray-500">
                        {column.letter} ({column.index})
                      </td>
                      <td className="px-3 py-1.5 text-gray-900">{column.name}</td>
                      <td className="px-3 py-1.5 text-gray-800">{found || '—'}</td>
                      <td className={`px-3 py-1.5 font-semibold ${ok ? 'text-green-700' : 'text-red-700'}`}>
                        {ok ? 'Match' : found ? 'Mismatch' : 'Missing'}
                      </td>
                    </tr>
                  )
                })}
                {sheet.headers.slice(expected.length).map((header, offset) => (
                  <tr key={`extra-${sheet.name}-${offset}`} className="bg-amber-50/80">
                    <td className="px-3 py-1.5 font-mono text-gray-500">{expected.length + offset + 1}</td>
                    <td className="px-3 py-1.5 text-gray-500">—</td>
                    <td className="px-3 py-1.5 text-gray-800">{header || '(blank)'}</td>
                    <td className="px-3 py-1.5 font-semibold text-amber-700">Extra</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ))}
    </div>
  )
}

export default function KeepaColumnChecker() {
  const [expected, setExpected] = useState<KeepaExpectedColumn[]>(keepaExpectedColumnRows)
  const [files, setFiles] = useState<File[]>([])
  const [isDragging, setIsDragging] = useState(false)
  const [checking, setChecking] = useState(false)
  const [correcting, setCorrecting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [result, setResult] = useState<KeepaColumnCheckResult | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [showExpected, setShowExpected] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const runId = useRef(0)

  useEffect(() => {
    let cancelled = false
    keepaColumnCheckerApi
      .expected()
      .then((payload) => {
        if (!cancelled) setExpected(payload.columns)
      })
      .catch(() => {
        if (!cancelled) setExpected(keepaExpectedColumnRows())
      })
    return () => {
      cancelled = true
    }
  }, [])

  const runCheck = useCallback(async (incoming: File[]) => {
    const id = ++runId.current
    setChecking(true)
    setError(null)
    setNotice(null)
    setResult(null)
    setFilter('all')
    setQuery('')
    setExpanded(new Set())
    try {
      const data = await keepaColumnCheckerApi.check(incoming)
      if (id !== runId.current) return
      setResult(data)
      const firstProblem = data.files.find((file) => file.status !== 'pass')
      if (data.files.length === 1) setExpanded(new Set([data.files[0].path]))
      else if (firstProblem) setExpanded(new Set([firstProblem.path]))
    } catch (err: unknown) {
      if (id !== runId.current) return
      const msg =
        (err as { response?: { data?: { detail?: string } }; message?: string })?.response?.data?.detail ||
        (err as { message?: string })?.message ||
        'Failed to check the Keepa columns.'
      setError(typeof msg === 'string' ? msg : 'Failed to check the Keepa columns.')
    } finally {
      if (id === runId.current) setChecking(false)
    }
  }, [])

  const setUpload = useCallback(
    (incoming: FileList | File[] | null) => {
      const list = incoming ? Array.from(incoming) : []
      if (!list.length) return
      const unsupported = list.filter((file) => !isSupported(file))
      if (unsupported.length) {
        setError(
          `Only Keepa .xlsx, .xlsm, .xls, .csv, and .zip files are supported. Unsupported: ${unsupported
            .map((file) => file.name)
            .join(', ')}`,
        )
        return
      }
      setFiles(list)
      void runCheck(list)
    },
    [runCheck],
  )

  const handleDrop = useCallback(
    (event: DragEvent<HTMLElement>) => {
      event.preventDefault()
      event.stopPropagation()
      setIsDragging(false)
      setUpload(event.dataTransfer.files)
    },
    [setUpload],
  )

  const reset = useCallback(() => {
    runId.current += 1
    setFiles([])
    setError(null)
    setNotice(null)
    setResult(null)
    setChecking(false)
    setCorrecting(false)
    setFilter('all')
    setQuery('')
    setExpanded(new Set())
    if (fileInputRef.current) fileInputRef.current.value = ''
  }, [])

  const correctPaths = useCallback(
    async (paths: string[]) => {
      if (!files.length || !paths.length) return
      setCorrecting(true)
      setError(null)
      setNotice(null)
      try {
        const download = await keepaColumnCheckerApi.correct(files, paths)
        downloadBlob(download.blob, download.filename)
        setNotice(`Downloaded ${download.filename}.`)
      } catch (err: unknown) {
        const msg =
          (err as { response?: { data?: { detail?: string } }; message?: string })?.response?.data?.detail ||
          (err as { message?: string })?.message ||
          'Failed to correct the Keepa file.'
        setError(typeof msg === 'string' ? msg : 'Failed to correct the Keepa file.')
      } finally {
        setCorrecting(false)
      }
    },
    [files],
  )

  const visibleFiles = useMemo(() => {
    if (!result) return []
    const needle = query.trim().toLowerCase()
    return result.files.filter((file) => {
      if (filter !== 'all' && file.status !== filter) return false
      if (!needle) return true
      return file.name.toLowerCase().includes(needle) || file.path.toLowerCase().includes(needle)
    })
  }, [result, filter, query])

  const toggle = useCallback((path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }, [])

  const summary = result?.summary
  const correctablePaths = result?.files.filter((file) => file.correctable).map((file) => file.path) ?? []
  const filterButtons: { id: Filter; label: string; count: number; tone: string }[] = summary
    ? [
        { id: 'all', label: 'All', count: summary.total, tone: 'text-gray-900' },
        { id: 'pass', label: 'Passed', count: summary.passed, tone: 'text-green-700' },
        { id: 'fail', label: 'Failed', count: summary.failed, tone: 'text-red-700' },
        { id: 'error', label: 'Errors', count: summary.errors, tone: 'text-amber-700' },
      ]
    : []

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <header>
        <h1 className="text-2xl font-bold text-gray-900">Keepa Column Checker</h1>
        <p className="mt-1 text-sm text-gray-600">
          Upload one or more Keepa <strong>.xlsx</strong>, <strong>.xlsm</strong>, <strong>.xls</strong>, or{' '}
          <strong>.csv</strong> files, or a <strong>.zip</strong> of them. Each file is checked against the 63-column
          Keepa format, in the same order as the reference export. Discrepancies are flagged, and you can correct a
          file so those 63 columns come first. Extra columns are moved to the end and the corrected file can be
          downloaded.
        </p>
      </header>

      {error && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">
          {notice}
        </div>
      )}

      <section className="rounded-xl border border-gray-200 bg-white p-4">
        <button
          type="button"
          onClick={() => setShowExpected((open) => !open)}
          className="flex w-full items-center justify-between text-left"
        >
          <div>
            <h2 className="text-sm font-semibold text-gray-900">Required Keepa columns</h2>
            <p className="text-xs text-gray-500">
              {expected.length || 63} columns, in this exact order. A valid Keepa file must match every name and
              position.
            </p>
          </div>
          <span className="text-xs font-medium text-gray-500">{showExpected ? 'Hide' : 'Show'}</span>
        </button>
        {showExpected && expected.length > 0 && (
          <ol className="mt-3 grid gap-1 text-xs text-gray-700 sm:grid-cols-2 lg:grid-cols-3">
            {expected.map((column) => (
              <li key={column.index} className="rounded-md bg-gray-50 px-2 py-1">
                <span className="font-mono text-gray-500">
                  {column.letter} ({column.index})
                </span>{' '}
                {column.name}
              </li>
            ))}
          </ol>
        )}
      </section>

      <section
        className={`rounded-xl border-2 border-dashed p-8 text-center transition-colors ${
          isDragging ? 'border-indigo-500 bg-indigo-50' : 'border-gray-300 bg-white hover:border-gray-400'
        }`}
        onDragOver={(event) => {
          event.preventDefault()
          event.stopPropagation()
          setIsDragging(true)
        }}
        onDragLeave={(event) => {
          event.preventDefault()
          event.stopPropagation()
          setIsDragging(false)
        }}
        onDrop={handleDrop}
      >
        <p className="text-sm text-gray-600">
          Drag and drop Keepa files or ZIP archives here, or upload them. The check starts automatically.
        </p>
        <input
          ref={fileInputRef}
          type="file"
          accept={ACCEPTED}
          multiple
          className="hidden"
          onChange={(event) => {
            setUpload(event.target.files)
            if (fileInputRef.current) fileInputRef.current.value = ''
          }}
        />
        <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={checking || correcting}
            className="inline-flex items-center rounded-md bg-[#404040] px-4 py-2 text-sm font-medium text-white hover:bg-black disabled:opacity-50"
          >
            Upload
          </button>
          {correctablePaths.length > 0 && (
            <button
              type="button"
              disabled={checking || correcting}
              onClick={() => void correctPaths(correctablePaths)}
              className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {correctablePaths.length === 1 ? 'Correct file' : `Correct ${correctablePaths.length} files`}
            </button>
          )}
          {files.length > 0 && (
            <button
              type="button"
              onClick={reset}
              disabled={checking || correcting}
              className="rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
            >
              Clear
            </button>
          )}
        </div>

        {files.length > 0 ? (
          <div className="mx-auto mt-5 max-w-lg space-y-2 text-left">
            {files.length > 1 && (
              <p className="text-xs font-medium text-gray-500">
                {files.length} files selected · {formatSize(files.reduce((sum, file) => sum + file.size, 0))}
              </p>
            )}
            <ul className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-800">
              {files.map((file) => (
                <li key={`${file.name}-${file.size}-${file.lastModified}`} className="min-w-0">
                  <span className="block truncate" title={file.name}>
                    {file.name}
                  </span>
                  <span className="text-xs text-gray-500">{formatSize(file.size)}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="mt-4 text-xs text-gray-400">No files selected</p>
        )}
        {(checking || correcting) && (
          <p className="mt-3 flex items-center justify-center gap-2 text-sm text-gray-600" role="status">
            <span className="h-4 w-4 animate-spin rounded-full border-2 border-[#404040] border-t-transparent" />
            {correcting ? 'Correcting Keepa files…' : 'Checking Keepa columns…'}
          </p>
        )}
      </section>

      {result && summary && (
        <section className="space-y-4">
          <div
            className={`rounded-lg border p-4 text-sm ${
              summary.failed > 0 || summary.errors > 0
                ? 'border-red-200 bg-red-50 text-red-900'
                : 'border-green-200 bg-green-50 text-green-900'
            }`}
          >
            <strong>{result.source_name}</strong> —{' '}
            {summary.failed > 0 || summary.errors > 0
              ? `${summary.failed + summary.errors} of ${summary.total} Keepa file${
                  summary.total === 1 ? '' : 's'
                } do not match the 63-column format.`
              : `All ${summary.total} Keepa file${summary.total === 1 ? '' : 's'} match the 63-column format.`}
            {summary.skipped > 0 && ` ${summary.skipped} non-Keepa item${summary.skipped === 1 ? '' : 's'} skipped.`}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {filterButtons.map((button) => (
              <button
                key={button.id}
                type="button"
                onClick={() => setFilter(button.id)}
                className={`rounded-full border px-3 py-1 text-sm font-medium transition-colors ${
                  filter === button.id
                    ? 'border-[#404040] bg-[#404040] text-white'
                    : `border-gray-300 bg-white hover:bg-gray-50 ${button.tone}`
                }`}
              >
                {button.label} <span className="font-semibold">{button.count}</span>
              </button>
            ))}
            {result.files.length > 1 && (
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search file name"
                className="ml-auto w-full rounded-md border border-gray-300 px-3 py-1.5 text-sm sm:w-72"
              />
            )}
          </div>

          <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
            <table className="min-w-full divide-y divide-gray-200 text-sm">
              <thead className="bg-gray-50 text-left text-xs font-semibold uppercase tracking-wide text-gray-500">
                <tr>
                  <th className="px-3 py-2">File</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Columns</th>
                  <th className="px-3 py-2">Details</th>
                  <th className="px-3 py-2">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {visibleFiles.map((file) => {
                  const open = expanded.has(file.path)
                  const columnCount = file.sheets[0]?.column_count
                  return (
                    <Fragment key={file.path}>
                      <tr className="align-top">
                        <td className="px-3 py-2">
                          <button
                            type="button"
                            onClick={() => toggle(file.path)}
                            className="text-left font-medium text-gray-900 hover:underline"
                          >
                            {file.path}
                          </button>
                        </td>
                        <td className="px-3 py-2">
                          <StatusBadge status={file.status} />
                        </td>
                        <td className="px-3 py-2 text-gray-700">
                          {typeof columnCount === 'number' ? `${columnCount} / 63` : '—'}
                        </td>
                        <td className="px-3 py-2 text-gray-700">{issueSummary(file)}</td>
                        <td className="px-3 py-2">
                          {file.correctable ? (
                            <button
                              type="button"
                              disabled={correcting}
                              onClick={() => void correctPaths([file.path])}
                              className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                            >
                              Correct file
                            </button>
                          ) : (
                            <span className="text-xs text-gray-400">—</span>
                          )}
                        </td>
                      </tr>
                      {open && (
                        <tr>
                          <td colSpan={5} className="bg-gray-50 p-0">
                            <FileDetails
                              file={file}
                              expected={expected}
                              correcting={correcting}
                              onCorrect={() => void correctPaths([file.path])}
                            />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>

          {result.skipped.length > 0 && (
            <div className="rounded-lg border border-gray-200 bg-white p-4 text-sm text-gray-700">
              <h3 className="font-semibold text-gray-900">Skipped items</h3>
              <ul className="mt-2 space-y-1">
                {result.skipped.map((item) => (
                  <li key={item.name}>
                    <span className="font-medium">{item.name}</span> — {item.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}
    </div>
  )
}
