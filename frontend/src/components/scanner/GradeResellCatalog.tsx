import { useCallback, useEffect, useRef, useState } from 'react'
import { grCatalogApi } from '../../services/api'
import type { GrCatalogRecord } from '../../types'
import { formatGradeResellPrice } from '../../utils/gradeResellLabel'

const PAGE_SIZE = 50
const COLUMN_COUNT = 6
const ACCEPTED =
  '.xlsx,.xlsm,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const TEMPLATE_NAME = 'GRS_Catalog_Template.xlsx'
const EXPORT_NAME = 'GRS_Catalog.xlsx'

type GradeResellCatalogProps = {
  /** Put this UPC in the scan field. */
  onSelectScan: (upc: string) => void
  /** The catalog changed, so anything already looked up may be out of date. */
  onImported: () => void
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

function apiErrorDetail(err: unknown, fallback: string): string {
  const detail = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail
  return typeof detail === 'string' && detail.trim() ? detail : fallback
}

/** GRS Catalog: import card and collapsible list, placed like Label Station's catalog. */
export default function GradeResellCatalog({ onSelectScan, onImported }: GradeResellCatalogProps) {
  const [open, setOpen] = useState(false)
  const [items, setItems] = useState<GrCatalogRecord[]>([])
  const [total, setTotal] = useState(0)
  /** Rows in the whole catalog, whatever the current search. */
  const [catalogCount, setCatalogCount] = useState<number | null>(null)
  const [page, setPage] = useState(0)
  const [search, setSearch] = useState('')
  const [searchInput, setSearchInput] = useState('')
  const [loading, setLoading] = useState(true)
  const [listError, setListError] = useState<string | null>(null)
  const [refreshToken, setRefreshToken] = useState(0)
  const [importing, setImporting] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [importMessage, setImportMessage] = useState<string | null>(null)
  const [importWarning, setImportWarning] = useState<string | null>(null)
  const [importError, setImportError] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const loadRequestId = useRef(0)

  const loadRecords = useCallback(async () => {
    const requestId = ++loadRequestId.current
    setLoading(true)
    setListError(null)
    try {
      const response = await grCatalogApi.list(PAGE_SIZE, page * PAGE_SIZE, search || undefined)
      if (requestId !== loadRequestId.current) return
      setItems(response.items)
      setTotal(response.total)
      if (!search) setCatalogCount(response.total)
    } catch (err: unknown) {
      if (requestId !== loadRequestId.current) return
      setListError(apiErrorDetail(err, 'Failed to load GRS Catalog'))
      setItems([])
      setTotal(0)
    } finally {
      if (requestId === loadRequestId.current) setLoading(false)
    }
  }, [page, search])

  // The row count shows while the list is collapsed.
  useEffect(() => {
    let cancelled = false
    grCatalogApi
      .list(1, 0)
      .then((response) => {
        if (!cancelled) setCatalogCount(response.total)
      })
      .catch(() => {
        // Opening the list shows the error; the count is only a hint.
      })
    return () => {
      cancelled = true
    }
  }, [refreshToken])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearch(searchInput.trim())
      setPage(0)
    }, 300)
    return () => window.clearTimeout(timer)
  }, [searchInput])

  // Collapsed by default, so rows are only fetched once the list is opened.
  useEffect(() => {
    if (!open) return
    void loadRecords()
  }, [open, loadRecords, refreshToken])

  const handleDownloadTemplate = async () => {
    setImportError(null)
    try {
      downloadBlob(await grCatalogApi.downloadTemplate(), TEMPLATE_NAME)
    } catch (err: unknown) {
      setImportError(apiErrorDetail(err, 'Failed to download template'))
    }
  }

  const handleDownloadAll = async () => {
    setDownloading(true)
    setImportError(null)
    try {
      downloadBlob(await grCatalogApi.downloadAll(), EXPORT_NAME)
    } catch (err: unknown) {
      setImportError(apiErrorDetail(err, 'Failed to download the GRS Catalog'))
    } finally {
      setDownloading(false)
    }
  }

  const handleImport = async (file: File) => {
    const confirmed = window.confirm(
      'Rows already in the GRS Catalog (same External ID) will be updated from this file, and new rows will be added. All other rows stay. Continue?',
    )
    if (!confirmed) {
      if (fileInputRef.current) fileInputRef.current.value = ''
      return
    }

    setImporting(true)
    setImportError(null)
    setImportMessage(null)
    setImportWarning(null)
    try {
      const result = await grCatalogApi.importFile(file)
      setImportMessage(
        `Upload complete: ${result.added.toLocaleString()} added, ${result.updated.toLocaleString()} updated` +
          (result.invalid ? `, ${result.invalid.toLocaleString()} skipped` : '') +
          '. All other rows were kept.' +
          (result.label_details_saved === false
            ? ' Style, color, and size were not saved, so labels cannot print yet: run add_gr_catalog_label_details.sql in Supabase, then upload again.'
            : ''),
      )
      if (result.shared_upcs.length > 0) {
        const shown = result.shared_upcs.slice(0, 5).join(', ')
        const more = result.shared_upcs.length - 5
        setImportWarning(
          `These UPCs are now on more than one External ID, so they cannot be scanned: ${shown}` +
            (more > 0 ? ` and ${more.toLocaleString()} more` : '') +
            '. To fix this, correct the workbook, use Delete all catalog, then upload all your GRS files again.',
        )
      }
      setPage(0)
      setSearch('')
      setSearchInput('')
      setRefreshToken((n) => n + 1)
      onImported()
    } catch (err: unknown) {
      setImportError(apiErrorDetail(err, 'Import failed'))
    } finally {
      setImporting(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  const handleDeleteAll = async () => {
    const confirmed = window.confirm(
      'Delete all GRS Catalog rows? Labels cannot print until you upload the workbook again. This cannot be undone.',
    )
    if (!confirmed) return

    setDeleting(true)
    setImportError(null)
    setImportMessage(null)
    setImportWarning(null)
    try {
      const result = await grCatalogApi.deleteAll()
      setImportMessage(
        result.deleted === 1
          ? 'Deleted 1 row. The GRS Catalog is empty.'
          : `Deleted ${result.deleted.toLocaleString()} rows. The GRS Catalog is empty.`,
      )
      setItems([])
      setTotal(0)
      setCatalogCount(0)
      setPage(0)
      setSearch('')
      setSearchInput('')
      setRefreshToken((n) => n + 1)
      onImported()
    } catch (err: unknown) {
      setImportError(apiErrorDetail(err, 'Failed to delete the GRS Catalog'))
    } finally {
      setDeleting(false)
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const catalogBusy = importing || deleting || downloading
  const catalogEmpty = catalogCount === 0

  return (
    <>
      {/* Catalog import */}
      <section className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm space-y-3">
        <h2 className="text-sm font-semibold text-gray-800">Import GRS Catalog</h2>
        <p className="text-xs text-gray-600">
          The template is the same GRS workbook used for upload, so upload that file as-is. External
          ID (column A), UPC Code (C), Vendor (D), Style (E), Color (F), Size (J), Name (K), and
          Price (R) are extracted. Rows with the same External ID are updated, new rows are added, and
          all other rows stay.
        </p>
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
            className="rounded-lg border border-sky-200 bg-sky-50 px-4 py-2 text-sm font-medium text-sky-800 hover:bg-sky-100"
          >
            Download template
          </button>
          <button
            type="button"
            disabled={catalogBusy || catalogEmpty}
            onClick={() => void handleDownloadAll()}
            className="rounded-lg border border-sky-200 bg-sky-50 px-4 py-2 text-sm font-medium text-sky-800 hover:bg-sky-100 disabled:opacity-50"
          >
            {downloading ? 'Downloading…' : 'Download All GRS Catalog'}
          </button>
          <button
            type="button"
            disabled={catalogBusy}
            onClick={() => fileInputRef.current?.click()}
            className="rounded-lg border border-emerald-300 bg-emerald-50 px-4 py-2 text-sm font-medium text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
          >
            {importing ? 'Importing…' : 'Upload catalog file'}
          </button>
          <button
            type="button"
            disabled={catalogBusy || catalogEmpty}
            onClick={() => void handleDeleteAll()}
            className="rounded-lg border border-red-300 bg-red-50 px-4 py-2 text-sm font-medium text-red-800 hover:bg-red-100 disabled:opacity-50"
          >
            {deleting ? 'Deleting…' : 'Delete all catalog'}
          </button>
        </div>
        {importMessage && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
            {importMessage}
          </div>
        )}
        {importWarning && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            {importWarning}
          </div>
        )}
        {importError && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
            {importError}
          </div>
        )}
      </section>

      {/* Catalog list */}
      <section className="rounded-xl border border-gray-200 bg-white shadow-sm overflow-hidden">
        <h2>
          <button
            type="button"
            onClick={() => setOpen((prev) => !prev)}
            aria-expanded={open}
            aria-controls="gr-catalog-panel"
            className={`flex w-full items-center justify-between gap-3 bg-gray-50 px-4 py-3 text-left hover:bg-gray-100 ${
              open ? 'border-b border-gray-200' : ''
            }`}
          >
            <span className="block">
              <span className="block text-sm font-semibold text-gray-800">GRS Catalog</span>
              <span className="mt-0.5 block text-xs font-normal text-gray-600">
                Grade and Resell rows used for the labels.
                {catalogCount !== null && (
                  <span className="ml-1 font-medium">{catalogCount.toLocaleString()} total</span>
                )}
              </span>
            </span>
            <svg
              className={`w-5 h-5 shrink-0 text-gray-500 transition-transform duration-200 ${
                open ? 'rotate-180' : ''
              }`}
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
              aria-hidden="true"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
            </svg>
          </button>
        </h2>

        <div id="gr-catalog-panel" hidden={!open}>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-200 px-4 py-3">
            <label htmlFor="gr-catalog-search" className="sr-only">
              Search GRS Catalog
            </label>
            <input
              id="gr-catalog-search"
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search External ID, UPC, vendor, name…"
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-[#404040] focus:ring-1 focus:ring-[#404040] sm:w-80"
            />
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={catalogBusy || catalogEmpty}
                onClick={() => void handleDownloadAll()}
                className="rounded-lg border border-sky-200 bg-sky-50 px-4 py-2 text-sm font-medium text-sky-800 hover:bg-sky-100 disabled:opacity-50"
              >
                {downloading ? 'Downloading…' : 'Download All GRS Catalog'}
              </button>
              <button
                type="button"
                disabled={catalogBusy || catalogEmpty}
                onClick={() => void handleDeleteAll()}
                className="rounded-lg border border-red-300 bg-red-50 px-4 py-2 text-sm font-medium text-red-800 hover:bg-red-100 disabled:opacity-50"
              >
                {deleting ? 'Deleting…' : 'Delete all catalog'}
              </button>
            </div>
          </div>

          {listError && (
            <div className="mx-4 my-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
              {listError}
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="border-b border-gray-200 bg-white text-left text-xs font-semibold uppercase tracking-wide text-gray-500">
                  <th className="px-3 py-3 whitespace-nowrap">External ID</th>
                  <th className="px-3 py-3 whitespace-nowrap">UPC Code</th>
                  <th className="px-3 py-3 whitespace-nowrap">Vendor</th>
                  <th className="px-3 py-3 whitespace-nowrap">Name</th>
                  <th className="px-3 py-3 whitespace-nowrap">Price</th>
                  <th className="px-3 py-3 whitespace-nowrap text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {loading ? (
                  <tr>
                    <td colSpan={COLUMN_COUNT} className="px-4 py-8 text-center text-gray-500">
                      Loading GRS Catalog…
                    </td>
                  </tr>
                ) : items.length === 0 ? (
                  <tr>
                    <td colSpan={COLUMN_COUNT} className="px-4 py-8 text-center text-gray-500">
                      {listError
                        ? 'Could not load the catalog.'
                        : search
                          ? 'No rows match your search.'
                          : 'No records yet. Upload the GRS workbook above.'}
                    </td>
                  </tr>
                ) : (
                  items.map((row) => (
                    <tr key={row.id} className="hover:bg-gray-50/80">
                      <td className="px-3 py-2 font-mono text-xs text-gray-800 whitespace-nowrap">
                        {row.external_id || '—'}
                      </td>
                      <td className="px-3 py-2 font-mono text-xs text-gray-900 whitespace-nowrap">
                        {row.upc_code || '—'}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap text-gray-800">{row.vendor || '—'}</td>
                      <td className="px-3 py-2 text-gray-800">{row.name || '—'}</td>
                      <td className="px-3 py-2 whitespace-nowrap text-gray-800">
                        {formatGradeResellPrice(Number(row.price)) || '—'}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <button
                          type="button"
                          onClick={() => onSelectScan(row.upc_code)}
                          className="text-xs font-medium text-[#404040] hover:underline"
                        >
                          Scan
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {total > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-200 bg-gray-50/80 px-4 py-3 text-sm text-gray-600">
              <span>
                Page {page + 1} of {totalPages}
                <span className="text-gray-400 mx-1">·</span>
                Showing {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, total)} of{' '}
                {total.toLocaleString()}
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={page === 0 || loading}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                  className="rounded border border-gray-300 bg-white px-3 py-1 text-sm hover:bg-gray-50 disabled:opacity-40"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={page >= totalPages - 1 || loading}
                  onClick={() => setPage((p) => p + 1)}
                  className="rounded border border-gray-300 bg-white px-3 py-1 text-sm hover:bg-gray-50 disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      </section>
    </>
  )
}
