import { useCallback, useRef, useState, type DragEvent } from 'react'
import { buildUggPivotWorkbook, UggPivotError, type UggPivotResult } from '../../utils/uggPivotWorkbook'

const ACCEPTED =
  '.xlsx,.xlsm,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,' +
  'application/vnd.ms-excel.sheet.macroEnabled.12'

const ALLOWED_SUFFIXES = ['.xlsx', '.xlsm']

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

function isSupported(file: File) {
  const name = file.name.toLowerCase()
  return ALLOWED_SUFFIXES.some((suffix) => name.endsWith(suffix))
}

export default function UggPivot() {
  const [file, setFile] = useState<File | null>(null)
  const [isDragging, setIsDragging] = useState(false)
  const [building, setBuilding] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<UggPivotResult | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const pickFile = useCallback((incoming: File[]) => {
    setResult(null)
    if (incoming.length === 0) return
    const supported = incoming.find(isSupported)
    if (!supported) {
      setError('Only .xlsx or .xlsm files are supported.')
      return
    }
    setError(
      incoming.length > 1
        ? 'Only one workbook is used at a time. The first .xlsx file was kept.'
        : null,
    )
    setFile(supported)
  }, [])

  const handleDrop = useCallback(
    (e: DragEvent<HTMLElement>) => {
      e.preventDefault()
      e.stopPropagation()
      setIsDragging(false)
      pickFile(Array.from(e.dataTransfer.files || []))
    },
    [pickFile],
  )

  const reset = useCallback(() => {
    setFile(null)
    setError(null)
    setResult(null)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }, [])

  const handleDownload = useCallback(async () => {
    if (building || !file) return
    if (result) {
      downloadBlob(result.blob, result.filename)
      return
    }
    setBuilding(true)
    setError(null)
    try {
      const built = await buildUggPivotWorkbook(file)
      setResult(built)
      downloadBlob(built.blob, built.filename)
    } catch (err: unknown) {
      const msg =
        err instanceof UggPivotError
          ? err.message
          : (err as { message?: string })?.message
      setError(msg || 'Failed to build the UGG Pivot output.')
    } finally {
      setBuilding(false)
    }
  }, [building, file, result])

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <header>
        <h1 className="text-2xl font-bold text-gray-900">UGG Pivot</h1>
        <p className="mt-1 text-sm text-gray-600">
          Upload the FBAINV REPORTS workbook. The tool finds the dated FBA INV and FBA AGE sheets
          and downloads the same FNSKU pivot file as before.
        </p>
      </header>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div>
      )}
      {result && (
        <div className="rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800">
          Downloaded <strong>{result.filename}</strong>
          {result.sheets.length > 0 && (
            <>
              {' '}
              —{' '}
              {result.sheets
                .map(
                  (sheet) =>
                    `${sheet.name} (${sheet.rowCount.toLocaleString()} rows)`,
                )
                .join('; ')}
              .
            </>
          )}
        </div>
      )}

      <section
        className={`rounded-xl border-2 border-dashed p-8 text-center transition-colors ${
          isDragging ? 'border-indigo-500 bg-indigo-50' : 'border-gray-300 bg-white hover:border-gray-400'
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
          Drag and drop the <strong>FBAINV REPORTS</strong> <strong>.xlsx</strong> workbook here,
          or upload it.
        </p>
        <input
          ref={fileInputRef}
          type="file"
          accept={ACCEPTED}
          className="hidden"
          onChange={(e) => {
            pickFile(Array.from(e.target.files || []))
            if (fileInputRef.current) fileInputRef.current.value = ''
          }}
        />
        <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={building}
            className="inline-flex items-center rounded-md bg-[#404040] px-4 py-2 text-sm font-medium text-white hover:bg-black disabled:opacity-50"
          >
            Upload
          </button>
          <button
            type="button"
            disabled={!file || building}
            onClick={() => void handleDownload()}
            className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            {building ? 'Building…' : 'Download'}
          </button>
          {file && (
            <button
              type="button"
              onClick={reset}
              disabled={building}
              className="rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
            >
              Clear
            </button>
          )}
        </div>

        {file ? (
          <p
            className="mx-auto mt-5 max-w-lg truncate rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-left text-sm text-gray-800"
            title={file.name}
          >
            {file.name}
          </p>
        ) : (
          <p className="mt-4 text-xs text-gray-400">No file selected</p>
        )}
      </section>

      <section className="rounded-lg border border-gray-200 bg-white p-4 text-sm text-gray-600">
        <h2 className="font-semibold text-gray-900">What the upload needs</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>
            An <strong>FBAINV REPORTS</strong> workbook whose sheet names include the report date,
            such as <strong>FBA INV 12.28.26</strong> and <strong>FBA AGE 12.28.26</strong>. The
            date can change from file to file.
          </li>
          <li>
            The <strong>FBA AGE</strong> sheet needs <strong>fnsku</strong> and the six{' '}
            <strong>inv-age-*</strong> columns.
          </li>
          <li>
            The <strong>FBA INV</strong> sheet needs <strong>fnsku</strong> and the AFN quantity
            columns (fulfillable, unsellable, reserved, total, inbound, researching, onhand,
            fc-transfer, and related fields).
          </li>
        </ul>
        <h2 className="mt-4 font-semibold text-gray-900">What the download contains</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>
            Tabs named like the source sheets with <strong>PIVOT</strong> appended (for example,{' '}
            <strong>FBA AGE 12.28.26 PIVOT</strong> and <strong>FBA INV 12.28.26 PIVOT</strong>).
          </li>
          <li>
            Each sheet pivots by <strong>fnsku</strong> (Row Labels), sorted A–Z, with Sum of the
            age or AFN quantity fields.
          </li>
          <li>
            A <strong>(blank)</strong> row and a <strong>Grand Total</strong> row at the bottom,
            matching the Excel pivot layout.
          </li>
        </ul>
      </section>
    </div>
  )
}
