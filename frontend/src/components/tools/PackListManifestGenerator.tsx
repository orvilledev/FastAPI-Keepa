import { useCallback, useRef, useState, type DragEvent } from 'react'
import { packListManifestApi } from '../../services/api'
import { auditAction } from '../../lib/auditEvents'

const ACCEPTED =
  '.xlsx,.xlsm,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,' +
  'application/vnd.ms-excel.sheet.macroEnabled.12'

/** Exact packing-sheet template served from `frontend/public/templates/`. */
export const PACK_LIST_MANIFEST_TEMPLATE_FILENAME = 'AMZ MANIFEST INPUT(TEMPLATE).xlsx'
export const TRANSFER_ORDER_TEMPLATE_FILENAME = 'NETSUITE TRANSFER ORDER INPUT(TEMPLATE).xlsx'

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

function templateUrl(filename: string): string {
  const base = import.meta.env.BASE_URL || '/'
  const root = base.endsWith('/') ? base : `${base}/`
  return `${root}templates/${encodeURIComponent(filename)}`
}

type ManifestSummary = {
  filename: string
  fileCount: number
  primaryVendor: string
  skuCount: number
  totalUnits: number
}

type TransferOrderSummary = {
  filename: string
  orderCount: number
  rowCount: number
  skuCount: number
  primaryVendor: string
}

function isExcelFile(file: File): boolean {
  const name = file.name.toLowerCase()
  return name.endsWith('.xlsx') || name.endsWith('.xlsm')
}

