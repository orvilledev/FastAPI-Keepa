import { useCallback, useRef, useState, type DragEvent } from 'react'
import { fbaBoxContentsApi } from '../../services/api'

const ACCEPTED =
  '.xlsx,.xlsm,.pdf,.zip,' +
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,' +
  'application/vnd.ms-excel.sheet.macroEnabled.12,' +
  'application/pdf,application/zip,application/x-zip-compressed'
const MAX_FILES = 100

type FileKind = 'workbook' | 'pdf' | 'zip'

function fileKind(name: string): FileKind | null {
  const lower = name.toLowerCase()
  if (lower.endsWith('.xlsx') || lower.endsWith('.xlsm')) return 'workbook'
  if (lower.endsWith('.pdf')) return 'pdf'
  if (lower.endsWith('.zip')) return 'zip'
  return null
}

const KIND_LABEL: Record<FileKind, string> = {
  workbook: 'Carton Numbers',
  pdf: 'Box labels',
  zip: 'Zip',
}

const KIND_BADGE: Record<FileKind, string> = {
  workbook: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  pdf: 'bg-sky-50 text-sky-700 ring-sky-200',
  zip: 'bg-amber-50 text-amber-700 ring-amber-200',
}

function fileKey(file: File): string {
  return `${file.name}|${file.size}|${file.lastModified}`
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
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

type StampSummary = {
  filename: string
  fileCount: number
  boxCount: number
  stampedCount: number
  shipments: { shipmentId: string; stampedCount: number }[]
  unmatchedSheets: string[]
}

type StampCartonNumbersPanelProps = {
  /** `page` renders the standalone app heading; `embedded` fits inside the OBZ Tool #2 panel. */
  variant?: 'page' | 'embedded'
}

export default function StampCartonNumbersPanel({ variant = 'embedded' }: StampCartonNumbersPanelProps) {
  const [files, setFiles] = useState<File[]>([])
  const [isDragging, setIsDragging] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<StampSummary | null>(null)
  const [resultBlob, setResultBlob] = useState<Blob | null>(null)
  const [resultFilename, setResultFilename] = useState('labels-stamped.pdf')
  const inputRef = useRef<HTMLInputElement>(null)

  const clearResult = useCallback(() => {
    setError(null)
    setSuccess(null)
    setResultBlob(null)
  }, [])

  const reset = useCallback(() => {
    setFiles([])
    clearResult()
    if (inputRef.current) inputRef.current.value = ''
  }, [clearResult])

  const addFiles = useCallback(
    (incoming: FileList | File[] | null | undefined) => {
      const list = incoming ? Array.from(incoming) : []
      if (!list.length) return
      clearResult()
      const unsupported = list.filter((f) => !fileKind(f.name))
      if (unsupported.length) {
        setError(
          `Only Carton Numbers .xlsx, box label .pdf, or .zip files are supported. Not supported: ${unsupported
            .map((f) => f.name)
            .join(', ')}`,
        )
        return
      }
      const seen = new Set(files.map(fileKey))
      const next = [...files]
      for (const file of list) {
        const key = fileKey(file)
        if (seen.has(key)) continue
        seen.add(key)
        next.push(file)
      }
      if (next.length > MAX_FILES) {
        setError(`Upload at most ${MAX_FILES} files at a time.`)
        return
      }
      setFiles(next)
    },
    [files, clearResult],
  )

  const removeFile = useCallback(
    (key: string) => {
      clearResult()
      setFiles((prev) => prev.filter((f) => fileKey(f) !== key))
    },
    [clearResult],
  )

  const handleDrop = useCallback(
    (e: DragEvent<HTMLElement>) => {
      e.preventDefault()
      e.stopPropagation()
      setIsDragging(false)
      addFiles(e.dataTransfer.files)
    },
    [addFiles],
  )

  const counts = files.reduce(
    (acc, f) => {
      const kind = fileKind(f.name)
      if (kind) acc[kind] += 1
      return acc
    },
    { workbook: 0, pdf: 0, zip: 0 } as Record<FileKind, number>,
  )
  // Zips can hold the workbook and/or PDFs, so only loose uploads are checked up front.
  const missingHint =
    counts.zip > 0
      ? null
      : counts.workbook === 0 && counts.pdf === 0
        ? null
        : counts.workbook === 0
          ? 'Add the Carton Numbers .xlsx workbook.'
          : counts.pdf === 0
            ? 'Add the Amazon box labels .pdf files.'
            : null
  const canStamp = files.length > 0 && !missingHint && !generating

  const handleStamp = useCallback(async () => {
    if (!files.length || generating) return
    setGenerating(true)
    clearResult()
    try {
      const result = await fbaBoxContentsApi.stampCartonNumbersBatch(files)
      setResultBlob(result.blob)
      setResultFilename(result.filename)
      setSuccess({
        filename: result.filename,
        fileCount: result.fileCount,
        boxCount: result.boxCount,
        stampedCount: result.stampedCount,
        shipments: result.shipments,
        unmatchedSheets: result.unmatchedSheets,
      })
      downloadBlob(result.blob, result.filename)
    } catch (err: unknown) {
      const ax = err as {
        response?: { data?: Blob | { detail?: string } }
        message?: string
      }
      let detail: string | undefined
      const data = ax.response?.data
      if (data instanceof Blob) {
        try {
          const text = await data.text()
          const parsed = JSON.parse(text) as { detail?: string }
          detail = parsed.detail
        } catch {
          detail = undefined
        }
      } else if (data && typeof data === 'object') {
        detail = data.detail
      }
      setError(detail || ax.message || 'Failed to stamp Carton Numbers onto the box labels.')
    } finally {
      setGenerating(false)
    }
  }, [files, generating, clearResult])

  const isPage = variant === 'page'

  return (
    <div
      className={
        isPage
          ? 'space-y-4 rounded-xl border border-gray-200 bg-white p-6 shadow-sm'
          : 'space-y-4 border-t border-gray-200 pt-6'
      }
    >
      <div>
        {isPage ? (
          <h1 className="text-base font-semibold text-gray-900">Stamp Carton Numbers on Labels</h1>
        ) : (
          <h3 className="text-base font-semibold text-gray-900">Stamp Carton Numbers on Labels</h3>
        )}
        <p className="mt-1 text-sm text-gray-600">
          Upload the Carton Numbers workbook and the Amazon box labels PDFs, loose or in a{' '}
          <strong>.zip</strong>. Each PDF is matched to the workbook tab for its shipment ID, and each page
          gets <strong>Carton#: …</strong> stamped by box number (B1, B2, …). Several PDFs download as one
          .zip.
        </p>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div>
      )}
      {success && (
        <div className="space-y-2 rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800">
          <p>
            Downloaded <strong>{success.filename}</strong> ({success.fileCount} PDF
            {success.fileCount === 1 ? '' : 's'}, {success.stampedCount} of {success.boxCount} box
            {success.boxCount === 1 ? '' : 'es'} stamped).
          </p>
          {success.shipments.length > 0 && (
            <ul className="grid gap-x-4 gap-y-0.5 text-xs sm:grid-cols-2">
              {success.shipments.map((s) => (
                <li key={s.shipmentId}>
                  <span className="font-mono">{s.shipmentId}</span>: {s.stampedCount} box
                  {s.stampedCount === 1 ? '' : 'es'}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {success && success.unmatchedSheets.length > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          No box labels PDF was uploaded for workbook tab
          {success.unmatchedSheets.length === 1 ? '' : 's'}:{' '}
          <span className="font-mono">{success.unmatchedSheets.join(', ')}</span>
        </div>
      )}

      <div
        className={`rounded-xl border-2 border-dashed p-5 text-center transition-colors ${
          isDragging ? 'border-indigo-500 bg-indigo-50' : 'border-gray-300 bg-gray-50 hover:border-gray-400'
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
          Drag and drop the <strong>.xlsx</strong>, <strong>.pdf</strong> files, or a <strong>.zip</strong> here,
          or
        </p>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={ACCEPTED}
          className="hidden"
          onChange={(e) => {
            addFiles(e.target.files)
            if (inputRef.current) inputRef.current.value = ''
          }}
        />
        <button
          type="button"
          className="mt-2 rounded-lg bg-white px-3 py-1.5 text-sm font-medium text-gray-800 ring-1 ring-gray-300 hover:bg-gray-50"
          onClick={() => inputRef.current?.click()}
        >
          Choose files
        </button>
        {files.length === 0 && <p className="mt-2 text-xs text-gray-400">No files selected</p>}
      </div>

      {files.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs text-gray-600">
            {files.length} file{files.length === 1 ? '' : 's'} selected
            {counts.workbook > 0 && ` · ${counts.workbook} workbook${counts.workbook === 1 ? '' : 's'}`}
            {counts.pdf > 0 && ` · ${counts.pdf} PDF${counts.pdf === 1 ? '' : 's'}`}
            {counts.zip > 0 && ` · ${counts.zip} zip${counts.zip === 1 ? '' : 's'}`}
          </p>
          <ul className="max-h-60 divide-y divide-gray-100 overflow-y-auto rounded-lg border border-gray-200 bg-white">
            {files.map((file) => {
              const kind = fileKind(file.name) as FileKind
              const key = fileKey(file)
              return (
                <li key={key} className="flex items-center gap-3 px-3 py-2 text-sm">
                  <span
                    className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium ring-1 ${KIND_BADGE[kind]}`}
                  >
                    {KIND_LABEL[kind]}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-gray-800" title={file.name}>
                    {file.name}
                  </span>
                  <span className="shrink-0 text-xs text-gray-400">{formatSize(file.size)}</span>
                  <button
                    type="button"
                    onClick={() => removeFile(key)}
                    disabled={generating}
                    className="shrink-0 rounded px-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700 disabled:opacity-50"
                    aria-label={`Remove ${file.name}`}
                  >
                    ×
                  </button>
                </li>
              )
            })}
          </ul>
          {missingHint && <p className="text-xs text-amber-700">{missingHint}</p>}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={!canStamp}
          onClick={() => void handleStamp()}
          className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
        >
          {generating ? 'Stamping…' : 'Stamp & download'}
        </button>
        {resultBlob && (
          <button
            type="button"
            onClick={() => downloadBlob(resultBlob, resultFilename)}
            className="rounded-md border border-sky-200 bg-sky-50 px-4 py-2 text-sm font-medium text-sky-800 hover:bg-sky-100"
          >
            Download again
          </button>
        )}
        {files.length > 0 && (
          <button
            type="button"
            onClick={reset}
            disabled={generating}
            className="rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          >
            Clear
          </button>
        )}
      </div>
    </div>
  )
}
