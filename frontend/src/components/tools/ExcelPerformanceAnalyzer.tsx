import { useCallback, useMemo, useRef, useState, type DragEvent } from 'react'
import { auditAction } from '../../lib/auditEvents'
import {
  ExcelAnalyzerError,
  analysisToText,
  analysisVerdict,
  analyzeExcelWorkbook,
  cellName,
  severityLabel,
  type AnalyzerFinding,
  type AnalyzerProgress,
  type FindingSeverity,
  type SheetStats,
  type WorkbookAnalysis,
} from '../../utils/excelPerformanceAnalyzer'

const ACCEPTED =
  '.xlsx,.xlsm,.xlsb,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel.sheet.macroEnabled.12'

function isSpreadsheet(file: File): boolean {
  return /\.(xlsx|xlsm|xlsb|xls|xltx|xltm)$/i.test(file.name)
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${bytes} B`
}

function formatMs(ms: number): string {
  if (ms >= 60_000) return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)}s`
  return `${Math.max(1, Math.round(ms))} ms`
}

function fmt(value: number): string {
  return Math.round(value).toLocaleString('en-US')
}

const SEVERITY_STYLES: Record<FindingSeverity, { pill: string; border: string }> = {
  high: {
    pill: 'bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-200',
    border: 'border-l-red-500',
  },
  medium: {
    pill: 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-200',
    border: 'border-l-amber-500',
  },
  low: {
    pill: 'bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-200',
    border: 'border-l-sky-500',
  },
  info: {
    pill: 'bg-gray-100 text-gray-700 dark:bg-surface-hover dark:text-slate-300',
    border: 'border-l-gray-400',
  },
}

const VERDICT_STYLES = {
  slow: 'border-red-200 bg-red-50 text-red-900 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-100',
  some: 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-100',
  ok: 'border-green-200 bg-green-50 text-green-900 dark:border-green-900/60 dark:bg-green-950/40 dark:text-green-100',
} as const

type SheetSort = 'size' | 'order'

function hasBloat(sheet: SheetStats): boolean {
  const tailRows = sheet.lastRow - sheet.lastDataRow
  const tailCols = sheet.lastCol - sheet.lastDataCol
  return (
    (tailRows >= 5_000 && sheet.lastRow >= 2 * Math.max(sheet.lastDataRow, 1))
    || (tailCols >= 100 && sheet.lastCol >= 2 * Math.max(sheet.lastDataCol, 1))
  )
}

