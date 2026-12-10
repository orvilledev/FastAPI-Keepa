import { useCallback, useMemo, useRef, useState, type DragEvent } from 'react'
import { auditAction } from '../../lib/auditEvents'
import {
  MasterSheetTrimmerError,
  blobPartSize,
  listMasterSheetTabs,
  trimMasterSheetWorkbook,
  type MasterSheetListing,
} from '../../utils/masterSheetTrimmer'

const ACCEPTED = '.xlsx,.xlsm,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel.sheet.macroEnabled.12'

type SaveHandle = {
  readonly name?: string
  createWritable: () => Promise<{
    write: (data: Blob) => Promise<void>
    close: () => Promise<void>
  }>
}

function isWorkbook(file: File): boolean {
  const name = file.name.toLowerCase()
  return name.endsWith('.xlsx') || name.endsWith('.xlsm')
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${bytes} B`
}

function sourceExtension(name: string): '.xlsx' | '.xlsm' {
  return name.toLowerCase().endsWith('.xlsm') ? '.xlsm' : '.xlsx'
}

function trimmedFilename(name: string): string {
  const extension = sourceExtension(name)
  const base = name.replace(/\.(xlsx|xlsm)$/i, '').trim() || 'workbook'
  return `${base} trimmed${extension}`
}

/** Keep the workbook extension and drop characters Windows rejects in a file name. */
function chosenFilename(raw: string, sourceName: string): string {
  const extension = sourceExtension(sourceName)
  const base = raw
    .trim()
    .replace(/\.(xlsx|xlsm)$/i, '')
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return base ? `${base}${extension}` : ''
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

function savePicker():
  | ((options: {
      suggestedName?: string
      types?: Array<{ description?: string; accept: Record<string, string[]> }>
    }) => Promise<SaveHandle>)
  | null {
  const picker = (window as Window & {
    showSaveFilePicker?: (options: {
      suggestedName?: string
      types?: Array<{ description?: string; accept: Record<string, string[]> }>
    }) => Promise<SaveHandle>
  }).showSaveFilePicker
  return picker ? picker.bind(window) : null
}

export default function MasterSheetTrimmer() {
  const [file, setFile] = useState<File | null>(null)
  const [listing, setListing] = useState<MasterSheetListing | null>(null)
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [filter, setFilter] = useState('')
  const [isDragging, setIsDragging] = useState(false)
  const [reading, setReading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [progress, setProgress] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [savedName, setSavedName] = useState<string | null>(null)
  const [downloadName, setDownloadName] = useState('')
  const fileInputRef = useRef<HTMLInputElement>(null)

  const reset = useCallback(() => {
    setFile(null)
    setListing(null)
    setSelected(new Set())
    setFilter('')
    setError(null)
    setSavedName(null)
    setDownloadName('')
    setProgress(null)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }, [])

  const loadFile = useCallback(async (incoming: File[]) => {
    setSavedName(null)
    setListing(null)
    setSelected(new Set())
    setFilter('')
    if (incoming.length === 0) return
    const workbook = incoming.find(isWorkbook)
    if (!workbook) {
      setFile(null)
      setError('Only .xlsx and .xlsm workbooks are supported.')
      return
    }
    setError(incoming.length > 1 ? 'Only one workbook is used at a time. The first Excel file was kept.' : null)
    setFile(workbook)
    setDownloadName(trimmedFilename(workbook.name))
    setReading(true)
    try {
      const next = await listMasterSheetTabs(workbook)
      setListing(next)
      auditAction(
        'master_sheet_trimmer.load',
        `Loaded ${workbook.name} into Master Sheet Trimmer`,
        {
          filename: workbook.name,
          tab_count: next.tabs.length,
          file_size_bytes: workbook.size,
        },
      )
    } catch (err: unknown) {
      setFile(null)
      setListing(null)
      setDownloadName('')
      const message = err instanceof MasterSheetTrimmerError
        ? err.message
        : 'Could not read the tabs in this workbook.'
      setError(message)
    } finally {
      setReading(false)
    }
  }, [])

  const handleDrop = useCallback(
    (event: DragEvent<HTMLElement>) => {
      event.preventDefault()
      event.stopPropagation()
      setIsDragging(false)
      if (reading || saving) return
      void loadFile(Array.from(event.dataTransfer.files || []))
    },
    [loadFile, reading, saving],
  )

  const visibleTabs = useMemo(() => {
    const query = filter.trim().toLowerCase()
    const tabs = listing?.tabs || []
    if (!query) return tabs
    return tabs.filter((tab) => tab.name.toLowerCase().includes(query))
  }, [filter, listing])

  const selectedCount = selected.size
  const tabCount = listing?.tabs.length || 0
  const allSelected = tabCount > 0 && selectedCount === tabCount
  const estimatedBytes = useMemo(() => {
    if (!listing || !file) return 0
    if (allSelected) return file.size
    let bytes = listing.sharedBytes
    for (const tab of listing.tabs) {
      if (selected.has(tab.index)) bytes += tab.zipBytes
    }
    return bytes
  }, [allSelected, file, listing, selected])

  const toggle = useCallback((index: number) => {
    setSavedName(null)
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(index)) next.delete(index)
      else next.add(index)
      return next
    })
  }, [])

  const selectAll = useCallback(() => {
    if (!listing) return
    setSavedName(null)
    setSelected(new Set(listing.tabs.map((tab) => tab.index)))
  }, [listing])

  const clearSelection = useCallback(() => {
    setSavedName(null)
    setSelected(new Set())
  }, [])

  const generate = useCallback(async () => {
    if (!file || !listing || saving || reading || selectedCount === 0) return
    const filename = chosenFilename(downloadName, file.name)
    if (!filename) {
      setError('Enter a file name for the download.')
      return
    }
    const macro = filename.toLowerCase().endsWith('.xlsm')
    let handle: SaveHandle | null = null
    const picker = savePicker()
    if (picker) {
      try {
        handle = await picker({
          suggestedName: filename,
          types: [
            {
              description: macro ? 'Excel Macro-Enabled Workbook' : 'Excel Workbook',
              accept: macro
                ? { 'application/vnd.ms-excel.sheet.macroEnabled.12': ['.xlsm'] }
                : { 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'] },
            },
          ],
        })
      } catch (err: unknown) {
        if ((err as { name?: string })?.name === 'AbortError') return
        handle = null
      }
    }

    setSaving(true)
    setError(null)
    setSavedName(null)
    setProgress(0)
    try {
      const trimmed = await trimMasterSheetWorkbook(file, [...selected])
      const total = trimmed.parts.reduce((sum, part) => sum + blobPartSize(part), 0)
      if (handle) {
        const writable = await handle.createWritable()
        let written = 0
        for (const part of trimmed.parts) {
          const blob = part instanceof Blob ? part : new Blob([part])
          await writable.write(blob)
          written += blob.size
          setProgress(total > 0 ? written / total : 1)
        }
        await writable.close()
      } else {
        const blob = new Blob(trimmed.parts, {
          type: macro
            ? 'application/vnd.ms-excel.sheet.macroEnabled.12'
            : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        })
        downloadBlob(blob, filename)
        setProgress(1)
      }
      const outputName = handle?.name || filename
      setSavedName(outputName)
      auditAction(
        'master_sheet_trimmer.download',
        `Downloaded trimmed Master Sheet: ${outputName}`,
        {
          source_filename: file.name,
          output_filename: outputName,
          selected_tab_count: selectedCount,
          total_tab_count: listing.tabs.length,
          all_tabs_kept: selectedCount === listing.tabs.length,
        },
      )
    } catch (err: unknown) {
      const message = err instanceof MasterSheetTrimmerError
        ? err.message
        : 'Could not build the workbook from the selected tabs.'
      setError(message)
    } finally {
      setSaving(false)
    }
  }, [downloadName, file, listing, reading, saving, selected, selectedCount])

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <header>
        <h1 className="text-2xl font-bold text-gray-900 dark:text-slate-100">Master Sheet Trimmer</h1>
        <p className="mt-1 text-sm text-gray-600 dark:text-slate-300">
          Upload a workbook of any size, choose the tabs to keep, and download a new file. Formulas,
          colors, fonts, column widths, and hidden rows or columns on the kept tabs stay as they are.
        </p>
      </header>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div>
      )}
      {savedName && (
        <div className="rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800">
          Saved <strong>{savedName}</strong>
          {selectedCount > 0 ? ` with ${selectedCount} tab${selectedCount === 1 ? '' : 's'}.` : '.'}
        </div>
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
          if (!reading && !saving) setIsDragging(true)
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
            void loadFile(Array.from(event.target.files || []))
            if (fileInputRef.current) fileInputRef.current.value = ''
          }}
        />
        <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={reading || saving}
            className="inline-flex items-center rounded-md bg-[#404040] px-4 py-2 text-sm font-medium text-white hover:bg-black disabled:opacity-50"
          >
            {reading ? 'Reading tabs…' : 'Upload'}
          </button>
          <button
            type="button"
            disabled={!listing || selectedCount === 0 || reading || saving}
            onClick={() => void generate()}
            className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            {saving ? 'Generating…' : 'Generate / Download'}
          </button>
          {file && (
            <button
              type="button"
              onClick={reset}
              disabled={reading || saving}
              className="rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 dark:border-border dark:bg-surface dark:text-slate-100 dark:hover:bg-surface-hover"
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
        {saving && progress != null && (
          <p className="mt-3 text-xs text-gray-500 dark:text-slate-400">
            Writing the new workbook… {Math.min(100, Math.round(progress * 100))}%
          </p>
        )}
      </section>

      {listing && (
        <section className="rounded-xl border border-gray-200 bg-white dark:border-border dark:bg-surface">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-200 px-4 py-3 dark:border-border">
            <div>
              <h2 className="text-sm font-semibold text-gray-900 dark:text-slate-100">
                Tabs in workbook order
              </h2>
              <p className="text-xs text-gray-500 dark:text-slate-400">
                {selectedCount} of {tabCount} selected
                {selectedCount > 0 ? ` · about ${formatBytes(estimatedBytes)}` : ''}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={selectAll}
                disabled={saving || allSelected}
                className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 dark:border-border dark:bg-surface dark:text-slate-100 dark:hover:bg-surface-hover"
              >
                Select all
              </button>
              <button
                type="button"
                onClick={clearSelection}
                disabled={saving || selectedCount === 0}
                className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 dark:border-border dark:bg-surface dark:text-slate-100 dark:hover:bg-surface-hover"
              >
                Clear
              </button>
            </div>
          </div>
          <div className="border-b border-gray-200 px-4 py-3 dark:border-border">
            <label htmlFor="trimmer-download-name" className="text-xs font-medium text-gray-700 dark:text-slate-300">
              Download file name
            </label>
            <input
              id="trimmer-download-name"
              type="text"
              value={downloadName}
              disabled={saving}
              onChange={(event) => {
                setSavedName(null)
                setDownloadName(event.target.value)
              }}
              placeholder="Name for the new workbook"
              className="mt-1 w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-800 outline-none ring-[#81B81D]/30 placeholder:text-gray-400 focus:ring-2 disabled:opacity-50 dark:border-border dark:bg-surface dark:text-slate-100"
            />
          </div>
          <div className="border-b border-gray-200 px-4 py-3 dark:border-border">
            <input
              type="search"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder="Find a tab"
              className="w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-800 outline-none ring-[#81B81D]/30 placeholder:text-gray-400 focus:ring-2 dark:border-border dark:bg-surface dark:text-slate-100"
            />
          </div>
          <ul className="max-h-[28rem] divide-y divide-gray-100 overflow-y-auto dark:divide-border">
            {visibleTabs.length === 0 ? (
              <li className="px-4 py-6 text-center text-sm text-gray-500">No tabs match that search.</li>
            ) : (
              visibleTabs.map((tab) => {
                const checked = selected.has(tab.index)
                return (
                  <li key={tab.index}>
                    <label className="flex cursor-pointer items-center gap-3 px-4 py-2.5 text-sm hover:bg-gray-50 dark:hover:bg-surface-hover">
                      <input
                        type="checkbox"
                        className="h-4 w-4 rounded border-gray-300"
                        checked={checked}
                        disabled={saving}
                        onChange={() => toggle(tab.index)}
                      />
                      <span className="w-8 shrink-0 text-right text-xs tabular-nums text-gray-400">
                        {tab.index + 1}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-gray-900 dark:text-slate-100" title={tab.name}>
                        {tab.name}
                      </span>
                      {tab.state !== 'visible' && (
                        <span className="shrink-0 rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-medium text-gray-600 dark:bg-surface-hover dark:text-slate-300">
                          {tab.state === 'veryHidden' ? 'Very hidden' : 'Hidden'}
                        </span>
                      )}
                    </label>
                  </li>
                )
              })
            )}
          </ul>
        </section>
      )}

      <section className="rounded-lg border border-gray-200 bg-white p-4 text-sm text-gray-600 dark:border-border dark:bg-surface dark:text-slate-300">
        <h2 className="font-semibold text-gray-900 dark:text-slate-100">What stays the same</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>The kept tabs stay in their original order.</li>
          <li>Formulas, number formats, colors, fonts, merged cells, filters, and column widths are copied as-is.</li>
          <li>Hidden rows, hidden columns, and hidden tabs stay hidden.</li>
          <li>
            A formula that points at a tab you leave out still has its formula text. Excel shows #REF! for
            that missing tab.
          </li>
        </ul>
      </section>
    </div>
  )
}
