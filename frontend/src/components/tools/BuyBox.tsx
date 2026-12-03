import { useCallback, useRef, useState, type DragEvent } from 'react'
import { buyBoxApi, type BuyBoxResult } from '../../services/api'

const ACCEPTED = '.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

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

export default function BuyBox() {
  const [file, setFile] = useState<File | null>(null)
  const [isDragging, setIsDragging] = useState(false)
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<BuyBoxResult | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const pickFile = useCallback((incoming: File[]) => {
    setResult(null)
    if (incoming.length === 0) return
    const supported = incoming.find((item) => item.name.toLowerCase().endsWith('.xlsx'))
    if (!supported) {
      setError('Only .xlsx files are supported.')
      return
    }
    setError(incoming.length > 1 ? 'Only one workbook is used at a time. The first .xlsx file was kept.' : null)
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
    if (checking || !file) return
    if (result) {
      downloadBlob(result.blob, result.filename)
      return
    }
    setChecking(true)
    setError(null)
    try {
      const built = await buyBoxApi.check(file)
      setResult(built)
      downloadBlob(built.blob, built.filename)
    } catch (err: unknown) {
      const msg = (err as { message?: string })?.message
      setError(msg || 'Failed to check the Buy Box workbook.')
    } finally {
      setChecking(false)
    }
  }, [checking, file, result])

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <header>
        <h1 className="text-2xl font-bold text-gray-900">Buy Box</h1>
        <p className="mt-1 text-sm text-gray-600">
          Upload the Buy Box listing workbook. Each Amazon link is checked for Amazon&apos;s High
          price notice, and the download is <strong>Buy Box.xlsx</strong> with the row colors and
          Action column filled in.
        </p>
      </header>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div>
      )}
      {result && (
        <div className="rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800">
          Downloaded <strong>{result.filename}</strong> — {result.rowCount.toLocaleString()} listing
          {result.rowCount === 1 ? '' : 's'}. High price: {result.highPriceCount.toLocaleString()}.
          No High price: {result.clearCount.toLocaleString()}.
          {result.uncheckedCount > 0
            ? ` Could not check: ${result.uncheckedCount.toLocaleString()}.`
            : ''}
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
          Drag and drop the Buy Box <strong>.xlsx</strong> upload here, or choose it.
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
            disabled={checking}
            className="inline-flex items-center rounded-md bg-[#404040] px-4 py-2 text-sm font-medium text-white hover:bg-black disabled:opacity-50"
          >
            Upload
          </button>
          <button
            type="button"
            disabled={!file || checking}
            onClick={() => void handleDownload()}
            className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            {checking ? 'Checking Amazon…' : 'Download'}
          </button>
          {file && (
            <button
              type="button"
              onClick={reset}
              disabled={checking}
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
        {checking && (
          <p className="mt-3 text-xs text-gray-500">
            Opening each Amazon listing. A longer list can take a few minutes.
          </p>
        )}
      </section>

      <section className="rounded-lg border border-gray-200 bg-white p-4 text-sm text-gray-600">
        <h2 className="font-semibold text-gray-900">What the upload needs</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>
            Columns <strong>AMZ Link</strong>, <strong>ASIN</strong>, <strong>AMZ Price</strong>,{' '}
            <strong>Competitive External Price</strong>, and <strong>Your Price</strong>. Action can
            be blank.
          </li>
          <li>Each AMZ Link should be the Amazon product page for that listing.</li>
        </ul>
        <h2 className="mt-4 font-semibold text-gray-900">What the download contains</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>The same rows, saved as Buy Box.xlsx.</li>
          <li>
            <span className="inline-block rounded px-1.5 py-0.5" style={{ backgroundColor: '#00B0F0' }}>
              Cyan
            </span>{' '}
            and Action <strong>Open case to restore buy box</strong> when Amazon shows High price.
          </li>
          <li>
            <span className="inline-block rounded px-1.5 py-0.5" style={{ backgroundColor: '#92D050' }}>
              Green
            </span>{' '}
            and Action <strong>Correct/Remove from the list</strong> when the page does not show High
            price.
          </li>
          <li>
            A page that could not be opened stays uncolored, with Action{' '}
            <strong>Could not check Amazon page</strong>.
          </li>
        </ul>
      </section>
    </div>
  )
}
