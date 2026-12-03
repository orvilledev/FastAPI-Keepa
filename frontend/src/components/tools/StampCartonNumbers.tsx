import { useCallback, useState } from 'react'
import { useUser } from '../../contexts/UserContext'
import { canAccessStampCartonNumbers } from '../../lib/stampCartonNumbersAccess'
import StampCartonNumbersPanel from './StampCartonNumbersPanel'

/** Exact Carton Numbers workbook served from `frontend/public/templates/`. */
export const STAMP_CARTON_NUMBERS_TEMPLATE_FILENAME = 'Carton Number - template.xlsx'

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

function templateUrl(): string {
  const base = import.meta.env.BASE_URL || '/'
  const root = base.endsWith('/') ? base : `${base}/`
  return `${root}templates/${encodeURIComponent(STAMP_CARTON_NUMBERS_TEMPLATE_FILENAME)}`
}

export default function StampCartonNumbers() {
  const { isSuperadmin, userInfoLoading, userInfo, authUser } = useUser()
  const canUse = canAccessStampCartonNumbers(userInfo?.email || authUser?.email, isSuperadmin)
  const [templateError, setTemplateError] = useState<string | null>(null)
  const [downloadingTemplate, setDownloadingTemplate] = useState(false)

  const handleDownloadTemplate = useCallback(async () => {
    if (downloadingTemplate) return
    setDownloadingTemplate(true)
    setTemplateError(null)
    try {
      const response = await fetch(templateUrl())
      if (!response.ok) {
        throw new Error('Template file could not be downloaded.')
      }
      const blob = await response.blob()
      downloadBlob(blob, STAMP_CARTON_NUMBERS_TEMPLATE_FILENAME)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to download template.'
      setTemplateError(msg)
    } finally {
      setDownloadingTemplate(false)
    }
  }, [downloadingTemplate])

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
    <div className="mx-auto max-w-3xl space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-gray-600">
          Need a starting workbook? Download the Carton Numbers template, rename the sheet to your
          FBA shipment ID, then fill in Carton# / SSCC / Box Number rows.
        </p>
        <button
          type="button"
          onClick={() => void handleDownloadTemplate()}
          disabled={downloadingTemplate}
          className="shrink-0 rounded-lg border border-sky-200 bg-sky-50 px-4 py-2 text-sm font-medium text-sky-800 hover:bg-sky-100 disabled:opacity-50"
        >
          {downloadingTemplate ? 'Downloading…' : 'Download Template'}
        </button>
      </div>
      {templateError && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          {templateError}
        </div>
      )}
      <StampCartonNumbersPanel variant="page" />
    </div>
  )
}