export default function PackListManifestGenerator() {
  const [file, setFile] = useState<File | null>(null)
  const [isDragging, setIsDragging] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<ManifestSummary | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const [toFile, setToFile] = useState<File | null>(null)
  const [toDragging, setToDragging] = useState(false)
  const [toGenerating, setToGenerating] = useState(false)
  const [toError, setToError] = useState<string | null>(null)
  const [toSuccess, setToSuccess] = useState<TransferOrderSummary | null>(null)
  const toFileInputRef = useRef<HTMLInputElement>(null)

  const reset = useCallback(() => {
    setFile(null)
    setError(null)
    setSuccess(null)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }, [])

  const resetTransferOrder = useCallback(() => {
    setToFile(null)
    setToError(null)
    setToSuccess(null)
    if (toFileInputRef.current) toFileInputRef.current.value = ''
  }, [])

  const acceptFile = useCallback((incoming: File | null | undefined) => {
    setError(null)
    setSuccess(null)
    if (!incoming) return
    if (!isExcelFile(incoming)) {
      setError('Only .xlsx Excel files are supported.')
      setFile(null)
      return
    }
    setFile(incoming)
  }, [])

  const acceptTransferOrderFile = useCallback((incoming: File | null | undefined) => {
    setToError(null)
    setToSuccess(null)
    if (!incoming) return
    if (!isExcelFile(incoming)) {
      setToError('Only .xlsx Excel files are supported.')
      setToFile(null)
      return
    }
    setToFile(incoming)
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

  const handleTransferOrderDrop = useCallback(
    (e: DragEvent<HTMLElement>) => {
      e.preventDefault()
      e.stopPropagation()
      setToDragging(false)
      acceptTransferOrderFile(e.dataTransfer.files?.[0])
    },
    [acceptTransferOrderFile],
  )

  const handleGenerate = useCallback(async () => {
    if (!file || generating) return
    setGenerating(true)
    setError(null)
    setSuccess(null)
    try {
      const result = await packListManifestApi.generate(file)
      downloadBlob(result.blob, result.filename)
      setSuccess({
        filename: result.filename,
        fileCount: result.fileCount,
        primaryVendor: result.primaryVendor,
        skuCount: result.skuCount,
        totalUnits: result.totalUnits,
      })
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { detail?: string } }; message?: string })?.response?.data
          ?.detail ||
        (err as { message?: string })?.message ||
        'Failed to generate pack list manifests.'
      setError(typeof msg === 'string' ? msg : 'Failed to generate pack list manifests.')
    } finally {
      setGenerating(false)
    }
  }, [file, generating])

  const handleGenerateTransferOrder = useCallback(async () => {
    if (!toFile || toGenerating) return
    setToGenerating(true)
    setToError(null)
    setToSuccess(null)
    try {
      const result = await packListManifestApi.generateTransferOrder(toFile)
      downloadBlob(result.blob, result.filename)
      setToSuccess({
        filename: result.filename,
        orderCount: result.orderCount,
        rowCount: result.rowCount,
        skuCount: result.skuCount,
        primaryVendor: result.primaryVendor,
      })
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { detail?: string } }; message?: string })?.response?.data
          ?.detail ||
        (err as { message?: string })?.message ||
        'Failed to generate the NetSuite Transfer Order workbook.'
      setToError(
        typeof msg === 'string' ? msg : 'Failed to generate the NetSuite Transfer Order workbook.',
      )
    } finally {
      setToGenerating(false)
    }
  }, [toFile, toGenerating])

  const handleDownloadTemplate = useCallback(async () => {
    setError(null)
    try {
      const response = await fetch(templateUrl(PACK_LIST_MANIFEST_TEMPLATE_FILENAME))
      if (!response.ok) {
        throw new Error('Template file could not be downloaded.')
      }
      const blob = await response.blob()
      downloadBlob(blob, PACK_LIST_MANIFEST_TEMPLATE_FILENAME)
      auditAction(
        'pack_list_manifest.template_download',
        `Downloaded ${PACK_LIST_MANIFEST_TEMPLATE_FILENAME}`,
      )
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to download template.'
      setError(msg)
    }
  }, [])

  const handleDownloadTransferOrderTemplate = useCallback(async () => {
    setToError(null)
    try {
      const response = await fetch(templateUrl(TRANSFER_ORDER_TEMPLATE_FILENAME))
      if (!response.ok) {
        throw new Error('Template file could not be downloaded.')
      }
      const blob = await response.blob()
      downloadBlob(blob, TRANSFER_ORDER_TEMPLATE_FILENAME)
      auditAction(
        'pack_list_manifest.transfer_order_template_download',
        `Downloaded ${TRANSFER_ORDER_TEMPLATE_FILENAME}`,
      )
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to download template.'
      setToError(msg)
    }
  }, [])

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Pack List and Manifest Generator</h1>
          <p className="mt-1 text-sm text-gray-600">
            Upload a packing sheet to build Amazon Send to Amazon FBA manifest workbooks — one file
            per Vendor, Opt/Plc, and Pack Group — packaged as a zip. Use the Transfer Order upload
            below to build the NetSuite import workbook from the same packing-sheet columns.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void handleDownloadTemplate()}
          className="shrink-0 rounded-lg border border-sky-200 bg-sky-50 px-4 py-2 text-sm font-medium text-sky-800 hover:bg-sky-100"
        >
          Download Template
        </button>
      </header>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          {error}
        </div>
      )}
      {success && (
        <div className="rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800">
          Downloaded <strong>{success.filename}</strong>
          {success.fileCount > 0 && (
            <>
              {' '}
              ({success.fileCount} manifest{success.fileCount === 1 ? '' : 's'}, {success.skuCount}{' '}
              SKU{success.skuCount === 1 ? '' : 's'}, {success.totalUnits} units for{' '}
              {success.primaryVendor}).
            </>
          )}
        </div>
      )}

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
          Drag and drop a <strong>.xlsx</strong> packing sheet here, or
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
            disabled={!file || generating}
            onClick={() => void handleGenerate()}
            className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            {generating ? 'Generating…' : 'Generate manifests zip'}
          </button>
          {file && (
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
      </section>

      <section className="rounded-lg border border-gray-200 bg-white p-4 text-sm text-gray-600">
        <h2 className="font-semibold text-gray-900">Expected columns</h2>
        <p className="mt-1">
          UPC Code, Vendor, Opt/Plc, Needs Labels?, Employee, Qty Per Box(Netsuite), Total
          QTY(Manifest), Pack Group #, Amazon Link
        </p>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>Pack Group # is forward-filled; start each group with a number in that column.</li>
          <li>Rows split by Vendor, Opt/Plc, and Pack Group #. OPT and PLC stay in separate files.</li>
          <li>Merchant SKU is the UPC Code value. Quantity is Total QTY(Manifest).</li>
          <li>Duplicate SKUs in the same group are combined (quantities summed).</li>
          <li>
            Output files are named like <code>VENDOR OPT 1 M.D.YY.xlsx</code> inside{' '}
            <code>AMZ MANIFEST OUTPUT.zip</code>, using Amazon&apos;s Send to Amazon sheet tabs.
          </li>
        </ul>
      </section>

      <header className="flex flex-col gap-3 border-t border-gray-200 pt-6 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-xl font-bold text-gray-900">NetSuite Transfer Order</h2>
          <p className="mt-1 text-sm text-gray-600">
            Upload the NetSuite Transfer Order packing sheet to download{' '}
            <strong>NETSUITE TRANSFER ORDER OUTPUT.xlsx</strong> with tabs TRANSFER ORDER IMPORT and
            Sheet1.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void handleDownloadTransferOrderTemplate()}
          className="shrink-0 rounded-lg border border-sky-200 bg-sky-50 px-4 py-2 text-sm font-medium text-sky-800 hover:bg-sky-100"
        >
          Download Transfer Order Template
        </button>
      </header>

      {toError && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          {toError}
        </div>
      )}
      {toSuccess && (
        <div className="rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800">
          Downloaded <strong>{toSuccess.filename}</strong>
          {toSuccess.orderCount > 0 && (
            <>
              {' '}
              ({toSuccess.orderCount} transfer order{toSuccess.orderCount === 1 ? '' : 's'},{' '}
              {toSuccess.rowCount} row{toSuccess.rowCount === 1 ? '' : 's'}, {toSuccess.skuCount} SKU
              {toSuccess.skuCount === 1 ? '' : 's'} for {toSuccess.primaryVendor}).
            </>
          )}
        </div>
      )}

      <section
        className={`rounded-xl border-2 border-dashed p-8 text-center transition-colors ${
          toDragging
            ? 'border-indigo-500 bg-indigo-50'
            : 'border-gray-300 bg-white hover:border-gray-400'
        }`}
        onDragOver={(e) => {
          e.preventDefault()
          e.stopPropagation()
          setToDragging(true)
        }}
        onDragLeave={(e) => {
          e.preventDefault()
          e.stopPropagation()
          setToDragging(false)
        }}
        onDrop={handleTransferOrderDrop}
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
          Drag and drop a <strong>.xlsx</strong> Transfer Order packing sheet here, or
        </p>
        <button
          type="button"
          onClick={() => toFileInputRef.current?.click()}
          className="mt-2 inline-flex items-center rounded-md bg-[#404040] px-4 py-2 text-sm font-medium text-white hover:bg-black"
        >
          Upload Transfer Order
        </button>
        <input
          ref={toFileInputRef}
          type="file"
          accept={ACCEPTED}
          className="hidden"
          onChange={(e) => {
            acceptTransferOrderFile(e.target.files?.[0])
            if (toFileInputRef.current) toFileInputRef.current.value = ''
          }}
        />

        {toFile && (
          <p className="mt-4 text-sm text-gray-800">
            Selected: <span className="font-medium">{toFile.name}</span>
          </p>
        )}

        <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            disabled={!toFile || toGenerating}
            onClick={() => void handleGenerateTransferOrder()}
            className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            {toGenerating ? 'Generating…' : 'Generate Transfer Order'}
          </button>
          {toFile && (
            <button
              type="button"
              onClick={resetTransferOrder}
              disabled={toGenerating}
              className="rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
            >
              Clear
            </button>
          )}
        </div>
      </section>

      <section className="rounded-lg border border-gray-200 bg-white p-4 text-sm text-gray-600">
        <h2 className="font-semibold text-gray-900">Transfer Order rules</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>Pack Group # is forward-filled; rows split by Vendor, Opt/Plc, and Pack Group #.</li>
          <li>
            Opt/Plc decides the transfer-order count: each OPT pack group gets 5 identical TOs, and
            each PLC pack group gets 1 TO. QTY is Qty Per Box.
          </li>
          <li>
            OPT orders are named like <code>VENDOR OPT 1 1 OF 5 M.D.YY NEEDS LABELS</code>. PLC
            orders omit the <code>1 OF 1</code> segment.
          </li>
          <li>
            Employee is written as on the Sheet1 lookup list. From Location is FULFILLMENT CENTER, To
            Location is AMAZON FBA, and Amazon Link goes in Amazon Shipment Status.
          </li>
        </ul>
      </section>
    </div>
  )
}
