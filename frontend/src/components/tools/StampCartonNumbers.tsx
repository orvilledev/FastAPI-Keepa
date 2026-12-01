import { useCallback, useRef, useState, type DragEvent } from 'react'
import { fbaBoxContentsApi } from '../../services/api'
import { useUser } from '../../contexts/UserContext'
import { canAccessStampCartonNumbers } from '../../lib/stampCartonNumbersAccess'

const ACCEPTED =
  '.xls,.xlsx,.xlsm,application/vnd.ms-excel,' +
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,' +
  'application/vnd.ms-excel.sheet.macroEnabled.12'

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

type StampCartonsSummary = {
  filename: string
  boxCount: number
  stampedCount: number
  shipmentId: string
}

type FileSlotProps = {
  label: string
  file: File | null
  onFile: (file: File | null) => void
  onInvalid?: (message: string) => void
  accept?: string
  acceptPattern?: RegExp
  acceptHint?: string
  invalidMessage?: string
}

function FileSlot({
  label,
  file,
  onFile,
  onInvalid,
  accept = ACCEPTED,
  acceptPattern = /\.(xls|xlsx|xlsm)$/i,
  acceptHint = '.xlsx',
  invalidMessage = 'Only .xls or .xlsx Excel files are supported.',
}: FileSlotProps) {
  const [isDragging, setIsDragging] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const acceptFile = useCallback(
    (incoming: File | null | undefined) => {
      if (!incoming) return
      if (!acceptPattern.test(incoming.name)) {
        onInvalid?.(invalidMessage)
        onFile(null)
        return
      }
      onFile(incoming)
    },
    [onFile, onInvalid, acceptPattern, invalidMessage],
  )

  const handleDrop = useCallback(
    (e: DragEvent<HTMLElement>) => {
      e.preventDefault()
      e.stopPropagation()
      setIsDragging(false)
      acceptFile(e.dataTransfer.files?.[0])
    },
    [acceptFile],
  )

  return (
    <div className="space-y-2">
      <h4 className="text-sm font-semibold text-gray-900">{label}</h4>
      <div
        className={`rounded-xl border-2 border-dashed p-5 text-center transition-colors ${
          isDragging
            ? 'border-indigo-500 bg-indigo-50'
            : 'border-gray-300 bg-gray-50 hover:border-gray-400'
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
          Drag and drop a <strong>{acceptHint}</strong> here, or
        </p>
        <input
          ref={inputRef}
          type="file"
          accept={accept}
          className="hidden"
          onChange={(e) => {
            acceptFile(e.target.files?.[0])
            if (inputRef.current) inputRef.current.value = ''
          }}
        />
        <button
          type="button"
          className="mt-2 rounded-lg bg-white px-3 py-1.5 text-sm font-medium text-gray-800 ring-1 ring-gray-300 hover:bg-gray-50"
          onClick={() => inputRef.current?.click()}
        >
          Choose file
        </button>
        {file ? (
          <p className="mt-2 truncate text-xs text-gray-700" title={file.name}>
            Selected: <strong>{file.name}</strong>
          </p>
        ) : (
          <p className="mt-2 text-xs text-gray-400">No file selected</p>
        )}
      </div>
    </div>
  )
}

export default function StampCartonNumbers() {
  const { isSuperadmin, userInfoLoading, userInfo, authUser } = useUser()
  const canUse = canAccessStampCartonNumbers(userInfo?.email || authUser?.email, isSuperadmin)

  const [cartonFile, setCartonFile] = useState<File | null>(null)
  const [labelsFile, setLabelsFile] = useState<File | null>(null)
  const [generating, setGenerating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<StampCartonsSummary | null>(null)
  const [resultBlob, setResultBlob] = useState<Blob | null>(null)
  const [resultFilename, setResultFilename] = useState('labels-stamped.pdf')

  const clearResult = useCallback(() => {
    setError(null)
    setSuccess(null)
    setResultBlob(null)
  }, [])

  const reset = useCallback(() => {
    setCartonFile(null)
    setLabelsFile(null)
    clearResult()
  }, [clearResult])

  const handleStamp = useCallback(async () => {
    if (!cartonFile || !labelsFile || generating) return
    setGenerating(true)
    clearResult()
    try {
      const result = await fbaBoxContentsApi.stampObz2CartonNumbers(cartonFile, labelsFile)
      setResultBlob(result.blob)
      setResultFilename(result.filename)
      setSuccess({
        filename: result.filename,
        boxCount: result.boxCount,
        stampedCount: result.stampedCount,
        shipmentId: result.shipmentId,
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
  }, [cartonFile, labelsFile, generating, clearResult])

  if (userInfoLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-[#404040] border-t-transparent" />
      </div>
    )
  }

  if (!canUse) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center px-4">
        <div className="max-w-sm rounded-2xl border border-gray-200 bg-white p-8 text-center shadow-sm">
          <h2 className="text-lg font-semibold text-gray-900">Access restricted</h2>
          <p className="mt-2 text-sm text-gray-600">This tool is limited to authorized users.</p>
        </div>
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-3xl">
      <div className="space-y-4 rounded-xl border border-gray-200 bg-white p-6 shadow-sm">
        <div>
          <h1 className="text-base font-semibold text-gray-900">Stamp Carton Numbers on Labels</h1>
          <p className="mt-1 text-sm text-gray-600">
            Upload the Carton Numbers workbook and the Amazon box labels PDF. Each page gets{' '}
            <strong>Carton#: …</strong> stamped by box number (B1, B2, …).
          </p>
        </div>

        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
            {error}
          </div>
        )}
        {success && (
          <div className="rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800">
            Downloaded <strong>{success.filename}</strong> ({success.stampedCount} of {success.boxCount}{' '}
            box{success.boxCount === 1 ? '' : 'es'} stamped
            {success.shipmentId ? `, ${success.shipmentId}` : ''}).
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <FileSlot
            label="1. Carton Numbers"
            file={cartonFile}
            onFile={(f) => {
              clearResult()
              setCartonFile(f)
            }}
            onInvalid={setError}
            accept={ACCEPTED}
            acceptPattern={/\.(xlsx|xlsm)$/i}
            acceptHint=".xlsx"
            invalidMessage="Upload the Carton Numbers .xlsx workbook."
          />
          <FileSlot
            label="2. Box labels PDF"
            file={labelsFile}
            onFile={(f) => {
              clearResult()
              setLabelsFile(f)
            }}
            onInvalid={setError}
            accept=".pdf,application/pdf"
            acceptPattern={/\.pdf$/i}
            acceptHint=".pdf"
            invalidMessage="Upload the Amazon box labels .pdf."
          />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={!cartonFile || !labelsFile || generating}
            onClick={() => void handleStamp()}
            className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            {generating ? 'Stamping…' : 'Stamp & download PDF'}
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
          {(cartonFile || labelsFile) && (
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
    </div>
  )
}
