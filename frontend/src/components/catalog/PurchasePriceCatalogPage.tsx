import { useCallback, useEffect, useRef, useState } from 'react'
import { purchasePriceCatalogApi } from '../../services/api'
import { useUser } from '../../contexts/UserContext'
import { canAccessPurchasePriceCatalog } from '../../lib/purchasePriceCatalogAccess'
import type {
  PurchasePriceCatalogImportResult,
  PurchasePriceCatalogRecord,
} from '../../types'

const PAGE_SIZE = 50
const ACCEPTED =
  '.xlsx,.xlsm,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const TEMPLATE_NAME = 'Purchase_Price_Catalog_Template.xlsx'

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

function priceToDraft(value: string | number | null | undefined): string {
  if (value == null || value === '') return ''
  const num = typeof value === 'number' ? value : Number(value)
  if (Number.isNaN(num)) return String(value)
  return String(num)
}

export default function PurchasePriceCatalogPage() {
  const { isSuperadmin, userInfoLoading, userInfo, authUser } = useUser()
  const canUse = canAccessPurchasePriceCatalog(
    userInfo?.email || authUser?.email,
    isSuperadmin,
  )

  const [items, setItems] = useState<PurchasePriceCatalogRecord[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(0)
  const [search, setSearch] = useState('')
  const [searchInput, setSearchInput] = useState('')
  const [loading, setLoading] = useState(true)
  const [importing, setImporting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [refreshToken, setRefreshToken] = useState(0)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editDraft, setEditDraft] = useState('')
  const [savingId, setSavingId] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const editInputRef = useRef<HTMLInputElement>(null)
  const loadRequestId = useRef(0)

  const loadRecords = useCallback(async () => {
    const requestId = ++loadRequestId.current
    setLoading(true)
    setError(null)
    try {
      const response = await purchasePriceCatalogApi.list(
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
      setError(typeof detail === 'string' ? detail : 'Failed to load Purchase Price Catalog')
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
    setEditingId(null)
    setEditDraft('')
    void loadRecords()
  }, [userInfoLoading, canUse, loadRecords, refreshToken])

  useEffect(() => {
    if (!editingId) return
    window.setTimeout(() => editInputRef.current?.select(), 0)
  }, [editingId])

  const startEditPrice = (row: PurchasePriceCatalogRecord) => {
    setError(null)
    setMessage(null)
    setEditingId(row.id)
    setEditDraft(priceToDraft(row.purchase_price))
  }

  const cancelEditPrice = () => {
    setEditingId(null)
    setEditDraft('')
  }

  const saveEditPrice = async (row: PurchasePriceCatalogRecord) => {
    const trimmed = editDraft.trim()
    const nextPrice = Number(trimmed)
    if (!trimmed || Number.isNaN(nextPrice) || nextPrice < 0) {
      setError('Enter a valid purchase price (0 or greater).')
      return
    }
    const current = Number(row.purchase_price)
    if (!Number.isNaN(current) && current === nextPrice) {
      cancelEditPrice()
      return
    }

    setSavingId(row.id)
    setError(null)
    setMessage(null)
    try {
      const updated = await purchasePriceCatalogApi.updatePrice(row.id, nextPrice)
      setItems((prev) => prev.map((item) => (item.id === row.id ? updated : item)))
      setMessage(`Updated purchase price for ${updated.item} to ${formatPrice(updated.purchase_price)}.`)
      cancelEditPrice()
    } catch (err: unknown) {
      const detail =
        (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      setError(typeof detail === 'string' ? detail : 'Failed to update purchase price')
    } finally {
      setSavingId(null)
    }
  }

  const handleDownloadTemplate = async () => {
    setError(null)
    try {
      const blob = await purchasePriceCatalogApi.downloadTemplate()
      downloadBlob(blob, TEMPLATE_NAME)
    } catch (err: unknown) {
      const detail =
        (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      setError(typeof detail === 'string' ? detail : 'Failed to download template')
    }
  }

  const handleImport = async (file: File) => {
    const confirmed = window.confirm(
      'Upload will replace the entire Purchase Price Catalog with the rows in this file. Continue?',
    )
    if (!confirmed) {
      if (fileInputRef.current) fileInputRef.current.value = ''
      return
    }

    setImporting(true)
    setError(null)
    setMessage(null)
    try {
      const result: PurchasePriceCatalogImportResult =
        await purchasePriceCatalogApi.importFile(file)
      setMessage(
        `Imported ${result.imported.toLocaleString()} row(s)` +
          (result.invalid ? ` (${result.invalid.toLocaleString()} skipped)` : '') +
          '. Previous records were replaced.',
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
          <p className="text-gray-600">You do not have access to the Purchase Price Catalog.</p>
        </div>
      </div>
    )
  }

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900 dark:text-slate-100">
          Purchase Price Catalog
        </h1>
        <p className="mt-1 text-sm text-gray-600 dark:text-content-muted">
          Searchable Item + Purchase Price list. Upload an FBAINVREPORTFC / NetSuite export
          (columns: Item, Purchase Price) to replace the full catalog, or edit a price inline.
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
            {importing ? 'Importing… (large files can take a few minutes)' : 'Upload catalog file'}
          </button>
        </div>
        <p className="mt-2 text-xs text-gray-500">
          Required columns: Item, Purchase Price. Import replaces all existing catalog rows.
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
            placeholder="Search Item…"
            className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-[#404040] focus:ring-1 focus:ring-[#404040] sm:w-80 dark:border-border dark:bg-surface-muted"
          />
        </div>

        <div className="app-table-scroll overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead>
              <tr className="border-b border-gray-200 bg-white text-left text-xs font-semibold uppercase tracking-wide text-gray-500">
                <th className="px-3 py-3 whitespace-nowrap">Item</th>
                <th className="px-3 py-3 whitespace-nowrap">Purchase Price</th>
                <th className="px-3 py-3 whitespace-nowrap">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {loading ? (
                <tr>
                  <td colSpan={3} className="px-4 py-8 text-center text-gray-500">
                    Loading Purchase Price Catalog…
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={3} className="px-4 py-8 text-center text-gray-500">
                    {search
                      ? 'No rows match your search.'
                      : 'No records yet. Upload the Item + Purchase Price spreadsheet to populate this list.'}
                  </td>
                </tr>
              ) : (
                items.map((row) => {
                  const isEditing = editingId === row.id
                  const isSaving = savingId === row.id
                  return (
                    <tr key={row.id} className="hover:bg-gray-50 dark:hover:bg-surface-muted">
                      <td className="px-3 py-2 font-mono text-xs text-gray-800 dark:text-slate-200">
                        {row.item || '—'}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap text-gray-800 dark:text-slate-200">
                        {isEditing ? (
                          <input
                            ref={editInputRef}
                            type="number"
                            min={0}
                            step="any"
                            value={editDraft}
                            disabled={isSaving}
                            onChange={(e) => setEditDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault()
                                void saveEditPrice(row)
                              }
                              if (e.key === 'Escape') {
                                e.preventDefault()
                                cancelEditPrice()
                              }
                            }}
                            className="w-28 rounded-md border border-gray-300 px-2 py-1.5 text-sm focus:border-[#404040] focus:outline-none focus:ring-1 focus:ring-[#404040] disabled:opacity-60 dark:border-border dark:bg-surface-muted"
                            aria-label={`Purchase price for ${row.item}`}
                          />
                        ) : (
                          formatPrice(row.purchase_price)
                        )}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        {isEditing ? (
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              disabled={isSaving}
                              onClick={() => void saveEditPrice(row)}
                              className="rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                            >
                              {isSaving ? 'Saving…' : 'Save'}
                            </button>
                            <button
                              type="button"
                              disabled={isSaving}
                              onClick={cancelEditPrice}
                              className="rounded-md border border-gray-300 bg-white px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 dark:border-border dark:bg-surface-muted dark:text-slate-100"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={savingId !== null}
                            onClick={() => startEditPrice(row)}
                            className="rounded-md border border-gray-300 bg-white px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 dark:border-border dark:bg-surface-muted dark:text-slate-100"
                          >
                            Edit
                          </button>
                        )}
                      </td>
                    </tr>
                  )
                })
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