function FindingCard({ finding }: { finding: AnalyzerFinding }) {
  const styles = SEVERITY_STYLES[finding.severity]
  return (
    <li
      className={`rounded-lg border border-l-4 border-gray-200 bg-white p-4 dark:border-border dark:bg-surface ${styles.border}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide ${styles.pill}`}>
          {severityLabel(finding.severity)}
        </span>
        <h3 className="text-sm font-semibold text-gray-900 dark:text-slate-100">{finding.title}</h3>
      </div>
      <p className="mt-2 text-sm text-gray-700 dark:text-slate-300">{finding.detail}</p>
      {finding.where.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-xs text-gray-600 dark:text-slate-400">
          {finding.where.map((line) => (
            <li key={line} className="break-words">
              • {line}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-3 rounded-md bg-gray-50 px-3 py-2 text-xs text-gray-700 dark:bg-surface-hover dark:text-slate-300">
        <span className="font-semibold text-gray-900 dark:text-slate-100">How to fix: </span>
        {finding.fix}
      </div>
    </li>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-gray-200 bg-white px-3 py-2 dark:border-border dark:bg-surface">
      <p className="text-[11px] uppercase tracking-wide text-gray-500 dark:text-slate-400">{label}</p>
      <p className="mt-0.5 text-base font-semibold tabular-nums text-gray-900 dark:text-slate-100">{value}</p>
    </div>
  )
}

export default function ExcelPerformanceAnalyzer() {
  const [file, setFile] = useState<File | null>(null)
  const [analysis, setAnalysis] = useState<WorkbookAnalysis | null>(null)
  const [progress, setProgress] = useState<AnalyzerProgress | null>(null)
  const [analyzing, setAnalyzing] = useState(false)
  const [isDragging, setIsDragging] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [sheetSort, setSheetSort] = useState<SheetSort>('size')
  const fileInputRef = useRef<HTMLInputElement>(null)
  const abortRef = useRef<AbortController | null>(null)

  const reset = useCallback(() => {
    abortRef.current?.abort()
    abortRef.current = null
    setFile(null)
    setAnalysis(null)
    setProgress(null)
    setAnalyzing(false)
    setError(null)
    setCopied(false)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }, [])

  const analyze = useCallback(async (incoming: File[]) => {
    if (incoming.length === 0) return
    const workbook = incoming.find(isSpreadsheet)
    setAnalysis(null)
    setCopied(false)
    if (!workbook) {
      setFile(null)
      setError('Choose an Excel workbook (.xlsx or .xlsm).')
      return
    }
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setError(incoming.length > 1 ? 'Only one workbook is analyzed at a time. The first Excel file was used.' : null)
    setFile(workbook)
    setAnalyzing(true)
    setProgress({ label: 'Opening the workbook', fraction: 0 })
    try {
      const result = await analyzeExcelWorkbook(workbook, {
        signal: controller.signal,
        onProgress: (next) => {
          if (!controller.signal.aborted) setProgress(next)
        },
      })
      if (controller.signal.aborted) return
      setAnalysis(result)
      const verdict = analysisVerdict(result)
      auditAction(
        'excel_performance_analyzer.analyze',
        `Analyzed ${workbook.name} in Excel Performance Analyzer`,
        {
          filename: workbook.name,
          file_size_bytes: workbook.size,
          tab_count: result.sheets.length,
          formula_count: result.totals.formulas,
          verdict: verdict.level,
          major_findings: result.findings.filter((finding) => finding.severity === 'high').length,
          moderate_findings: result.findings.filter((finding) => finding.severity === 'medium').length,
        },
      )
    } catch (err: unknown) {
      if (controller.signal.aborted || (err as { name?: string })?.name === 'AbortError') return
      setFile(null)
      setError(err instanceof ExcelAnalyzerError ? err.message : 'Could not analyze this workbook.')
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null
        setAnalyzing(false)
        setProgress(null)
      }
    }
  }, [])

  const stop = useCallback(() => {
    abortRef.current?.abort()
    abortRef.current = null
    setAnalyzing(false)
    setProgress(null)
    setFile(null)
  }, [])

  const handleDrop = useCallback(
    (event: DragEvent<HTMLElement>) => {
      event.preventDefault()
      event.stopPropagation()
      setIsDragging(false)
      if (analyzing) return
      void analyze(Array.from(event.dataTransfer.files || []))
    },
    [analyze, analyzing],
  )

  const copyReport = useCallback(async () => {
    if (!analysis) return
    const text = analysisToText(analysis)
    let copiedOk = false
    try {
      await navigator.clipboard.writeText(text)
      copiedOk = true
    } catch {
      const area = document.createElement('textarea')
      area.value = text
      area.setAttribute('readonly', '')
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.select()
      try {
        copiedOk = document.execCommand('copy')
      } catch {
        copiedOk = false
      }
      area.remove()
    }
    if (copiedOk) {
      setError((current) =>
        current === 'Could not copy the report. Your browser blocked clipboard access.' ? null : current,
      )
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2500)
    } else {
      setError('Could not copy the report. Your browser blocked clipboard access.')
    }
  }, [analysis])

  const verdict = useMemo(() => (analysis ? analysisVerdict(analysis) : null), [analysis])
  const sortedSheets = useMemo(() => {
    if (!analysis) return []
    const sheets = [...analysis.sheets]
    if (sheetSort === 'size') sheets.sort((a, b) => b.xmlBytes - a.xmlBytes)
    return sheets
  }, [analysis, sheetSort])
  const largestSheetBytes = useMemo(
    () => Math.max(1, ...(analysis?.sheets.map((sheet) => sheet.xmlBytes) || [1])),
    [analysis],
  )

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <header>
        <h1 className="text-2xl font-bold text-gray-900 dark:text-slate-100">Excel Performance Analyzer</h1>
        <p className="mt-1 text-sm text-gray-600 dark:text-slate-300">
          Upload a workbook to find out why it is slow to open, save, scroll, or recalculate. The file is read in
          this browser and is not uploaded anywhere.
        </p>
      </header>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div>
      )}

      <section
        className={`rounded-xl border-2 border-dashed p-8 text-center transition-colors ${
          isDragging
            ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950/30'
            : 'border-gray-300 bg-white hover:border-gray-400 dark:border-border dark:bg-surface'
        }`}
        onDragOver={(event) => {
          event.preventDefault()
          event.stopPropagation()
          if (!analyzing) setIsDragging(true)
        }}
        onDragLeave={(event) => {
          event.preventDefault()
          event.stopPropagation()
          setIsDragging(false)
        }}
        onDrop={handleDrop}
      >
        <p className="text-sm text-gray-600 dark:text-slate-300">
          Drag and drop an <strong>.xlsx</strong> or <strong>.xlsm</strong> workbook here, or choose it.
        </p>
        <input
          ref={fileInputRef}
          type="file"
          accept={ACCEPTED}
          className="hidden"
          onChange={(event) => {
            void analyze(Array.from(event.target.files || []))
            if (fileInputRef.current) fileInputRef.current.value = ''
          }}
        />
        <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={analyzing}
            className="inline-flex items-center rounded-md bg-[#404040] px-4 py-2 text-sm font-medium text-white hover:bg-black disabled:opacity-50"
          >
            {analyzing ? 'Analyzing…' : analysis ? 'Analyze another' : 'Upload'}
          </button>
          {analyzing && (
            <button
              type="button"
              onClick={stop}
              className="rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 dark:border-border dark:bg-surface dark:text-slate-100 dark:hover:bg-surface-hover"
            >
              Stop
            </button>
          )}
          {file && !analyzing && (
            <button
              type="button"
              onClick={reset}
              className="rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 dark:border-border dark:bg-surface dark:text-slate-100 dark:hover:bg-surface-hover"
            >
              Clear
            </button>
          )}
        </div>
        {file ? (
          <p
            className="mx-auto mt-5 max-w-lg truncate rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-left text-sm text-gray-800 dark:border-border dark:bg-surface-hover dark:text-slate-100"
            title={file.name}
          >
            {file.name}
            <span className="text-gray-500 dark:text-slate-400"> · {formatBytes(file.size)}</span>
          </p>
        ) : (
          <p className="mt-4 text-xs text-gray-400">No file selected</p>
        )}
        {analyzing && progress && (
          <div className="mx-auto mt-4 max-w-lg text-left">
            <div className="h-2 overflow-hidden rounded-full bg-gray-200 dark:bg-surface-hover">
              <div
                className="h-full rounded-full bg-[#81B81D] transition-[width] duration-200"
                style={{ width: `${Math.max(2, Math.round(progress.fraction * 100))}%` }}
              />
            </div>
            <p className="mt-1.5 truncate text-xs text-gray-500 dark:text-slate-400" title={progress.label}>
              {progress.label} · {Math.round(progress.fraction * 100)}%
            </p>
          </div>
        )}
      </section>

      {analysis && verdict && (
        <>
          <section className={`rounded-xl border p-4 ${VERDICT_STYLES[verdict.level]}`}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-lg font-semibold">{verdict.headline}</p>
                <p className="mt-0.5 text-xs opacity-80">
                  Read in {formatMs(analysis.analyzeMs)}. Calculation mode: {analysis.calc.mode}.
                  {analysis.macroEnabled ? ' Contains macros.' : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void copyReport()}
                className="rounded-md border border-current/30 bg-white/70 px-3 py-1.5 text-xs font-medium text-gray-800 hover:bg-white dark:bg-surface/70 dark:text-slate-100 dark:hover:bg-surface"
              >
                {copied ? 'Copied' : 'Copy report'}
              </button>
            </div>
          </section>

          <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <Stat label="File size" value={formatBytes(analysis.fileSize)} />
            <Stat label="Unpacked" value={formatBytes(analysis.unpackedBytes)} />
            <Stat label="Tabs" value={fmt(analysis.sheets.length)} />
            <Stat label="Stored cells" value={fmt(analysis.totals.cells)} />
            <Stat label="Formulas" value={fmt(analysis.totals.formulas)} />
            <Stat label="Volatile" value={fmt(analysis.totals.volatile)} />
          </section>

          <section className="space-y-3">
            <h2 className="text-sm font-semibold text-gray-900 dark:text-slate-100">
              What is slowing it down
            </h2>
            {analysis.findings.length === 0 ? (
              <p className="rounded-lg border border-gray-200 bg-white p-4 text-sm text-gray-600 dark:border-border dark:bg-surface dark:text-slate-300">
                Nothing in the file stands out. If it is still slow, check the notes at the bottom of this page.
              </p>
            ) : (
              <ul className="space-y-3">
                {analysis.findings.map((finding) => (
                  <FindingCard key={finding.id} finding={finding} />
                ))}
              </ul>
            )}
          </section>

          {analysis.passed.length > 0 && (
            <section className="rounded-lg border border-gray-200 bg-white p-4 dark:border-border dark:bg-surface">
              <h2 className="text-sm font-semibold text-gray-900 dark:text-slate-100">Checked and fine</h2>
              <ul className="mt-2 space-y-1 text-sm text-gray-700 dark:text-slate-300">
                {analysis.passed.map((item) => (
                  <li key={item} className="flex gap-2">
                    <span className="text-green-600" aria-hidden>
                      ✓
                    </span>
                    {item}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="rounded-xl border border-gray-200 bg-white dark:border-border dark:bg-surface">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-200 px-4 py-3 dark:border-border">
              <div>
                <h2 className="text-sm font-semibold text-gray-900 dark:text-slate-100">Tabs</h2>
                <p className="text-xs text-gray-500 dark:text-slate-400">
                  Size is the unpacked worksheet data Excel reads when opening. Amber rows have formatting far past
                  their data.
                </p>
              </div>
              <div className="flex gap-1 rounded-md border border-gray-200 p-0.5 text-xs dark:border-border">
                {(['size', 'order'] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    onClick={() => setSheetSort(option)}
                    className={`rounded px-2.5 py-1 font-medium ${
                      sheetSort === option
                        ? 'bg-[#404040] text-white'
                        : 'text-gray-600 hover:bg-gray-50 dark:text-slate-300 dark:hover:bg-surface-hover'
                    }`}
                  >
                    {option === 'size' ? 'Largest first' : 'Workbook order'}
                  </button>
                ))}
              </div>
            </div>
            <div className="max-h-[32rem] overflow-auto">
              <table className="min-w-full text-left text-xs">
                <thead className="sticky top-0 bg-gray-50 text-gray-600 dark:bg-surface-hover dark:text-slate-300">
                  <tr>
                    <th className="px-3 py-2 font-medium">Tab</th>
                    <th className="px-3 py-2 font-medium">Size</th>
                    <th className="px-3 py-2 font-medium">Data ends</th>
                    <th className="px-3 py-2 font-medium">Formatting ends</th>
                    <th className="px-3 py-2 text-right font-medium">Cells</th>
                    <th className="px-3 py-2 text-right font-medium">Formulas</th>
                    <th className="px-3 py-2 text-right font-medium">Volatile</th>
                    <th className="px-3 py-2 text-right font-medium" title="Lookups over whole columns or very large ranges">
                      Big lookups
                    </th>
                    <th className="px-3 py-2 text-right font-medium">CF rules</th>
                    <th className="px-3 py-2 text-right font-medium" title="Time this tool took to read the tab">
                      Read time
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 dark:divide-border">
                  {sortedSheets.map((sheet) => {
                    const bloat = hasBloat(sheet)
                    return (
                      <tr
                        key={sheet.index}
                        className={bloat ? 'bg-amber-50/70 dark:bg-amber-950/20' : undefined}
                      >
                        <td className="max-w-[14rem] px-3 py-2">
                          <div className="flex items-center gap-2">
                            <span className="w-6 shrink-0 text-right tabular-nums text-gray-400">{sheet.index + 1}</span>
                            <span className="truncate text-gray-900 dark:text-slate-100" title={sheet.name}>
                              {sheet.name}
                            </span>
                            {sheet.state !== 'visible' && (
                              <span className="shrink-0 rounded-full bg-gray-100 px-1.5 py-0.5 text-[10px] text-gray-600 dark:bg-surface-hover dark:text-slate-300">
                                {sheet.state === 'veryHidden' ? 'Very hidden' : 'Hidden'}
                              </span>
                            )}
                            {sheet.isChart && (
                              <span className="shrink-0 rounded-full bg-gray-100 px-1.5 py-0.5 text-[10px] text-gray-600 dark:bg-surface-hover dark:text-slate-300">
                                Chart
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-2">
                            <div className="h-1.5 w-16 overflow-hidden rounded-full bg-gray-100 dark:bg-surface-hover">
                              <div
                                className="h-full rounded-full bg-[#81B81D]"
                                style={{ width: `${Math.round((sheet.xmlBytes / largestSheetBytes) * 100)}%` }}
                              />
                            </div>
                            <span className="tabular-nums text-gray-700 dark:text-slate-300">
                              {formatBytes(sheet.xmlBytes)}
                            </span>
                          </div>
                        </td>
                        <td className="px-3 py-2 tabular-nums text-gray-700 dark:text-slate-300">
                          {sheet.lastDataRow > 0 ? cellName(sheet.lastDataCol, sheet.lastDataRow) : '—'}
                        </td>
                        <td
                          className={`px-3 py-2 tabular-nums ${
                            bloat ? 'font-semibold text-amber-800 dark:text-amber-200' : 'text-gray-700 dark:text-slate-300'
                          }`}
                        >
                          {sheet.lastRow > 0 ? cellName(sheet.lastCol, sheet.lastRow) : '—'}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums text-gray-700 dark:text-slate-300">
                          {fmt(sheet.cells)}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums text-gray-700 dark:text-slate-300">
                          {fmt(sheet.formulaCells)}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums text-gray-700 dark:text-slate-300">
                          {sheet.volatileFormulas > 0 ? fmt(sheet.volatileFormulas) : '—'}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums text-gray-700 dark:text-slate-300">
                          {sheet.heavyLookupFormulas > 0 ? fmt(sheet.heavyLookupFormulas) : '—'}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums text-gray-700 dark:text-slate-300">
                          {sheet.cfRules > 0 ? fmt(sheet.cfRules) : '—'}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums text-gray-500 dark:text-slate-400">
                          {sheet.isChart ? '—' : formatMs(sheet.readMs)}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </section>

          <section className="rounded-lg border border-gray-200 bg-white p-4 dark:border-border dark:bg-surface">
            <h2 className="text-sm font-semibold text-gray-900 dark:text-slate-100">Largest parts of the file</h2>
            <ul className="mt-2 divide-y divide-gray-100 text-sm dark:divide-border">
              {analysis.largestParts.map((part) => (
                <li key={part.path} className="flex items-center justify-between gap-3 py-1.5">
                  <span className="min-w-0 truncate text-gray-700 dark:text-slate-300" title={part.path}>
                    {part.label}
                  </span>
                  <span className="shrink-0 tabular-nums text-gray-500 dark:text-slate-400">
                    {formatBytes(part.bytes)}
                    <span className="text-gray-400"> ({formatBytes(part.zipBytes)} packed)</span>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}

      <section className="rounded-lg border border-gray-200 bg-white p-4 text-sm text-gray-600 dark:border-border dark:bg-surface dark:text-slate-300">
        <h2 className="font-semibold text-gray-900 dark:text-slate-100">What this checks, and what it cannot see</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>
            It checks formatting past the data, volatile functions, whole-column lookups, formula count, conditional
            formatting, data validation, styles, named ranges, links to other files, shapes, pictures, pivots,
            queries, and calculation settings.
          </li>
          <li>
            It reads the file without opening Excel, so it does not time Excel itself. Open speed also depends on the
            PC, Excel add-ins, antivirus scanning, and whether the file sits on a network drive or SharePoint.
          </li>
          <li>It can see that macros exist but not what they do.</li>
          <li>
            Binary (.xlsb), old (.xls), and password-protected files cannot be read. Save a copy as .xlsx without a
            password and analyze that copy.
          </li>
        </ul>
      </section>
    </div>
  )
}
