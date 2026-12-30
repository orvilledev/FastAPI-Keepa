import { useCallback, useEffect, useRef, useState } from 'react'
import { grCatalogApi } from '../../services/api'
import { useUser } from '../../contexts/UserContext'
import { canAccessGrCatalog } from '../../lib/grCatalogAccess'
import type { GrCatalogImportResult, GrCatalogRecord } from '../../types'

const PAGE_SIZE = 50
const ACCEPTED =
  '.xlsx,.xlsm,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const TEMPLATE_NAME = 'GRS_Catalog_Template.xlsx'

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

function formatPrice(value: string | number | null | undefined): string {
  if (value == null || value === '') return '—'
  const num = typeof value === 'number' ? value : Number(value)
  if (Number.isNaN(num)) return String(value)
  return num.toLocaleString(undefined, {
    minimumFractionDigits: 0,
    maximumFractionDigits: 4,
  })
}

export default function GrCatalogPage() {
  const { isSuperadmin, userInfoLoading, userInfo, authUser } = useUser()
  const canUse = canAccessGrCatalog(
    userInfo?.email || authUser?.email,
    isSuperadmin,
  )

  const [items, setItems] = useState<GrCatalogRecord[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(0)
  const [search, setSearch] = useState('')
  const [searchInput, setSearchInput] = useState('')
  const [loading, setLoading] = useState(true)
  const [importing, setImporting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [refreshToken, setRefreshToken] = useState(0)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const loadRequestId = useRef(0)

  const loadRecords = useCallback(async () => {
    const requestId = ++loadRequestId.current
    setLoading(true)
    setError(null)
    try {
      const response = await grCatalogApi.list(
        PAGE_SIZE,
        page * PAGE_SIZE,
        search || undefined,
      )
      if (requestId !== loadRequestId.current) return
      setItems(response.items)
      setTotal(response.total)
    } catch (err: unknown) {
      if (requestId !== loadRequestId.current) return
      const detail =
        (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      setError(typeof detail === 'string' ? detail : 'Failed to load GRS Catalog')
      setItems([])
      setTotal(0)
    } finally {
      if (requestId === loadRequestId.current) {
        setLoading(false)
      }
    }
  }, [page, search])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearch(searchInput.trim())
      setPage(0)
    }, 300)
    return () => window.clearTimeout(timer)
  }, [searchInput])

  useEffect(() => {
    if (userInfoLoading || !canUse) return
    void loadRecords()
  }, [userInfoLoading, canUse, loadRecords, refreshToken])

  const handleDownloadTemplate = async () => {
    setError(null)
    try {
      const blob = await grCatalogApi.downloadTemplate()
      downloadBlob(blob, TEMPLATE_NAME)
    } catch (err: unknown) {
      const detail =
        (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      setError(typeof detail === 'string' ? detail : 'Failed to download template')
    }
  }

  const handleImport = async (file: File) => {
    const confirmed = window.confirm(
      'Upload will replace the entire GRS Catalog with the rows extracted from this file. Continue?',
    )
    if (!confirmed) {
      if (fileInputRef.current) fileInputRef.current.value = ''
      return
    }

    setImporting(true)
    setError(null)
    setMessage(null)
    try {
      const result: GrCatalogImportResult = await grCatalogApi.importFile(file)
      setMessage(
        `Imported ${result.imported.toLocaleString()} row(s)` +
          (result.invalid ? ` (${result.invalid.toLocaleString()} skipped)` : '') +
          '. Previous records were replaced.' +
          (result.label_details_saved === false
            ? ' Style, color, and size were not saved, so Grade & Resell SKUs cannot print yet: run add_gr_catalog_label_details.sql in Supabase, then upload again.'
            : ''),
      )
      setPage(0)
      setSearch('')
      setSearchInput('')
      setRefreshToken((n) => n + 1)
    } catch (err: unknown) {
      const detail =
        (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      setError(typeof detail === 'string' ? detail : 'Import failed')
    } finally {
      setImporting(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  if (userInfoLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="text-gray-500">Loading…</div>
      </div>
    )
  }

  if (!canUse) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="text-center">
          <div className="text-4xl mb-4">🔒</div>
          <h2 className="text-2xl font-bold text-gray-900 mb-2">Access Restricted</h2>
          <p className="text-gray-600">You do not have access to the GRS Catalog.</p>
        </div>
      </div>
    )
  }

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900 dark:text-slate-100">
          GRS Catalog
        </h1>
        <p className="mt-1 text-sm text-gray-600 dark:text-content-muted">
          Searchable Grade and Resell list. Download the template — it is the same GRS workbook
          used for upload. Upload that file as-is; only External ID (column A), UPC Code
          (column C), Vendor (column D), Name (column N), and Price (column R) are extracted,
          plus Style (E), Color (F), and Size (J) for the Grade &amp; Resell SKUs label.
        </p>
      </div>

      <section className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm dark:border-border dark:bg-surface">
        <input
          ref={fileInputRef}
          type="file"
          accept={ACCEPTED}
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0]
            if (file) void handleImport(file)
          }}
        />
        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => void handleDownloadTemplate()}
            className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50 dark:border-border dark:bg-surface-muted dark:text-slate-100"
          >
            Download template
          </button>
          <button
            type="button"
            disabled={importing}
            onClick={() => fileInputRef.current?.click()}
            className="rounded-lg bg-[#404040] px-4 py-2 text-sm font-medium text-white hover:bg-[#303030] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {importing ? 'Importing…' : 'Upload catalog file'}
          </button>
        </div>
        <p className="mt-2 text-xs text-gray-500">
          Template is the same GRS workbook as the upload file. Import replaces all existing
          catalog rows.
        </p>
      </section>

      {message && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
          {message}
        </div>
      )}
      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
          {error}
        </div>
      )}

      <section className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm dark:border-border dark:bg-surface">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-200 px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold text-gray-800 dark:text-slate-100">Records</h2>
            <p className="text-xs text-gray-500">{total.toLocaleString()} total</p>
          </div>
          <input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search External ID, UPC, vendor, name…"
            className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-[#404040] focus:ring-1 focus:ring-[#404040] sm:w-80 dark:border-border dark:bg-surface-muted"
          />
        </div>

        <div className="app-table-scroll overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead>
              <tr className="border-b border-gray-200 bg-white text-left text-xs font-semibold uppercase tracking-wide text-gray-500">
                <th className="px-3 py-3 whitespace-nowrap">External ID</th>
                <th className="px-3 py-3 whitespace-nowrap">UPC Code</th>
                <th className="px-3 py-3 whitespace-nowrap">Vendor</th>
                <th className="px-3 py-3 whitespace-nowrap">Name</th>
                <th className="px-3 py-3 whitespace-nowrap">Price</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {loading ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-gray-500">
                    Loading GRS Catalog…
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-gray-500">
                    {search
                      ? 'No rows match your search.'
                      : 'No records yet. Upload the GRS workbook or the GRS Catalog template to populate this list.'}
                  </td>
                </tr>
              ) : (
                items.map((row) => (
                  <tr key={row.id} className="hover:bg-gray-50 dark:hover:bg-surface-muted">
                    <td className="px-3 py-2 font-mono text-xs text-gray-800 dark:text-slate-200">
                      {row.external_id || '—'}
                    </td>
                    <td className="px-3 py-2 font-mono text-xs text-gray-800 dark:text-slate-200">
                      {row.upc_code || '—'}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap text-gray-800 dark:text-slate-200">
                      {row.vendor || '—'}
                    </td>
                    <td className="px-3 py-2 text-gray-800 dark:text-slate-200">
                      {row.name || '—'}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap text-gray-800 dark:text-slate-200">
                      {formatPrice(row.price)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {total > 0 && (
          <div className="flex items-center justify-between gap-3 border-t border-gray-200 px-4 py-3 text-sm">
            <button
              type="button"
              disabled={page <= 0 || loading}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              className="rounded-md border border-gray-300 px-3 py-1.5 disabled:opacity-50"
            >
              Previous
            </button>
            <span className="text-gray-600">
              Page {page + 1} of {totalPages}
            </span>
            <button
              type="button"
              disabled={page + 1 >= totalPages || loading}
              onClick={() => setPage((p) => p + 1)}
              className="rounded-md border border-gray-300 px-3 py-1.5 disabled:opacity-50"
            >
              Next
            </button>
          </div>
        )}
      </section>
    </div>
  )
}
