import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
  type InputHTMLAttributes,
} from 'react'
import { auditAction } from '../../lib/auditEvents'
import { useUser } from '../../contexts/UserContext'
import { canAccessDimensioner } from '../../lib/dimensionerAccess'
import { canAccessLtlLabelFormatChecker } from '../../lib/ltlLabelFormatCheckerAccess'
import {
  FBA_SHIPMENT_PROGRESS_STATUSES,
  fbaShipmentLibraryApi,
  type FbaFnskuLabels,
  type FbaShipmentProgressStatus,
  type FbaShareUser,
  type FbaShipmentDetail,
  type FbaShipmentFolder,
  type FbaShipmentLine,
  type FbaShipmentUnit,
  type FbaShipmentUpload,
} from '../../services/api'
import {
  buildWarehouseLabelBatchPdfBlob,
  buildWarehouseLabelBatchZpl,
  getSelectedDpi,
  getSelectedLabelSize,
  getSelectedPrinter,
  getStoredCustomLabelText,
  saveSelectedPrinter,
  type WarehouseLabelPrintItem,
} from '../../utils/warehouseLabel'
import {
  isFnskuLabelDesignRemembered,
  resolveLabelIdMode,
  saveFnskuLabelDesignRemembered,
} from '../../utils/fbaLabelDesignPrefs'
import FnskuLabelDesignModal, { FnskuLabelDesignSummary } from './FnskuLabelDesign'
import FbaToolShortcutModal, { type FbaShortcutTool } from './FbaToolShortcutModal'

const PAGE_SIZE = 50
const LINE_PAGE_SIZE = 100
const FILTER_DELAY_MS = 300
const LIST_COLUMNS = 9
const ALL_SHIPMENTS = 'all'
const UNGROUPED_SHIPMENTS = 'ungrouped'
const FOLDER_VIEW_KEY = 'fba-shipment-folder-view'
type FolderViewMode = 'cards' | 'list' | 'compact'

function readFolderView(): FolderViewMode {
  try {
    const value = localStorage.getItem(FOLDER_VIEW_KEY)
    if (value === 'cards' || value === 'list' || value === 'compact') return value
  } catch {
    /* ignore */
  }
  return 'cards'
}

function digitsOnly(value: string): string {
  return value.replace(/\D/g, '').slice(0, 5)
}

let lastShipmentEditAt = 0

function noteShipmentEdit() {
  lastShipmentEditAt = Date.now()
}

function shipmentEditInProgress(): boolean {
  return Date.now() - lastShipmentEditAt < 1_000
}

function errorMessage(err: unknown, fallback: string): string {
  const detail = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail
  return typeof detail === 'string' && detail.trim() ? detail : fallback
}

function externalId(value: string): string {
  return value.replace(/^UPC:\s*/i, '').trim()
}

function statusClass(status: string): string {
  if (status === 'All Accounted') return 'bg-emerald-600 text-white'
  if (status === 'Overage') return 'bg-orange-600 text-white'
  if (status === 'Not in the list') return 'bg-red-600 text-white'
  return 'bg-amber-500 text-white'
}

function progressStatusClass(status: FbaShipmentProgressStatus): string {
  if (status === 'All Accounted') return 'border-green-700 bg-green-600 text-white'
  if (status === 'All Accounted with Overage') return 'border-red-700 bg-red-600 text-white'
  if (status === 'Ongoing') return 'border-yellow-500 bg-yellow-400 text-yellow-950'
  return 'border-gray-600 bg-gray-500 text-white'
}

function folderItemClass(view: FolderViewMode, selected: boolean): string {
  if (view === 'cards') {
    return selected
      ? 'flex min-h-[4.5rem] flex-col justify-between rounded-xl bg-white p-3 text-left shadow-sm ring-2 ring-[#5b6b3c]'
      : 'flex min-h-[4.5rem] flex-col justify-between rounded-xl bg-white/95 p-3 text-left ring-1 ring-white/25 transition hover:bg-white hover:shadow-sm'
  }
  if (view === 'list') {
    return selected
      ? 'flex w-full items-center gap-3 rounded-lg bg-white px-3 py-2.5 text-left text-gray-900 shadow-sm ring-2 ring-[#5b6b3c]'
      : 'flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-white/90 ring-1 ring-transparent transition hover:bg-white/10 hover:ring-white/20'
  }
  return selected
    ? 'inline-flex items-center gap-1.5 rounded-full bg-white px-3 py-1 text-sm font-medium text-[#404040] shadow-sm ring-2 ring-[#5b6b3c]'
    : 'inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-sm font-medium text-white ring-1 ring-white/25 hover:bg-white/25'
}

function FolderMark({ className = 'h-3.5 w-3.5 text-[#5b6b3c]' }: { className?: string }) {
  return (
    <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M2.8 6.2A1.8 1.8 0 0 1 4.6 4.4h2.7c.4 0 .8.2 1 .5l.7.9c.2.2.4.3.7.3h5.7a1.8 1.8 0 0 1 1.8 1.8v6.2a1.8 1.8 0 0 1-1.8 1.8H4.6a1.8 1.8 0 0 1-1.8-1.8V6.2Z" />
    </svg>
  )
}

function rowClass(line: FbaShipmentLine): string {
  if (line.not_in_list || line.status === 'Not in the list') return 'border-b border-red-200 bg-red-100 text-red-950'
  if (line.status === 'All Accounted') return 'border-b border-emerald-200 bg-emerald-100 text-emerald-950'
  if (line.status === 'Overage') return 'border-b border-orange-200 bg-orange-100 text-orange-950'
  return 'border-b border-amber-200 bg-amber-50 text-amber-950'
}

function formatWhen(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString()
}

function listedBoxNumber(value: string): number | undefined {
  const box = /^\d{1,5}$/.test(value.trim()) ? Number(value.trim()) : 0
  return box >= 1 && box <= 99999 ? box : undefined
}

function withCounted(line: FbaShipmentLine, counted: number): FbaShipmentLine {
  if (line.not_in_list) return { ...line, counted }
  const missing = Math.max(0, line.shipped - counted)
  const status = counted > line.shipped ? 'Overage' : counted === line.shipped ? 'All Accounted' : 'Missing Items'
  return { ...line, counted, missing, status }
}

function matchesSkuSearch(line: FbaShipmentLine, term: string): boolean {
  const needle = term.trim().toLowerCase()
  if (!needle) return true
  const sku = (line.merchant_sku || '').toLowerCase()
  const code = externalId(line.external_id || '').toLowerCase()
  return sku.includes(needle) || code.includes(needle)
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

function labelPrintItems(plan: FbaFnskuLabels): WarehouseLabelPrintItem[] {
  const items: WarehouseLabelPrintItem[] = []
  for (const box of plan.boxes) {
    for (const item of box.items) {
      let left = item.quantity
      while (left > 0) {
        const copies = Math.min(99, left)
        items.push({
          product: {
            upc: item.upc,
            sku: item.sku,
            fnsku: item.fnsku,
            style_name: item.style_name,
            condition: item.condition,
          },
          copies,
        })
        left -= copies
      }
    }
  }
  return items
}

async function printerForLabels(): Promise<string> {
  const saved = getSelectedPrinter()
  if (!window.desktop?.listPrinters) return saved
  const result = await window.desktop.listPrinters()
  const found = result.printers || []
  if (saved && found.some((printer) => printer.name === saved)) return saved
  const chosen = found.find((printer) => printer.isDefault)?.name || found[0]?.name || ''
  if (chosen) saveSelectedPrinter(chosen)
  return chosen
}

function boxScanNotice(barcode: string, box: number, inBox: number, shipment: FbaShipmentLine): string {
  const shipped = shipment.shipped
  const total = shipment.counted ?? 0
  let message = `${barcode} → Box ${box}: ${inBox} in this box. ${total} counted.`
  if (total > shipped) message += ` ${total - shipped} over.`
  else if (total < shipped) message += ` Missing ${shipped - total}.`
  return message
}

function DebouncedField({
  resetKey,
  sanitize,
  onCommit,
  ...rest
}: {
  resetKey: string
  sanitize?: (value: string) => string
  onCommit: (value: string) => void
} & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const [value, setValue] = useState('')
  const onCommitRef = useRef(onCommit)
  onCommitRef.current = onCommit
  useEffect(() => {
    setValue('')
  }, [resetKey])
  useEffect(() => {
    const timer = window.setTimeout(() => onCommitRef.current(value), FILTER_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [value])
  return (
    <input
      {...rest}
      value={value}
      autoComplete="off"
      onBlur={(event) => {
        if (!event.currentTarget.isConnected) return
        onCommitRef.current(value)
      }}
      onChange={(event) => {
        noteShipmentEdit()
        const next = sanitize ? sanitize(event.target.value) : event.target.value
        setValue(next)
      }}
    />
  )
}

function accessLabel(upload: Pick<FbaShipmentUpload, 'is_locked' | 'shared_with_everyone'>): string {
  if (upload.is_locked) return 'Locked'
  if (upload.shared_with_everyone === false) return 'Custom'
  return 'Shared'
}

const MAX_SCAN_QUANTITY = 9999

function ScanEntryForm({
  resetKey,
  scanning,
  boxError,
  onBoxNumberChange,
  onListedBoxChange,
  onScan,
}: {
  resetKey: string | null
  scanning: boolean
  boxError: string | null
  onBoxNumberChange: () => void
  onListedBoxChange: (box: number | undefined) => void
  onScan: (boxValue: number, code: string, quantity: number) => Promise<boolean>
}) {
  const [boxNumber, setBoxNumber] = useState('')
  const [quantity, setQuantity] = useState('1')
  const [barcode, setBarcode] = useState('')
  const boxRef = useRef<HTMLInputElement>(null)
  const qtyRef = useRef<HTMLInputElement>(null)
  const scanRef = useRef<HTMLInputElement>(null)
  const onListedBoxChangeRef = useRef(onListedBoxChange)
  onListedBoxChangeRef.current = onListedBoxChange
  useEffect(() => {
    setBoxNumber('')
    setQuantity('1')
    setBarcode('')
    onListedBoxChangeRef.current(undefined)
    if (resetKey) boxRef.current?.focus()
  }, [resetKey])
  useEffect(() => () => onListedBoxChangeRef.current(undefined), [])
  const boxValue = /^\d{1,5}$/.test(boxNumber.trim()) ? Number(boxNumber.trim()) : 0
  const boxReady = boxValue >= 1 && boxValue <= 99999
  const qtyValue = /^\d{1,4}$/.test(quantity.trim()) ? Number(quantity.trim()) : 0
  const qtyReady = qtyValue >= 1 && qtyValue <= MAX_SCAN_QUANTITY
  useEffect(() => {
    const listed = boxReady ? boxValue : undefined
    const timer = window.setTimeout(() => onListedBoxChangeRef.current(listed), listed == null ? 0 : FILTER_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [boxReady, boxValue, resetKey])
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const code = barcode.trim()
    if (!boxReady) {
      if (code) await onScan(0, code, qtyReady ? qtyValue : 1)
      boxRef.current?.focus()
      return
    }
    if (!qtyReady) {
      qtyRef.current?.focus()
      return
    }
    if (!code || scanning) return
    const counted = await onScan(boxValue, code, qtyValue)
    if (counted) setBarcode('')
    scanRef.current?.focus()
  }
  return (
    <form className="mt-4 flex flex-wrap items-end gap-3" onSubmit={(event) => void submit(event)}>
      {boxError && (
        <div className="basis-full rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {boxError}
        </div>
      )}
      <label className="block">
        <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-gray-600">
          Box number
        </span>
        <input
          ref={boxRef}
          value={boxNumber}
          onChange={(event) => {
            noteShipmentEdit()
            onBoxNumberChange()
            setBoxNumber(digitsOnly(event.target.value))
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              if (boxReady) scanRef.current?.focus()
            }
          }}
          inputMode="numeric"
          placeholder="e.g. 1"
          autoComplete="off"
          aria-label="Box number"
          className={`w-28 rounded-lg border px-3 py-2 text-center text-lg font-bold ${
            boxReady ? 'border-emerald-400 bg-emerald-50 text-emerald-900' : 'border-amber-400 bg-amber-50'
          }`}
        />
      </label>
      <label className="block">
        <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-gray-600">
          Qty
        </span>
        <input
          ref={qtyRef}
          value={quantity}
          onChange={(event) => {
            noteShipmentEdit()
            const next = digitsOnly(event.target.value).slice(0, 4)
            setQuantity(next)
          }}
          onBlur={() => {
            if (!qtyReady) setQuantity('1')
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              scanRef.current?.focus()
            }
          }}
          onFocus={(event) => event.currentTarget.select()}
          inputMode="numeric"
          placeholder="1"
          autoComplete="off"
          aria-label="Quantity"
          className={`w-20 rounded-lg border px-3 py-2 text-center text-lg font-bold ${
            qtyReady ? 'border-gray-300 bg-white text-gray-900' : 'border-amber-400 bg-amber-50'
          }`}
        />
      </label>
      <label className="block">
        <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-gray-600">
          Scan item
        </span>
        <input
          ref={scanRef}
          value={barcode}
          onChange={(event) => {
            noteShipmentEdit()
            setBarcode(event.target.value)
          }}
          placeholder="Scan UPC, SKU, or FNSKU"
          autoComplete="off"
          className="w-72 rounded-lg border border-gray-300 px-3 py-2 text-sm"
        />
      </label>
      <button
        type="submit"
        disabled={!barcode.trim() || !boxReady || !qtyReady || scanning}
        className="rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {scanning
          ? 'Counting…'
          : boxReady
            ? `Count ${qtyReady ? qtyValue : 1} into Box ${boxValue}`
            : `Count ${qtyReady ? qtyValue : 1}`}
      </button>
      <p className="basis-full text-xs text-gray-500">
        Type the box number first. Box numbers start at 1 and cannot skip, so box 3 is only allowed once
        box 2 exists. Scan the UPC, Merchant SKU, or printed FNSKU. Set Qty for how many units to count
        with one scan (default 1, max {MAX_SCAN_QUANTITY}).
        Every scan is placed in that box and listed on the Boxed tab of the report. Shipped stays the file
        quantity. Counts are shared, so scans by anyone on this shipment show for everyone.
        {boxReady
          ? ` The list below shows only items already counted into Box ${boxValue}.`
          : ''}
      </p>
    </form>
  )
}

export default function FbaShipmentLibrary() {
  const { userInfo, authUser, isSuperadmin } = useUser()
  const accountEmail = userInfo?.email || authUser?.email
  const canOpenDimensioner = canAccessDimensioner(accountEmail, isSuperadmin)
  const canOpenLtlLabelFormatChecker = canAccessLtlLabelFormatChecker(
    accountEmail,
    isSuperadmin,
  )
  const shortcutTools: FbaShortcutTool[] = [
    ...(canOpenDimensioner ? (['dimensioner'] as const) : []),
    ...(canOpenLtlLabelFormatChecker ? (['ltl-label-format-checker'] as const) : []),
  ]
  const [shortcutTool, setShortcutTool] = useState<FbaShortcutTool | null>(null)

  const [uploads, setUploads] = useState<FbaShipmentUpload[]>([])
  const [total, setTotal] = useState(0)
  const [offset, setOffset] = useState(0)
  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  const searchRef = useRef(search)
  searchRef.current = search
  const [mine, setMine] = useState(false)
  const [listView, setListView] = useState<'active' | 'archive' | 'trash'>('active')
  const [folders, setFolders] = useState<FbaShipmentFolder[]>([])
  const [ungroupedCount, setUngroupedCount] = useState(0)
  const [folderFilter, setFolderFilter] = useState(ALL_SHIPMENTS)
  const [folderView, setFolderView] = useState<FolderViewMode>(() => readFolderView())
  const [folderLoadError, setFolderLoadError] = useState<string | null>(null)
  const [showNewFolder, setShowNewFolder] = useState(false)
  const [folderNameDraft, setFolderNameDraft] = useState('')
  const [renamingFolder, setRenamingFolder] = useState(false)
  const [renameDraft, setRenameDraft] = useState('')
  const [folderBusy, setFolderBusy] = useState(false)
  const [movingFolder, setMovingFolder] = useState(false)
  const [savingStatusId, setSavingStatusId] = useState<string | null>(null)
  const [selectedUploadIds, setSelectedUploadIds] = useState<string[]>([])
  const [pendingDeleteFolder, setPendingDeleteFolder] = useState<FbaShipmentFolder | null>(null)
  const [pendingArchiveFolder, setPendingArchiveFolder] = useState<FbaShipmentFolder | null>(null)
  const [pendingArchive, setPendingArchive] = useState<FbaShipmentUpload | null>(null)
  const [archiveFolderId, setArchiveFolderId] = useState('')
  const [archiveError, setArchiveError] = useState<string | null>(null)
  const [archiving, setArchiving] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [duplicateUpload, setDuplicateUpload] = useState<string | null>(null)

  const [file, setFile] = useState<File | null>(null)
  const [isDragging, setIsDragging] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [downloadingTemplate, setDownloadingTemplate] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [selected, setSelected] = useState<FbaShipmentUpload | null>(null)
  const [nameDraft, setNameDraft] = useState('')
  const [nameDirty, setNameDirty] = useState(false)
  const [savingName, setSavingName] = useState(false)
  const [printingLabels, setPrintingLabels] = useState(false)
  const [labelDesignRemembered, setLabelDesignRemembered] = useState(isFnskuLabelDesignRemembered)
  const [labelDesignRevision, setLabelDesignRevision] = useState(0)
  const [labelDesignDialog, setLabelDesignDialog] = useState<
    { mode: 'print'; upload: FbaShipmentUpload } | { mode: 'edit' } | null
  >(null)
  const [lines, setLines] = useState<FbaShipmentLine[]>([])
  const [unknownLines, setUnknownLines] = useState<FbaShipmentLine[]>([])
  const [scanAlert, setScanAlert] = useState<string | null>(null)
  const [boxScanError, setBoxScanError] = useState<string | null>(null)
  const [shareTarget, setShareTarget] = useState<FbaShipmentUpload | null>(null)
  const [shareUsers, setShareUsers] = useState<FbaShareUser[]>([])
  const [shareEveryone, setShareEveryone] = useState(false)
  const [shareSelected, setShareSelected] = useState<string[]>([])
  const [shareQuery, setShareQuery] = useState('')
  const [shareLoading, setShareLoading] = useState(false)
  const [shareSaving, setShareSaving] = useState(false)
  const [shareFormError, setShareFormError] = useState<string | null>(null)
  const [lineTotal, setLineTotal] = useState(0)
  const [boxStored, setBoxStored] = useState<number | null>(null)
  const [lineOffset, setLineOffset] = useState(0)
  const [lineSearch, setLineSearch] = useState('')
  const [queryBox, setQueryBox] = useState<number | undefined>(undefined)
  const [scanBox, setScanBox] = useState<number | undefined>(undefined)
  const [shownBox, setShownBox] = useState<number | undefined>(undefined)
  const [lineOwnerId, setLineOwnerId] = useState<string | null>(null)
  const [fieldReset, setFieldReset] = useState(0)
  const [linesLoading, setLinesLoading] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [pendingRemove, setPendingRemove] = useState<
    { mode: 'trash' | 'purge'; upload: FbaShipmentUpload } | { mode: 'empty' } | null
  >(null)
  const [boxLineId, setBoxLineId] = useState<string | null>(null)
  const [boxUnits, setBoxUnits] = useState<FbaShipmentUnit[]>([])
  const [boxesLoading, setBoxesLoading] = useState(false)
  const [savingUnit, setSavingUnit] = useState<string | null>(null)
  const boxCache = useRef<Record<string, FbaShipmentUnit[]>>({})
  const openBoxLine = useRef<string | null>(null)
  const loadedSkuSearch = useRef<string | null>(null)
  const linesRequest = useRef(0)
  const queryBoxRef = useRef<number | undefined>(undefined)
  const scanBoxRef = useRef<number | undefined>(undefined)
  const shownBoxRef = useRef<number | undefined>(undefined)
  const lineSearchRef = useRef('')
  const linesLoadingRef = useRef(false)
  const unitBoxRefs = useRef<Record<string, HTMLInputElement | null>>({})
  const [scanning, setScanning] = useState(false)
  const [activeLineId, setActiveLineId] = useState<string | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)

  if (selectedId !== lineOwnerId) {
    setLineOwnerId(selectedId)
    linesRequest.current += 1
    queryBoxRef.current = undefined
    scanBoxRef.current = undefined
    lineSearchRef.current = ''
    setQueryBox(undefined)
    setScanBox(undefined)
    setLineSearch('')
    setLineOffset(0)
    setLinesLoading(Boolean(selectedId))
  }
  linesLoadingRef.current = linesLoading
  shownBoxRef.current = shownBox

  const loadUploads = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const folder =
        folderFilter === UNGROUPED_SHIPMENTS
          ? { ungrouped: true }
          : folderFilter !== ALL_SHIPMENTS
            ? { id: folderFilter }
            : undefined
      const result = await fbaShipmentLibraryApi.list(PAGE_SIZE, offset, search, mine, listView, folder)
      setUploads(result.items)
      setTotal(result.total)
    } catch (err) {
      setError(errorMessage(err, 'Failed to load stored shipments.'))
    } finally {
      setLoading(false)
    }
  }, [folderFilter, listView, mine, offset, refreshKey, search])

  const loadFolders = useCallback(async () => {
    try {
      const result = await fbaShipmentLibraryApi.listFolders(mine, listView)
      setFolders(result.folders)
      setUngroupedCount(result.ungrouped_count)
      setFolderLoadError(null)
      setFolderFilter((current) =>
        current !== ALL_SHIPMENTS &&
        current !== UNGROUPED_SHIPMENTS &&
        !result.folders.some((folder) => folder.id === current)
          ? ALL_SHIPMENTS
          : current,
      )
    } catch (err) {
      setFolderLoadError(errorMessage(err, 'Folders could not be loaded.'))
    }
  }, [listView, mine, refreshKey])

  useEffect(() => {
    void loadUploads()
  }, [loadUploads])

  // Live list search: apply after a short pause so each keystroke does not hit the API.
  useEffect(() => {
    const next = searchInput.trim()
    const timer = window.setTimeout(() => {
      if (searchRef.current === next) return
      setOffset(0)
      setSearch(next)
    }, FILTER_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [searchInput])

  useEffect(() => {
    void loadFolders()
  }, [loadFolders])

  useEffect(() => {
    setSelectedUploadIds((current) => {
      const next = current.filter((id) => uploads.some((item) => item.id === id))
      return next.length === current.length ? current : next
    })
  }, [uploads])

  // The scan box is where the next unit goes, and it also narrows the list to units packed in that box.
  // The box filter above the table wins when it has a number.
  const requestedBox = queryBox ?? scanBox
  const rowsAreForBox = shownBox === requestedBox
  const boxForList = requestedBox
  const tableColumns = boxForList != null ? 5 : 7
  const visibleUnknownLines = useMemo(
    () =>
      unknownLines.filter(
        (line) => matchesSkuSearch(line, lineSearch) && (shownBox == null || (line.box_counted ?? 0) > 0),
      ),
    [lineSearch, shownBox, unknownLines],
  )
  const visibleLines = useMemo(
    () =>
      lines.filter(
        (line) => matchesSkuSearch(line, lineSearch) && (shownBox == null || (line.box_counted ?? 0) > 0),
      ),
    [lineSearch, lines, shownBox],
  )
  const matchingRowCount =
    lineSearch && loadedSkuSearch.current !== lineSearch
      ? visibleLines.length + visibleUnknownLines.length
      : lineTotal + visibleUnknownLines.length
  const showLinePlaceholder = linesLoading && lines.length === 0 && unknownLines.length === 0
  const showStaleBox = !rowsAreForBox

  const commitLineSearch = useCallback((value: string) => {
    const term = value.trim()
    if (lineSearchRef.current === term) return
    lineSearchRef.current = term
    setLineSearch(term)
    setLineOffset(0)
  }, [])

  const commitBoxFilter = useCallback((value: string) => {
    const box = listedBoxNumber(value)
    if (queryBoxRef.current === box) return
    const previous = queryBoxRef.current ?? scanBoxRef.current
    const next = box ?? scanBoxRef.current
    queryBoxRef.current = box
    setQueryBox(box)
    setLineOffset(0)
    if (previous !== next) setLinesLoading(true)
  }, [])

  const commitScanBox = useCallback((box: number | undefined) => {
    if (scanBoxRef.current === box) return
    const previous = queryBoxRef.current ?? scanBoxRef.current
    const next = queryBoxRef.current ?? box
    scanBoxRef.current = box
    setScanBox(box)
    if (previous === next) return
    setLineOffset(0)
    setLinesLoading(true)
  }, [])

  const applyDetail = useCallback((requestId: number, box: number | undefined, search: string, result: FbaShipmentDetail) => {
    if (linesRequest.current !== requestId) return
    loadedSkuSearch.current = search.trim()
    setSelected(result.upload)
    setLines(result.lines)
    setUnknownLines(result.unknown_lines || [])
    setLineTotal(result.total)
    setShownBox(box)
    setBoxStored(box == null ? null : result.box_units ?? null)
  }, [])

  const loadLines = useCallback(async () => {
    const requestId = ++linesRequest.current
    if (!selectedId) {
      loadedSkuSearch.current = null
      setSelected(null)
      setLines([])
      setUnknownLines([])
      setLineTotal(0)
      setShownBox(undefined)
      setBoxStored(null)
      setLinesLoading(false)
      return
    }
    setLinesLoading(true)
    setError(null)
    try {
      const result = await fbaShipmentLibraryApi.get(
        selectedId,
        LINE_PAGE_SIZE,
        lineOffset,
        lineSearch,
        requestedBox,
      )
      applyDetail(requestId, requestedBox, lineSearch, result)
    } catch (err) {
      if (linesRequest.current !== requestId) return
      setError(errorMessage(err, 'Failed to open that shipment.'))
    } finally {
      if (linesRequest.current === requestId) setLinesLoading(false)
    }
  }, [applyDetail, lineOffset, lineSearch, requestedBox, selectedId])

  useEffect(() => {
    void loadLines()
  }, [loadLines])

  const scanningRef = useRef(false)
  scanningRef.current = scanning

  // Counts are shared, so pick up scans made by other people on this shipment without reopening it.
  // A reload that lands while someone is typing is dropped so it cannot rebuild the table under the cursor.
  useEffect(() => {
    if (!selectedId) return
    let cancelled = false
    const refresh = async () => {
      if (
        cancelled ||
        scanningRef.current ||
        linesLoadingRef.current ||
        shipmentEditInProgress() ||
        document.visibilityState === 'hidden'
      ) {
        return
      }
      const seen = linesRequest.current
      try {
        const result = await fbaShipmentLibraryApi.get(
          selectedId,
          LINE_PAGE_SIZE,
          lineOffset,
          lineSearch,
          requestedBox,
        )
        if (
          cancelled ||
          scanningRef.current ||
          shipmentEditInProgress() ||
          linesRequest.current !== seen
        ) {
          return
        }
        loadedSkuSearch.current = lineSearch.trim()
        setSelected(result.upload)
        setLines(result.lines)
        setUnknownLines(result.unknown_lines || [])
        setLineTotal(result.total)
        setShownBox(requestedBox)
        setBoxStored(requestedBox == null ? null : result.box_units ?? null)
      } catch {
        // The next refresh or a manual action reports a real problem.
      }
    }
    const interval = window.setInterval(() => void refresh(), 8_000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      cancelled = true
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [lineOffset, lineSearch, requestedBox, selectedId])

  useEffect(() => {
    setScanAlert(null)
    setBoxScanError(null)
    setBoxLineId(null)
    setBoxUnits([])
    boxCache.current = {}
    openBoxLine.current = null
    unitBoxRefs.current = {}
    setNameDirty(false)
  }, [selectedId])

  useEffect(() => {
    if (nameDirty) return
    setNameDraft(selected?.shipment_name || '')
  }, [nameDirty, selected?.id, selected?.shipment_name])

  useEffect(() => {
    const id = selected?.id
    const status = selected?.progress_status
    if (!id || !status) return
    setUploads((current) =>
      current.some((item) => item.id === id && item.progress_status !== status)
        ? current.map((item) => (item.id === id ? { ...item, progress_status: status } : item))
        : current,
    )
  }, [selected?.id, selected?.progress_status])

  const handleScan = async (boxValue: number, code: string, quantity = 1): Promise<boolean> => {
    if (!selectedId || !code || scanning) return false
    if (boxValue < 1 || boxValue > 99999) {
      setScanAlert(null)
      setBoxScanError('Enter the box number first (1 to 99999), then scan.')
      return false
    }
    const qty = Number.isFinite(quantity) ? Math.floor(quantity) : 1
    if (qty < 1 || qty > MAX_SCAN_QUANTITY) {
      setScanAlert(null)
      setBoxScanError(`Quantity must be between 1 and ${MAX_SCAN_QUANTITY}.`)
      return false
    }
    // Drop a list reload that started before this scan so it cannot wipe the count just added.
    const requestId = ++linesRequest.current
    setLinesLoading(false)
    setScanning(true)
    setError(null)
    setBoxScanError(null)
    try {
      const result = await fbaShipmentLibraryApi.scan(selectedId, code, boxValue, qty)
      setActiveLineId(result.line.id)
      const inListedBox = boxForList === boxValue
      const listed = (previous: FbaShipmentLine | undefined): FbaShipmentLine =>
        boxForList
          ? { ...result.line, box_counted: inListedBox ? result.box_counted : previous?.box_counted }
          : result.line
      if (result.line.not_in_list) {
        setNotice(null)
        setScanAlert(`${result.barcode} is not in the list. Placed in Box ${boxValue}.`)
        setUnknownLines((current) => {
          const previous = current.find(
            (line) => line.id === result.line.id || externalId(line.external_id) === result.barcode,
          )
          if (boxForList && !inListedBox && !previous) return current
          return [
            listed(previous),
            ...current.filter(
              (item) => item.id !== result.line.id && externalId(item.external_id) !== result.barcode,
            ),
          ]
        })
      } else {
        setScanAlert(null)
        setLines((current) => {
          const previous = current.find((item) => item.id === result.line.id)
          if (previous) return current.map((item) => (item.id === result.line.id ? listed(previous) : item))
          if (!boxForList || !inListedBox) return current
          return [...current, listed(undefined)].sort((a, b) => a.line_number - b.line_number)
        })
        setNotice(boxScanNotice(result.barcode, boxValue, result.box_counted, result.line))
      }
      setSelected((current) =>
        current
          ? {
              ...current,
              fully_accounted: result.fully_accounted,
              progress_status: result.progress_status ?? current.progress_status,
            }
          : current,
      )
      if (boxForList && inListedBox) setBoxStored((current) => (current ?? 0) + 1)
      const listedBox = queryBoxRef.current ?? scanBoxRef.current
      if (listedBox != null && shownBoxRef.current !== listedBox && linesRequest.current === requestId) {
        setLinesLoading(true)
        try {
          const detail = await fbaShipmentLibraryApi.get(
            selectedId,
            LINE_PAGE_SIZE,
            lineOffset,
            lineSearchRef.current,
            listedBox,
          )
          applyDetail(requestId, listedBox, lineSearchRef.current, detail)
        } catch {
          // The scan is stored. The next refresh loads this box.
        } finally {
          if (linesRequest.current === requestId) setLinesLoading(false)
        }
      }
      if (openBoxLine.current === result.line.id) {
        applyUnits(
          result.line.id,
          await fbaShipmentLibraryApi.units(selectedId, result.line.id, Boolean(result.line.not_in_list)),
        )
      }
      window.setTimeout(() => {
        document.getElementById(`fba-line-${result.line.id}`)?.scrollIntoView({ block: 'nearest' })
      }, 0)
      return true
    } catch (err) {
      setBoxScanError(errorMessage(err, 'That scan was not counted.'))
      return false
    } finally {
      setScanning(false)
    }
  }

  const applyUnits = (lineId: string, units: FbaShipmentUnit[]) => {
    boxCache.current[lineId] = units
    if (openBoxLine.current !== lineId) return
    setBoxUnits(units)
  }

  const loadUnits = async (line: FbaShipmentLine) => {
    if (!selectedId) return
    if (openBoxLine.current === line.id) {
      openBoxLine.current = null
      setBoxLineId(null)
      return
    }
    openBoxLine.current = line.id
    setBoxLineId(line.id)
    const cached = boxCache.current[line.id]
    if (cached) {
      setBoxUnits(cached)
      setBoxesLoading(false)
    } else {
      setBoxUnits([])
      setBoxesLoading(true)
    }
    setError(null)
    try {
      const units = await fbaShipmentLibraryApi.units(selectedId, line.id, Boolean(line.not_in_list))
      applyUnits(line.id, units)
    } catch (err) {
      if (openBoxLine.current === line.id) {
        setError(errorMessage(err, 'Failed to load the boxes for this item.'))
      }
    } finally {
      if (openBoxLine.current === line.id) setBoxesLoading(false)
    }
  }

  const saveUnit = async (line: FbaShipmentLine, unit: FbaShipmentUnit) => {
    if (!selectedId) return
    const draft = (unitBoxRefs.current[String(unit.unit_number)]?.value || '').trim()
    const nextBox = /^\d{1,5}$/.test(draft) ? Number(draft) : 0
    if (nextBox < 1 || nextBox > 99999) {
      setError('Enter a box number from 1 to 99999.')
      return
    }
    const previous = boxCache.current[line.id] || boxUnits
    const optimistic = previous.map((item) =>
      item.unit_number === unit.unit_number ? { ...item, box_number: nextBox } : item,
    )
    applyUnits(line.id, optimistic)
    setError(null)
    if (!unit.scan_id) setSavingUnit(String(unit.unit_number))
    try {
      if (unit.scan_id) {
        await fbaShipmentLibraryApi.updateBox(selectedId, unit.scan_id, nextBox)
      } else {
        const saved = await fbaShipmentLibraryApi.assignBox(
          selectedId,
          line.id,
          nextBox,
          Boolean(line.not_in_list),
        )
        applyUnits(
          line.id,
          optimistic.map((item) =>
            item.unit_number === unit.unit_number ? { ...item, scan_id: saved.scan_id, box_number: nextBox } : item,
          ),
        )
      }
      if (boxForList && unit.box_number !== nextBox) {
        const delta = (nextBox === boxForList ? 1 : 0) - (unit.box_number === boxForList ? 1 : 0)
        if (delta !== 0) {
          const emptied = (line.box_counted ?? 0) + delta <= 0
          const update = (current: FbaShipmentLine[]) =>
            current.flatMap((item) => {
              if (item.id !== line.id) return [item]
              const boxCounted = Math.max(0, (item.box_counted ?? 0) + delta)
              return boxCounted === 0 ? [] : [{ ...item, box_counted: boxCounted }]
            })
          if (line.not_in_list) setUnknownLines(update)
          else {
            setLines(update)
            if (emptied) setLineTotal((total) => Math.max(0, total - 1))
          }
          if (emptied) {
            openBoxLine.current = null
            setBoxLineId(null)
          }
          setBoxStored((current) => Math.max(0, (current ?? 0) + delta))
        }
      }
    } catch (err) {
      applyUnits(line.id, previous)
      setError(errorMessage(err, 'Failed to save that box number.'))
    } finally {
      setSavingUnit(null)
    }
  }

  const deleteUnit = async (line: FbaShipmentLine, unit: FbaShipmentUnit) => {
    if (!selectedId || savingUnit) return
    const label = unit.box_number ? `the unit in box ${unit.box_number}` : 'this counted unit'
    if (!window.confirm(`Remove ${label}? The count goes down by 1.`)) return
    setSavingUnit(`delete:${unit.unit_number}`)
    setError(null)
    try {
      const progress = await fbaShipmentLibraryApi.deleteUnit(
        selectedId,
        line.id,
        unit.scan_id,
        Boolean(line.not_in_list),
      )
      if (progress) {
        setSelected((current) => (current?.id === selectedId ? { ...current, ...progress } : current))
      }
      let units: FbaShipmentUnit[]
      try {
        units = await fbaShipmentLibraryApi.units(selectedId, line.id, Boolean(line.not_in_list))
      } catch {
        const previous = boxCache.current[line.id] || boxUnits
        units = previous.filter((item) =>
          unit.scan_id ? item.scan_id !== unit.scan_id : item.unit_number !== unit.unit_number,
        )
      }
      applyUnits(line.id, units)
      const inFilteredBox = Boolean(boxForList && unit.box_number === boxForList)
      const counted = Math.max(0, (line.counted ?? 0) - 1)
      const boxCounted = Math.max(0, (line.box_counted ?? 0) - (inFilteredBox ? 1 : 0))
      const removed = line.not_in_list ? counted === 0 : Boolean(boxForList) && boxCounted === 0
      const update = (current: FbaShipmentLine[]) =>
        current.flatMap((item) => {
          if (item.id !== line.id) return [item]
          if (removed) return []
          const next = withCounted(item, counted)
          return [boxForList ? { ...next, box_counted: boxCounted } : next]
        })
      if (line.not_in_list) setUnknownLines(update)
      else {
        setLines(update)
        if (removed) setLineTotal((total) => Math.max(0, total - 1))
      }
      if (removed || units.length === 0) {
        openBoxLine.current = null
        setBoxLineId(null)
      }
      if (inFilteredBox) setBoxStored((current) => Math.max(0, (current ?? 0) - 1))
    } catch (err) {
      setError(errorMessage(err, 'Failed to remove that unit.'))
    } finally {
      setSavingUnit(null)
    }
  }

  const acceptFile = (incoming: File | null | undefined) => {
    if (!incoming) return
    const name = incoming.name.toLowerCase()
    if (!name.endsWith('.tsv') && !name.endsWith('.txt') && !name.endsWith('.csv')) {
      setError('Upload the official FBA shipment file as .tsv.')
      setFile(null)
      return
    }
    setError(null)
    setFile(incoming)
  }

  const handleDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault()
    event.stopPropagation()
    setIsDragging(false)
    acceptFile(event.dataTransfer.files?.[0])
  }

  const handleUpload = async () => {
    if (!file) return
    setUploading(true)
    setError(null)
    setNotice(null)
    setDuplicateUpload(null)
    try {
      const result = await fbaShipmentLibraryApi.importFile(file)
      setNotice(
        `Stored ${result.upload.shipment_id} (${result.upload.line_count} SKUs, ${result.upload.total_shipped} units).`,
      )
      setFile(null)
      setOffset(0)
      setMine(false)
      setSearch('')
      setSearchInput('')
      setSelectedId(result.upload.id)
      setLineOffset(0)
      lineSearchRef.current = ''
      setLineSearch('')
      queryBoxRef.current = undefined
      setQueryBox(undefined)
      setFieldReset((value) => value + 1)
      setRefreshKey((value) => value + 1)
    } catch (err) {
      const status = (err as { response?: { status?: number } })?.response?.status
      const detail = errorMessage(err, '')
      if (status === 409 && /already uploaded/i.test(detail)) {
        setDuplicateUpload(detail)
      } else {
        setError(detail || 'Failed to store this shipment.')
      }
    } finally {
      setUploading(false)
    }
  }

  const handleDelete = (upload: FbaShipmentUpload) => {
    setPendingRemove({ mode: upload.trashed_at ? 'purge' : 'trash', upload })
  }

  const confirmDelete = async () => {
    const pending = pendingRemove
    if (!pending) return
    setError(null)
    const busyId = pending.mode === 'empty' ? 'empty' : pending.upload.id
    setDeletingId(busyId)
    try {
      if (pending.mode === 'empty') {
        const result = await fbaShipmentLibraryApi.emptyTrash(mine)
        setNotice(result.deleted === 0 ? 'Trash is already empty.' : 'Trash is empty. Those shipments are gone.')
        setSelectedId(null)
      } else if (pending.mode === 'purge') {
        await fbaShipmentLibraryApi.purge(pending.upload.id)
        if (selectedId === pending.upload.id) setSelectedId(null)
        setNotice(`Permanently removed ${pending.upload.shipment_id}.`)
      } else {
        await fbaShipmentLibraryApi.remove(pending.upload.id)
        if (selectedId === pending.upload.id) setSelectedId(null)
        setNotice(`${pending.upload.shipment_id} is in Trash.`)
      }
      setPendingRemove(null)
      setRefreshKey((value) => value + 1)
    } catch (err) {
      setError(errorMessage(err, 'Failed to update Trash.'))
    } finally {
      setDeletingId(null)
    }
  }

  const handleRestore = async (upload: FbaShipmentUpload) => {
    setError(null)
    try {
      await fbaShipmentLibraryApi.restore(upload.id)
      if (selectedId === upload.id) setSelectedId(null)
      setNotice(
        upload.archived_at
          ? `${upload.shipment_id} is back in the completed archive.`
          : `${upload.shipment_id} is back in the active list.`,
      )
      setRefreshKey((value) => value + 1)
    } catch (err) {
      setError(errorMessage(err, 'Failed to restore that shipment.'))
    }
  }

  const applyAccess = (saved: FbaShipmentUpload, noticeText: string) => {
    setUploads((current) => current.map((item) => (item.id === saved.id ? { ...item, ...saved } : item)))
    setSelected((current) =>
      current?.id === saved.id ? { ...current, ...saved, fully_accounted: current.fully_accounted } : current,
    )
    setNotice(noticeText)
  }

  const handleAccess = async (upload: FbaShipmentUpload, locked: boolean) => {
    setError(null)
    try {
      const saved = await fbaShipmentLibraryApi.setAccess(upload.id, { locked })
      applyAccess(
        saved,
        locked
          ? `${saved.shipment_id} is locked. Only you can open it.`
          : `${saved.shipment_id} is shared. Other workers can open it and count on their own.`,
      )
      if (locked && !saved.owned_by_me) setRefreshKey((value) => value + 1)
    } catch (err) {
      setError(errorMessage(err, 'Failed to change who can open this shipment.'))
    }
  }

  const openShare = async (upload: FbaShipmentUpload) => {
    setShareTarget(upload)
    setShareEveryone(upload.shared_with_everyone !== false)
    setShareSelected(upload.shared_with_everyone === false ? upload.shared_with || [] : [])
    setShareQuery('')
    setShareUsers([])
    setShareFormError(null)
    setShareLoading(true)
    setError(null)
    try {
      const people = await fbaShipmentLibraryApi.shareUsers()
      setShareUsers(people)
      setShareSelected((current) => current.filter((id) => people.some((person) => person.id === id)))
    } catch (err) {
      setShareTarget(null)
      setError(errorMessage(err, 'Failed to load people to share with.'))
    } finally {
      setShareLoading(false)
    }
  }

  const saveShare = async () => {
    if (!shareTarget || shareSaving) return
    if (!shareEveryone && shareSelected.length === 0) {
      setShareFormError('Choose at least one person, or share with everyone.')
      return
    }
    setShareSaving(true)
    setShareFormError(null)
    setError(null)
    try {
      const saved = await fbaShipmentLibraryApi.setAccess(shareTarget.id, {
        locked: false,
        everyone: shareEveryone,
        userIds: shareEveryone ? [] : shareSelected,
      })
      const names = shareUsers
        .filter((person) => shareSelected.includes(person.id))
        .map((person) => person.name)
      applyAccess(
        saved,
        saved.shared_with_everyone
          ? `${saved.shipment_id} is shared. Other workers can open it and count on their own.`
          : `${saved.shipment_id} is shared with ${names.join(', ') || `${shareSelected.length} people`}.`,
      )
      setShareTarget(null)
    } catch (err) {
      setShareFormError(errorMessage(err, 'Failed to share this shipment.'))
    } finally {
      setShareSaving(false)
    }
  }

  const openArchive = (upload: FbaShipmentUpload) => {
    const currentFolder = upload.folder_id && folders.some((folder) => folder.id === upload.folder_id) ? upload.folder_id : ''
    setArchiveFolderId(currentFolder)
    setArchiveError(null)
    setPendingArchive(upload)
  }

  const confirmArchive = async () => {
    if (!pendingArchive || archiving) return
    if (!archiveFolderId) {
      setArchiveError('Choose a folder.')
      return
    }
    setArchiving(true)
    setArchiveError(null)
    setError(null)
    try {
      await fbaShipmentLibraryApi.archive(pendingArchive.id, archiveFolderId)
      const folderName = folders.find((folder) => folder.id === archiveFolderId)?.name || 'the selected folder'
      setNotice(`${pendingArchive.shipment_id} is in Completed shipments, in ${folderName}.`)
      if (selectedId === pendingArchive.id) setSelectedId(null)
      setPendingArchive(null)
      setRefreshKey((value) => value + 1)
    } catch (err) {
      setArchiveError(errorMessage(err, 'Failed to archive this shipment.'))
    } finally {
      setArchiving(false)
    }
  }

  const handleUnarchive = async (upload: FbaShipmentUpload) => {
    setError(null)
    try {
      await fbaShipmentLibraryApi.unarchive(upload.id)
      if (selectedId === upload.id) setSelectedId(null)
      setNotice(`${upload.shipment_id} is back in the active list.`)
      setRefreshKey((value) => value + 1)
    } catch (err) {
      setError(errorMessage(err, 'Failed to unarchive this shipment.'))
    }
  }

  const handleSaveName = async () => {
    if (!selected || savingName || selected.trashed_at) return
    const next = nameDraft.trim()
    if (next === (selected.shipment_name || '')) {
      setNameDraft(next)
      setNameDirty(false)
      return
    }
    setSavingName(true)
    setError(null)
    try {
      const saved = await fbaShipmentLibraryApi.setName(selected.id, next)
      setNameDirty(false)
      setNameDraft(saved.shipment_name || '')
      setSelected((current) =>
        current?.id === saved.id ? { ...current, shipment_name: saved.shipment_name || '' } : current,
      )
      setUploads((current) =>
        current.map((item) =>
          item.id === saved.id ? { ...item, shipment_name: saved.shipment_name || '' } : item,
        ),
      )
      setNotice(saved.shipment_name ? `Saved name ${saved.shipment_name}.` : `Cleared the name for ${saved.shipment_id}.`)
    } catch (err) {
      setError(errorMessage(err, 'Failed to save the shipment name.'))
    } finally {
      setSavingName(false)
    }
  }

  const handlePrintLabels = async (upload: FbaShipmentUpload) => {
    if (printingLabels) return
    setPrintingLabels(true)
    setError(null)
    try {
      const plan = await fbaShipmentLibraryApi.fnskuLabels(upload.id, {
        box: boxForList,
        search: lineSearch,
      })
      const items = labelPrintItems(plan)
      if (items.length === 0) {
        setError('There are no counted units to print.')
        return
      }
      const dpi = getSelectedDpi()
      const size = getSelectedLabelSize()
      const idMode = await resolveLabelIdMode()
      const customText = getStoredCustomLabelText()
      const boxCount = plan.boxes.length
      const scope = [
        boxForList != null ? `Box ${boxForList}` : '',
        lineSearch ? `"${lineSearch}"` : '',
      ].filter(Boolean).join(', ')
      const where = scope ? ` for ${scope}` : ' in box order'
      const isElectron = Boolean(window.desktop?.isElectron && window.desktop?.printZpl)
      if (isElectron) {
        const printerName = await printerForLabels()
        if (!printerName) {
          setError('No printer selected. Open Label design, choose a printer, then print again.')
          return
        }
        const zpl = buildWarehouseLabelBatchZpl(items, dpi, size, idMode, customText)
        const result = await window.desktop!.printZpl({ printerName, zpl })
        if (!result.ok) throw new Error(result.message || 'Print failed')
        auditAction(
          'label_station.print_queue',
          `Printed ${plan.label_count} FNSKU label(s) for ${upload.shipment_id}${where} on ${printerName}`,
          { quantity: plan.label_count, printer: printerName, idMode, boxCount, box: boxForList, search: lineSearch },
        )
        setNotice(
          `Sent ${plan.label_count} FNSKU label${plan.label_count === 1 ? '' : 's'}${where} to ${printerName}.`,
        )
      } else {
        const blob = buildWarehouseLabelBatchPdfBlob(items, dpi, size, idMode, customText)
        const stem = (upload.shipment_name || upload.shipment_id || 'FNSKU')
          .replace(/[\\/:*?"<>|]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim() || 'FNSKU'
        const filename = `${stem} FNSKU labels.pdf`
        downloadBlob(blob, filename)
        auditAction(
          'label_station.download_pdf_queue',
          `Downloaded ${plan.label_count} FNSKU label(s) for ${upload.shipment_id}${where} as ${filename}`,
          { quantity: plan.label_count, filename, idMode, boxCount, box: boxForList, search: lineSearch },
        )
        setNotice(
          `Downloaded ${filename} (${plan.label_count} label${plan.label_count === 1 ? '' : 's'}${where}).`,
        )
      }
    } catch (err) {
      setError(errorMessage(err, 'Failed to print the FNSKU labels.'))
    } finally {
      setPrintingLabels(false)
    }
  }

  /** Print straight away when a design is remembered; otherwise ask for the design first. */
  const handlePrintClick = (upload: FbaShipmentUpload) => {
    if (printingLabels) return
    if (labelDesignRemembered) {
      void handlePrintLabels(upload)
      return
    }
    setLabelDesignDialog({ mode: 'print', upload })
  }

  /** The popup has already saved the design to this browser by the time this runs. */
  const confirmLabelDesign = (remember: boolean) => {
    const dialog = labelDesignDialog
    setLabelDesignDialog(null)
    saveFnskuLabelDesignRemembered(remember)
    setLabelDesignRemembered(remember)
    setLabelDesignRevision((value) => value + 1)
    if (dialog?.mode === 'print') void handlePrintLabels(dialog.upload)
  }

  const chooseFolder = (next: string) => {
    setFolderFilter(next)
    setOffset(0)
    setSelectedUploadIds([])
    setRenamingFolder(false)
    setShowNewFolder(false)
  }

  const setUploadStatus = async (upload: FbaShipmentUpload, next: FbaShipmentProgressStatus) => {
    if (savingStatusId) return
    setSavingStatusId(upload.id)
    setError(null)
    try {
      const saved = await fbaShipmentLibraryApi.setStatus(upload.id, next)
      const status = saved.progress_status ?? next
      setUploads((current) =>
        current.map((item) => (item.id === saved.id ? { ...item, progress_status: status } : item)),
      )
      setSelected((current) => (current?.id === saved.id ? { ...current, progress_status: status } : current))
      setNotice(`Set ${saved.shipment_id} to ${status}.`)
    } catch (err) {
      setError(errorMessage(err, 'Failed to change the shipment status.'))
    } finally {
      setSavingStatusId(null)
    }
  }

  const moveUploads = async (uploadIds: string[], folderId: string | null) => {
    if (uploadIds.length === 0 || movingFolder) return
    setMovingFolder(true)
    setError(null)
    try {
      await fbaShipmentLibraryApi.assignFolder(folderId, uploadIds)
      const folder = folders.find((item) => item.id === folderId)
      const countLabel = uploadIds.length === 1 ? '1 shipment' : `${uploadIds.length} shipments`
      setNotice(
        folder
          ? `Moved ${countLabel} to "${folder.name}".`
          : `Took ${countLabel} out of ${uploadIds.length === 1 ? 'its folder' : 'their folders'}.`,
      )
      setSelectedUploadIds((current) => current.filter((id) => !uploadIds.includes(id)))
      setRefreshKey((value) => value + 1)
    } catch (err) {
      setError(errorMessage(err, 'Could not move those shipments.'))
    } finally {
      setMovingFolder(false)
    }
  }

  const handleCreateFolder = async (event: FormEvent) => {
    event.preventDefault()
    const name = folderNameDraft.trim()
    if (!name || folderBusy) return
    const moving = [...selectedUploadIds]
    setFolderBusy(true)
    setError(null)
    try {
      const created = await fbaShipmentLibraryApi.createFolder(name, moving)
      setNotice(
        moving.length
          ? `Created "${created.name}" and moved ${moving.length} shipment${moving.length === 1 ? '' : 's'} into it.`
          : `Created folder "${created.name}".`,
      )
      setFolderNameDraft('')
      setShowNewFolder(false)
      setSelectedUploadIds([])
      if (moving.length) {
        setFolderFilter(created.id)
        setOffset(0)
      }
      setRefreshKey((value) => value + 1)
    } catch (err) {
      setError(errorMessage(err, 'Could not create that folder.'))
    } finally {
      setFolderBusy(false)
    }
  }

  const handleRenameFolder = async (event: FormEvent) => {
    event.preventDefault()
    const folder = folders.find((item) => item.id === folderFilter)
    const name = renameDraft.trim()
    if (!folder || !name || folderBusy) {
      setRenamingFolder(false)
      return
    }
    if (name === folder.name) {
      setRenamingFolder(false)
      return
    }
    setFolderBusy(true)
    setError(null)
    try {
      const updated = await fbaShipmentLibraryApi.renameFolder(folder.id, name)
      setNotice(`Renamed folder to "${updated.name}".`)
      setRenamingFolder(false)
      setRefreshKey((value) => value + 1)
    } catch (err) {
      setError(errorMessage(err, 'Could not rename that folder.'))
    } finally {
      setFolderBusy(false)
    }
  }

  const confirmDeleteFolder = async () => {
    if (!pendingDeleteFolder || folderBusy) return
    setFolderBusy(true)
    setError(null)
    try {
      await fbaShipmentLibraryApi.deleteFolder(pendingDeleteFolder.id)
      if (folderFilter === pendingDeleteFolder.id) setFolderFilter(ALL_SHIPMENTS)
      setNotice(`Deleted folder "${pendingDeleteFolder.name}". The shipments are still in the list.`)
      setPendingDeleteFolder(null)
      setRenamingFolder(false)
      setRefreshKey((value) => value + 1)
    } catch (err) {
      setError(errorMessage(err, 'Could not delete that folder.'))
    } finally {
      setFolderBusy(false)
    }
  }

  const confirmArchiveFolder = async () => {
    if (!pendingArchiveFolder || folderBusy) return
    setFolderBusy(true)
    setError(null)
    try {
      const result = await fbaShipmentLibraryApi.archiveFolder(pendingArchiveFolder.id)
      const skippedNote =
        result.skipped > 0
          ? ` ${result.skipped} shipment${result.skipped === 1 ? '' : 's'} stayed in Active because they are not shared with you.`
          : ''
      setNotice(
        result.archived === 0
          ? `No shipments were archived from "${result.name}".${skippedNote}`
          : `Moved ${result.archived} shipment${result.archived === 1 ? '' : 's'} from "${result.name}" to Completed shipments.${skippedNote}`,
      )
      if (folderFilter === pendingArchiveFolder.id) setFolderFilter(ALL_SHIPMENTS)
      setSelectedId(null)
      setSelectedUploadIds([])
      setPendingArchiveFolder(null)
      setRenamingFolder(false)
      setRefreshKey((value) => value + 1)
    } catch (err) {
      setError(errorMessage(err, 'Could not archive that folder.'))
    } finally {
      setFolderBusy(false)
    }
  }

  const handleReport = async (upload: FbaShipmentUpload) => {
    setError(null)
    try {
      const result = await fbaShipmentLibraryApi.downloadReport(upload.id)
      downloadBlob(result.blob, result.filename)
    } catch (err) {
      const data = (err as { response?: { data?: unknown } })?.response?.data
      if (data instanceof Blob) {
        try {
          const parsed = JSON.parse(await data.text()) as { detail?: string }
          setError(parsed.detail || 'Failed to download the accounting report.')
          return
        } catch {
          /* fall through */
        }
      }
      setError(errorMessage(err, 'Failed to download the accounting report.'))
    }
  }

  const handleDownloadTemplate = async () => {
    if (downloadingTemplate) return
    setDownloadingTemplate(true)
    setError(null)
    try {
      const result = await fbaShipmentLibraryApi.downloadTemplate()
      downloadBlob(result.blob, result.filename)
    } catch (err) {
      const data = (err as { response?: { data?: unknown } })?.response?.data
      if (data instanceof Blob) {
        try {
          const parsed = JSON.parse(await data.text()) as { detail?: string }
          setError(parsed.detail || 'Failed to download the template.')
          return
        } catch {
          /* fall through */
        }
      }
      setError(errorMessage(err, 'Failed to download the template.'))
    } finally {
      setDownloadingTemplate(false)
    }
  }

  const activeFolder =
    folderFilter === ALL_SHIPMENTS || folderFilter === UNGROUPED_SHIPMENTS
      ? null
      : folders.find((folder) => folder.id === folderFilter) ?? null
  const pageIds = uploads.map((upload) => upload.id)
  const allPageSelected = pageIds.length > 0 && pageIds.every((id) => selectedUploadIds.includes(id))
  const page = Math.floor(offset / PAGE_SIZE) + 1
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const linePage = Math.floor(lineOffset / LINE_PAGE_SIZE) + 1
  const linePageCount = Math.max(1, Math.ceil(lineTotal / LINE_PAGE_SIZE))
  const scanCountNotice =
    notice && notice.includes(' → Box ') && notice.includes(' in this box. ') ? notice : null
  const shareNeedle = shareQuery.trim().toLowerCase()
  const visibleShareUsers = shareUsers.filter(
    (person) =>
      !shareNeedle ||
      person.name.toLowerCase().includes(shareNeedle) ||
      person.email.toLowerCase().includes(shareNeedle),
  )

  return (
    <div className="w-full min-w-0 space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">FBA Order Checker</h1>
          <p className="mt-2 max-w-3xl text-sm text-gray-600">
            Upload the official FBA shipment <strong>.tsv</strong>. The tool stores the yellow fields only:{' '}
            <strong>Shipment ID</strong>, <strong>Merchant SKU</strong>, <strong>external-id</strong>, and{' '}
            <strong>Shipped</strong>, plus the <strong>Name</strong> from the top of the file. Open a shipment to
            fill in a Name that was not saved. The owner can lock a shipment or share it with everyone or with chosen people.
            Shipments that are already shared stay open to everyone until the owner changes that.
            Counts are shared: everyone who opens a shipment sees the same scans. Download report is on each shipment. Anyone the shipment is shared with can archive it into a folder at any time, including before counting starts, and it then shows in
            Completed shipments. Remove sends a shipment to Trash, where it
            stays until it is removed for good or Trash is emptied.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void handleDownloadTemplate()}
          disabled={downloadingTemplate}
          className="shrink-0 rounded-lg border border-sky-200 bg-sky-50 px-4 py-2 text-sm font-medium text-sky-800 hover:bg-sky-100 disabled:opacity-50"
        >
          {downloadingTemplate ? 'Downloading…' : 'Download Template'}
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</div>
      )}
      {notice && !scanCountNotice && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {notice}
        </div>
      )}

      <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
        <h2 className="text-sm font-semibold text-gray-900">Upload official template</h2>
        <p className="mt-1 text-xs text-gray-500">Each Shipment ID can be stored once.</p>
        <div
          className={`mt-3 rounded-xl border-2 border-dashed p-5 text-center transition-colors ${
            isDragging ? 'border-indigo-500 bg-indigo-50' : 'border-gray-300 bg-gray-50'
          }`}
          onDragOver={(event) => {
            event.preventDefault()
            setIsDragging(true)
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
        >
          <p className="text-sm text-gray-600">
            Drag and drop the shipment <strong>.tsv</strong> here, or
          </p>
          <input
            ref={inputRef}
            type="file"
            accept=".tsv,.txt,.csv,text/tab-separated-values,text/plain"
            className="hidden"
            onChange={(event) => {
              acceptFile(event.target.files?.[0])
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
          <p className="mt-2 truncate text-xs text-gray-600">
            {file ? (
              <>
                Selected: <strong>{file.name}</strong>
              </>
            ) : (
              'No file selected'
            )}
          </p>
        </div>
        <button
          type="button"
          disabled={!file || uploading}
          onClick={() => void handleUpload()}
          className="mt-4 rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {uploading ? 'Storing…' : 'Store shipment'}
        </button>
      </section>

      <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <h2 className="text-base font-semibold text-gray-900">
                {listView === 'trash' ? 'Trash' : listView === 'archive' ? 'Completed shipments' : 'Stored shipments'}
              </h2>
              <p className="text-sm text-gray-500">{total} upload{total === 1 ? '' : 's'} visible</p>
            </div>
            <label className="inline-flex flex-col gap-1">
              <span className="sr-only">Shipment list</span>
              <select
                aria-label="Shipment list"
                value={listView}
                className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-base font-medium text-gray-800 shadow-sm focus:border-amber-300 focus:outline-none focus:ring-1 focus:ring-amber-300"
                onChange={(event) => {
                  const next = event.target.value as 'active' | 'archive' | 'trash'
                  setListView(next)
                  setOffset(0)
                  setSelectedId(null)
                }}
              >
                <option value="active">Active</option>
                <option value="archive">Archive</option>
                <option value="trash">Trash</option>
              </select>
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {listView === 'trash' && (
              <button
                type="button"
                disabled={total === 0 || deletingId === 'empty'}
                className="rounded-lg px-3 py-2 text-base font-medium text-red-700 ring-1 ring-red-200 hover:bg-red-50 disabled:opacity-40"
                onClick={() => setPendingRemove({ mode: 'empty' })}
              >
                Empty trash
              </button>
            )}
            <div
              className="inline-flex rounded-lg bg-gray-100 p-0.5 ring-1 ring-gray-200"
              role="group"
              aria-label="Whose shipments"
            >
              <button
                type="button"
                aria-pressed={!mine}
                className={`rounded-md px-3 py-1.5 text-base font-medium transition-colors ${
                  !mine ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-600 hover:text-gray-900'
                }`}
                onClick={() => {
                  setMine(false)
                  setOffset(0)
                }}
              >
                All
              </button>
              <button
                type="button"
                aria-pressed={mine}
                className={`rounded-md px-3 py-1.5 text-base font-medium transition-colors ${
                  mine ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-600 hover:text-gray-900'
                }`}
                onClick={() => {
                  setMine(true)
                  setOffset(0)
                }}
              >
                Mine
              </button>
            </div>
            <form
              className="flex gap-2"
              onSubmit={(event) => {
                event.preventDefault()
                const next = searchInput.trim()
                if (searchRef.current === next) return
                setOffset(0)
                setSearch(next)
              }}
            >
              <input
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
                placeholder="Shipment, SKU, external-id, or name"
                aria-label="Search stored shipments"
                className="w-72 rounded-lg border border-gray-300 px-3 py-2 text-base"
              />
              <button
                type="submit"
                className="rounded-lg bg-white px-3 py-2 text-base font-medium text-gray-800 ring-1 ring-gray-300 hover:bg-gray-50"
              >
                Search
              </button>
            </form>
          </div>
        </div>

        <div className="mt-4 rounded-xl border border-[#6a6a6a] bg-[#787878] px-3 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="text-base font-semibold uppercase tracking-wide text-white/90">Folders</span>
              <p className="mt-0.5 text-xs text-white/55">
                Group related shipments. Deleting a folder leaves the shipments in the list.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div
                className="inline-flex rounded-lg bg-black/20 p-0.5 ring-1 ring-white/20"
                role="group"
                aria-label="Folder view"
              >
                {(
                  [
                    ['cards', 'Cards'],
                    ['list', 'List'],
                    ['compact', 'Compact'],
                  ] as const
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={folderView === mode}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                      folderView === mode
                        ? 'bg-[#5b6b3c] text-white shadow-sm'
                        : 'text-white/75 hover:bg-white/10 hover:text-white'
                    }`}
                    onClick={() => {
                      setFolderView(mode)
                      try {
                        localStorage.setItem(FOLDER_VIEW_KEY, mode)
                      } catch {
                        /* ignore */
                      }
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {!showNewFolder && (
                <button
                  type="button"
                  className="inline-flex items-center gap-1 rounded-lg bg-white px-3 py-1.5 text-sm font-medium text-[#404040] ring-1 ring-white/30 hover:bg-white/90"
                  onClick={() => {
                    setShowNewFolder(true)
                    setRenamingFolder(false)
                    setFolderNameDraft('')
                  }}
                >
                  + New folder
                </button>
              )}
            </div>
          </div>
          <div
            className={
              folderView === 'cards'
                ? 'mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5'
                : folderView === 'list'
                  ? 'mt-3 space-y-1'
                  : 'mt-3 flex flex-wrap items-center gap-2'
            }
          >
            <button
              type="button"
              aria-pressed={folderFilter === ALL_SHIPMENTS}
              className={folderItemClass(folderView, folderFilter === ALL_SHIPMENTS)}
              onClick={() => chooseFolder(ALL_SHIPMENTS)}
            >
              {folderView === 'cards' ? (
                <>
                  <FolderMark className="h-4 w-4 text-[#5b6b3c]" />
                  <span className="mt-2 text-sm font-semibold text-gray-900">All shipments</span>
                </>
              ) : folderView === 'list' ? (
                <>
                  <FolderMark className="h-4 w-4 shrink-0 text-white/80" />
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">All shipments</span>
                </>
              ) : (
                <span>All shipments</span>
              )}
            </button>
            {folders.map((folder) => (
              <button
                key={folder.id}
                type="button"
                aria-pressed={folderFilter === folder.id}
                className={folderItemClass(folderView, folderFilter === folder.id)}
                onClick={() => chooseFolder(folder.id)}
                title={folder.name}
              >
                {folderView === 'cards' ? (
                  <>
                    <div className="flex items-start justify-between gap-2">
                      <FolderMark className="h-4 w-4 text-[#5b6b3c]" />
                      <span className="rounded-full bg-[#404040]/10 px-1.5 py-0.5 text-[11px] font-semibold text-[#404040]">
                        {folder.shipment_count}
                      </span>
                    </div>
                    <span className="mt-2 line-clamp-2 text-sm font-semibold text-gray-900">{folder.name}</span>
                  </>
                ) : folderView === 'list' ? (
                  <>
                    <FolderMark className={`h-4 w-4 shrink-0 ${folderFilter === folder.id ? 'text-[#5b6b3c]' : 'text-white/80'}`} />
                    <span className={`min-w-0 flex-1 truncate text-sm font-medium ${folderFilter === folder.id ? 'text-gray-900' : ''}`}>
                      {folder.name}
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                        folderFilter === folder.id
                          ? 'bg-[#404040]/10 text-[#404040]'
                          : 'bg-white/15 text-white'
                      }`}
                    >
                      {folder.shipment_count}
                    </span>
                  </>
                ) : (
                  <>
                    <FolderMark />
                    <span className="max-w-[12rem] truncate">{folder.name}</span>
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[11px] font-semibold ${
                        folderFilter === folder.id
                          ? 'bg-[#404040]/10 text-[#404040]'
                          : 'bg-white/15 text-white'
                      }`}
                    >
                      {folder.shipment_count}
                    </span>
                  </>
                )}
              </button>
            ))}
            {folders.length > 0 && ungroupedCount > 0 && (
              <button
                type="button"
                aria-pressed={folderFilter === UNGROUPED_SHIPMENTS}
                className={folderItemClass(folderView, folderFilter === UNGROUPED_SHIPMENTS)}
                onClick={() => chooseFolder(UNGROUPED_SHIPMENTS)}
              >
                {folderView === 'cards' ? (
                  <>
                    <div className="flex items-start justify-between gap-2">
                      <FolderMark className="h-4 w-4 text-[#5b6b3c]" />
                      <span className="rounded-full bg-[#404040]/10 px-1.5 py-0.5 text-[11px] font-semibold text-[#404040]">
                        {ungroupedCount}
                      </span>
                    </div>
                    <span className="mt-2 text-sm font-semibold text-gray-900">Not in a folder</span>
                  </>
                ) : folderView === 'list' ? (
                  <>
                    <FolderMark
                      className={`h-4 w-4 shrink-0 ${
                        folderFilter === UNGROUPED_SHIPMENTS ? 'text-[#5b6b3c]' : 'text-white/80'
                      }`}
                    />
                    <span
                      className={`min-w-0 flex-1 truncate text-sm font-medium ${
                        folderFilter === UNGROUPED_SHIPMENTS ? 'text-gray-900' : ''
                      }`}
                    >
                      Not in a folder
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                        folderFilter === UNGROUPED_SHIPMENTS
                          ? 'bg-[#404040]/10 text-[#404040]'
                          : 'bg-white/15 text-white'
                      }`}
                    >
                      {ungroupedCount}
                    </span>
                  </>
                ) : (
                  <>
                    Not in a folder
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[11px] font-semibold ${
                        folderFilter === UNGROUPED_SHIPMENTS
                          ? 'bg-[#404040]/10 text-[#404040]'
                          : 'bg-white/15 text-white'
                      }`}
                    >
                      {ungroupedCount}
                    </span>
                  </>
                )}
              </button>
            )}
          </div>
          {folderLoadError && <p className="mt-2 text-xs text-rose-200">{folderLoadError}</p>}
          {showNewFolder && (
            <form className="mt-3 flex flex-wrap items-center gap-2" onSubmit={(event) => void handleCreateFolder(event)}>
              <input
                value={folderNameDraft}
                onChange={(event) => setFolderNameDraft(event.target.value)}
                placeholder="Folder name"
                maxLength={80}
                autoFocus
                aria-label="Folder name"
                className="w-56 rounded-lg border border-white/20 bg-white px-3 py-1.5 text-sm"
              />
              <button
                type="submit"
                disabled={folderBusy || !folderNameDraft.trim()}
                className="rounded-lg bg-[#5b6b3c] px-3 py-1.5 text-sm font-medium text-white hover:bg-[#4a5932] disabled:opacity-50"
              >
                {folderBusy ? 'Saving…' : 'Create folder'}
              </button>
              <button
                type="button"
                className="rounded-lg px-3 py-1.5 text-sm font-medium text-white/80 hover:bg-white/10 hover:text-white"
                onClick={() => {
                  setShowNewFolder(false)
                  setFolderNameDraft('')
                }}
              >
                Cancel
              </button>
              <span className="text-xs text-white/60">
                {selectedUploadIds.length > 0
                  ? `${selectedUploadIds.length} selected shipment${selectedUploadIds.length === 1 ? '' : 's'} will go in this folder.`
                  : 'Select shipments below if you want them in this folder right away.'}
              </span>
            </form>
          )}
          {activeFolder && (
            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-white/15 pt-3">
              {renamingFolder ? (
                <form className="flex flex-wrap items-center gap-2" onSubmit={(event) => void handleRenameFolder(event)}>
                  <input
                    value={renameDraft}
                    onChange={(event) => setRenameDraft(event.target.value)}
                    maxLength={80}
                    autoFocus
                    aria-label="Rename folder"
                    className="w-56 rounded-lg border border-white/20 bg-white px-3 py-1.5 text-sm"
                  />
                  <button
                    type="submit"
                    disabled={folderBusy || !renameDraft.trim()}
                    className="rounded-lg bg-white px-3 py-1.5 text-sm font-medium text-[#404040] ring-1 ring-white/30 hover:bg-white/90 disabled:opacity-50"
                  >
                    {folderBusy ? 'Saving…' : 'Save name'}
                  </button>
                  <button
                    type="button"
                    className="rounded-lg px-3 py-1.5 text-sm font-medium text-white/80 hover:bg-white/10 hover:text-white"
                    onClick={() => setRenamingFolder(false)}
                  >
                    Cancel
                  </button>
                </form>
              ) : (
                <>
                  <p className="text-sm text-white/90">
                    <span className="font-medium text-white">{activeFolder.name}</span>
                    <span className="text-white/55">
                      {' '}
                      · {activeFolder.shipment_count} in this list
                    </span>
                  </p>
                  <button
                    type="button"
                    className="rounded-lg bg-white px-3 py-1 text-sm font-medium text-[#404040] ring-1 ring-white/30 hover:bg-white/90"
                    onClick={() => {
                      setRenamingFolder(true)
                      setRenameDraft(activeFolder.name)
                      setShowNewFolder(false)
                    }}
                  >
                    Rename
                  </button>
                  {listView === 'active' && activeFolder.shipment_count > 0 && (
                    <button
                      type="button"
                      className="rounded-lg bg-white/15 px-3 py-1 text-sm font-medium text-white ring-1 ring-white/25 hover:bg-white/25"
                      onClick={() => {
                        setPendingArchiveFolder(activeFolder)
                        setShowNewFolder(false)
                        setRenamingFolder(false)
                      }}
                    >
                      Archive folder
                    </button>
                  )}
                  <button
                    type="button"
                    className="rounded-lg bg-white px-3 py-1 text-sm font-medium text-red-700 ring-1 ring-red-200 hover:bg-red-50"
                    onClick={() => setPendingDeleteFolder(activeFolder)}
                  >
                    Delete folder
                  </button>
                </>
              )}
            </div>
          )}
          {selectedUploadIds.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg bg-white px-3 py-2 text-sm text-gray-700 ring-1 ring-white/25">
              <span className="font-medium">
                {selectedUploadIds.length} selected
              </span>
              <label className="inline-flex items-center gap-2 text-sm text-gray-600">
                Move to
                <select
                  aria-label="Move selected shipments to a folder"
                  defaultValue=""
                  disabled={movingFolder || folders.length === 0}
                  className="rounded-lg border border-gray-300 bg-white px-2 py-1 text-sm text-gray-800 disabled:opacity-50"
                  onChange={(event) => {
                    const value = event.target.value
                    event.currentTarget.value = ''
                    if (!value) return
                    void moveUploads(selectedUploadIds, value === 'none' ? null : value)
                  }}
                >
                  <option value="">Choose a folder</option>
                  <option value="none">No folder</option>
                  {folders.map((folder) => (
                    <option key={folder.id} value={folder.id}>
                      {folder.name}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className="text-sm font-medium text-gray-600 hover:text-gray-900"
                onClick={() => setSelectedUploadIds([])}
              >
                Clear
              </button>
            </div>
          )}
        </div>

        <div className="mt-4 min-w-0 overflow-x-auto">
          <table className="w-full min-w-[68rem] table-fixed text-left text-sm">
            <thead className="border-b border-gray-200 bg-gray-50/80 text-base font-semibold uppercase tracking-wider text-gray-600">
              <tr>
                <th className="w-9 rounded-tl-lg px-2 py-3">
                  <input
                    type="checkbox"
                    aria-label="Select shipments on this page"
                    checked={allPageSelected}
                    disabled={uploads.length === 0 || loading}
                    onChange={() => {
                      setSelectedUploadIds((current) =>
                        allPageSelected
                          ? current.filter((id) => !pageIds.includes(id))
                          : [...new Set([...current, ...pageIds])],
                      )
                    }}
                  />
                </th>
                <th className="w-[8.75rem] px-2 py-3">Shipment</th>
                <th className="w-[8.5rem] px-2 py-3">Name</th>
                <th className="w-[13.25rem] px-2 py-3">Status</th>
                <th className="w-[7.75rem] px-2 py-3">Folder</th>
                <th className="w-14 px-2 py-3 text-right">SKUs</th>
                <th className="w-20 px-2 py-3 text-right">Shipped</th>
                <th className="w-[8.25rem] px-2 py-3">Uploaded</th>
                <th className="w-[14.5rem] rounded-tr-lg px-2 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={LIST_COLUMNS} className="px-2 py-6 text-gray-500">
                    Loading stored shipments…
                  </td>
                </tr>
              ) : uploads.length === 0 ? (
                <tr>
                  <td colSpan={LIST_COLUMNS} className="px-2 py-6 text-gray-500">
                    {folderFilter === UNGROUPED_SHIPMENTS
                      ? 'Every shipment in this list is already in a folder.'
                      : activeFolder
                        ? 'This folder has no shipments in this list.'
                        : listView === 'trash'
                          ? 'Trash is empty.'
                          : listView === 'archive'
                            ? 'No completed shipments yet.'
                            : 'No shipments stored yet.'}
                  </td>
                </tr>
              ) : (
                uploads.map((upload) => {
                  const placed = folders.find((folder) => folder.id === upload.folder_id)
                  const progress: FbaShipmentProgressStatus = upload.progress_status ?? 'Not Yet Started'
                  const rowOn = selectedId === upload.id
                  const quietBtn = rowOn
                    ? 'text-white hover:bg-white/20'
                    : 'text-gray-700 hover:bg-gray-100 hover:text-gray-950'
                  return (
                  <tr
                    key={upload.id}
                    className={`border-b border-gray-100 align-middle transition-colors last:border-b-0 ${
                      rowOn ? 'bg-[#5b6b3c]' : 'hover:bg-gray-50/70'
                    }`}
                  >
                    <td className="px-2 py-3">
                      <input
                        type="checkbox"
                        aria-label={`Select ${upload.shipment_id}`}
                        checked={selectedUploadIds.includes(upload.id)}
                        onChange={() => {
                          setSelectedUploadIds((current) =>
                            current.includes(upload.id)
                              ? current.filter((id) => id !== upload.id)
                              : [...current, upload.id],
                          )
                        }}
                      />
                    </td>
                    <td className="px-2 py-3">
                      <div className={`truncate font-semibold ${rowOn ? 'text-white' : 'text-gray-900'}`} title={upload.shipment_id}>{upload.shipment_id}</div>
                      <div className="mt-1">
                        {upload.trashed_at ? (
                          <span className="rounded-full bg-gray-200 px-2 py-0.5 text-[11px] font-medium text-gray-700">
                            Trash
                          </span>
                        ) : upload.archived_at ? (
                          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                            Archived
                          </span>
                        ) : upload.is_locked ? (
                          <span className="rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-medium text-red-800">
                            Locked
                          </span>
                        ) : upload.shared_with_everyone === false ? (
                          <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[11px] font-medium text-indigo-800">
                            Custom
                          </span>
                        ) : (
                          <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-800">
                            Shared
                          </span>
                        )}
                      </div>
                    </td>
                    <td
                      className={`px-2 py-3 ${rowOn ? 'text-white' : 'text-gray-700'}`}
                      title={upload.shipment_name || undefined}
                    >
                      <div className="break-words">{upload.shipment_name || '—'}</div>
                    </td>
                    <td className="px-2 py-3">
                      <select
                        aria-label={`Status for ${upload.shipment_id}`}
                        value={progress}
                        disabled={!upload.owned_by_me || Boolean(upload.trashed_at) || savingStatusId === upload.id}
                        title={upload.owned_by_me ? progress : `${progress} (only the owner can change it)`}
                        className={`w-full min-w-0 whitespace-nowrap rounded-lg border px-2 py-1.5 text-xs font-semibold shadow-sm focus:outline-none focus:ring-2 focus:ring-offset-1 focus:ring-[#5b6b3c] disabled:cursor-not-allowed disabled:opacity-80 [&>option]:bg-white [&>option]:text-gray-900 ${progressStatusClass(progress)}`}
                        onChange={(event) => {
                          const next = event.target.value as FbaShipmentProgressStatus
                          if (next === progress) return
                          void setUploadStatus(upload, next)
                        }}
                      >
                        {FBA_SHIPMENT_PROGRESS_STATUSES.map((status) => (
                          <option key={status} value={status} className="bg-white text-gray-900">
                            {status}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-2 py-3">
                      <select
                        aria-label={`Folder for ${upload.shipment_id}`}
                        value={upload.folder_id || ''}
                        disabled={movingFolder || folderBusy}
                        title={placed?.name || 'No folder'}
                        className="w-full min-w-0 max-w-full truncate rounded-lg border border-gray-200 bg-white px-2 py-1.5 text-xs text-gray-900 shadow-sm focus:border-[#5b6b3c] focus:outline-none focus:ring-1 focus:ring-[#5b6b3c] disabled:opacity-50"
                        onChange={(event) => {
                          const next = event.target.value || null
                          if ((upload.folder_id || null) === next) return
                          void moveUploads([upload.id], next)
                        }}
                      >
                        <option value="">No folder</option>
                        {upload.folder_id && !placed && <option value={upload.folder_id}>Folder</option>}
                        {folders.map((folder) => (
                          <option key={folder.id} value={folder.id}>
                            {folder.name}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className={`px-2 py-3 text-right tabular-nums ${rowOn ? 'text-white' : 'text-gray-800'}`}>
                      {upload.line_count}
                    </td>
                    <td
                      className={`px-2 py-3 text-right font-medium tabular-nums ${rowOn ? 'text-white' : 'text-gray-900'}`}
                    >
                      {upload.total_shipped.toLocaleString()}
                    </td>
                    <td
                      className="px-2 py-3"
                      title={upload.created_by_name || upload.created_by_email || undefined}
                    >
                      <div className={`truncate text-sm ${rowOn ? 'text-white' : 'text-gray-800'}`}>
                        {upload.created_by_name || upload.created_by_email || '—'}
                      </div>
                      <div className={`text-xs leading-snug ${rowOn ? 'text-white/85' : 'text-gray-500'}`}>
                        {formatWhen(upload.created_at)}
                      </div>
                    </td>
                    <td className="px-2 py-3">
                      <div className="flex flex-col items-end gap-1.5">
                        <div className="flex items-center gap-1.5">
                          {listView !== 'trash' && (
                            <button
                              type="button"
                              className="whitespace-nowrap rounded-md bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700 ring-1 ring-emerald-200 hover:bg-emerald-100"
                              onClick={() => void handleReport(upload)}
                            >
                              Download
                            </button>
                          )}
                          <button
                            type="button"
                            className="whitespace-nowrap rounded-md bg-indigo-50 px-3 py-1 text-xs font-semibold text-indigo-700 ring-1 ring-indigo-200 hover:bg-indigo-100"
                            onClick={() => {
                              setSelectedId(upload.id)
                              setLineOffset(0)
                              lineSearchRef.current = ''
                              setLineSearch('')
                              queryBoxRef.current = undefined
                              setQueryBox(undefined)
                              setFieldReset((value) => value + 1)
                            }}
                          >
                            View
                          </button>
                        </div>
                        <div className="flex items-center gap-0.5">
                          {listView !== 'trash' && !upload.archived_at && (
                            <button
                              type="button"
                              className={`whitespace-nowrap rounded-md px-2 py-0.5 text-xs font-medium ${quietBtn}`}
                              onClick={() => openArchive(upload)}
                            >
                              Archive
                            </button>
                          )}
                          {listView === 'archive' && upload.archived_at && (
                            <button
                              type="button"
                              className={`whitespace-nowrap rounded-md px-2 py-0.5 text-xs font-medium ${quietBtn}`}
                              onClick={() => void handleUnarchive(upload)}
                            >
                              Unarchive
                            </button>
                          )}
                          {listView === 'trash' && upload.owned_by_me && (
                            <button
                              type="button"
                              className={`whitespace-nowrap rounded-md px-2 py-0.5 text-xs font-medium ${quietBtn}`}
                              onClick={() => void handleRestore(upload)}
                            >
                              Restore
                            </button>
                          )}
                          {upload.owned_by_me && !upload.archived_at && listView !== 'trash' && (
                            <>
                              <button
                                type="button"
                                className={`whitespace-nowrap rounded-md px-2 py-0.5 text-xs font-medium ${quietBtn}`}
                                onClick={() => void openShare(upload)}
                              >
                                Share
                              </button>
                              {!upload.is_locked && (
                                <button
                                  type="button"
                                  className={`whitespace-nowrap rounded-md px-2 py-0.5 text-xs font-medium ${quietBtn}`}
                                  onClick={() => void handleAccess(upload, true)}
                                >
                                  Lock
                                </button>
                              )}
                            </>
                          )}
                          {upload.owned_by_me && (
                            <button
                              type="button"
                              disabled={deletingId === upload.id}
                              className={`ml-1 whitespace-nowrap rounded-md px-2 py-0.5 text-xs font-medium disabled:opacity-50 ${
                                rowOn
                                  ? 'bg-white text-red-700 hover:bg-red-50'
                                  : 'text-red-700 hover:bg-red-50 hover:text-red-900'
                              }`}
                              onClick={() => void handleDelete(upload)}
                            >
                              {listView === 'trash' ? 'Delete' : 'Remove'}
                            </button>
                          )}
                        </div>
                      </div>
                    </td>
                  </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>
        {total > PAGE_SIZE && (
          <div className="mt-3 flex items-center justify-end gap-3 text-sm text-gray-600">
            <button
              type="button"
              disabled={offset === 0}
              className="rounded-lg px-2 py-1 ring-1 ring-gray-300 disabled:opacity-40"
              onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
            >
              Previous
            </button>
            <span>
              {page} / {pageCount}
            </span>
            <button
              type="button"
              disabled={offset + PAGE_SIZE >= total}
              className="rounded-lg px-2 py-1 ring-1 ring-gray-300 disabled:opacity-40"
              onClick={() => setOffset(offset + PAGE_SIZE)}
            >
              Next
            </button>
          </div>
        )}
      </section>

      {selected && (
        <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-gray-900">{selected.shipment_id}</h2>
              <form
                className="mt-2 flex flex-wrap items-center gap-2"
                onSubmit={(event) => {
                  event.preventDefault()
                  void handleSaveName()
                }}
              >
                <label className="text-xs font-medium text-gray-600" htmlFor="fba-shipment-name">
                  Name
                </label>
                <input
                  id="fba-shipment-name"
                  value={nameDraft}
                  maxLength={200}
                  disabled={Boolean(selected.trashed_at) || savingName}
                  placeholder="From the upload file"
                  onChange={(event) => {
                    noteShipmentEdit()
                    setNameDraft(event.target.value)
                    setNameDirty(true)
                  }}
                  className="w-56 rounded-lg border border-gray-300 px-2 py-1.5 text-sm disabled:bg-gray-50"
                />
                <button
                  type="submit"
                  disabled={
                    savingName ||
                    Boolean(selected.trashed_at) ||
                    nameDraft.trim() === (selected.shipment_name || '')
                  }
                  className="rounded-lg bg-white px-3 py-1.5 text-sm font-medium text-gray-800 ring-1 ring-gray-300 hover:bg-gray-50 disabled:opacity-40"
                >
                  {savingName ? 'Saving…' : 'Save name'}
                </button>
              </form>
              <p className="mt-1 text-xs text-gray-500">The download file uses this name.</p>
              <p className="text-xs text-gray-500">
                {selected.created_by_name || selected.created_by_email || 'Unknown'} ·{' '}
                {formatWhen(selected.created_at)} · {matchingRowCount} matching row
                {matchingRowCount === 1 ? '' : 's'}
                {` · ${accessLabel(selected)}`}
                {selected.archived_at ? ' · Archived' : ''}
              </p>
            </div>
            <div className={`flex flex-wrap gap-2 ${labelDesignRemembered ? 'items-start' : 'items-center'}`}>
              {canOpenDimensioner && (
                <button
                  type="button"
                  className="rounded-lg bg-white px-3 py-1.5 text-sm font-medium text-gray-800 ring-1 ring-gray-300 hover:bg-gray-50"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => setShortcutTool('dimensioner')}
                >
                  Dimensioner
                </button>
              )}
              {canOpenLtlLabelFormatChecker && (
                <button
                  type="button"
                  className="rounded-lg bg-white px-3 py-1.5 text-sm font-medium text-gray-800 ring-1 ring-gray-300 hover:bg-gray-50"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => setShortcutTool('ltl-label-format-checker')}
                >
                  LTL Label Format Checker
                </button>
              )}
              <button
                type="button"
                className="rounded-lg bg-emerald-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-800"
                onClick={() => void handleReport(selected)}
              >
                Download report
              </button>
              {!selected.trashed_at && (
                <div className="flex flex-col items-start gap-1.5">
                  <button
                    type="button"
                    disabled={printingLabels}
                    className="rounded-lg bg-white px-3 py-1.5 text-sm font-medium text-gray-800 ring-1 ring-gray-300 hover:bg-gray-50 disabled:opacity-50"
                    onClick={() => handlePrintClick(selected)}
                  >
                    {printingLabels ? 'Printing…' : 'Print FNSKU labels'}
                  </button>
                  {labelDesignRemembered && (
                    <FnskuLabelDesignSummary
                      revision={labelDesignRevision}
                      onOpen={() => setLabelDesignDialog({ mode: 'edit' })}
                    />
                  )}
                </div>
              )}
              {!selected.archived_at && !selected.trashed_at && (
                <button
                  type="button"
                  className="rounded-lg bg-white px-3 py-1.5 text-sm font-medium text-gray-800 ring-1 ring-gray-300 hover:bg-gray-50"
                  onClick={() => openArchive(selected)}
                >
                  Archive
                </button>
              )}
              {selected.archived_at && !selected.trashed_at && (
                <button
                  type="button"
                  className="rounded-lg bg-white px-3 py-1.5 text-sm font-medium text-gray-800 ring-1 ring-gray-300 hover:bg-gray-50"
                  onClick={() => void handleUnarchive(selected)}
                >
                  Unarchive
                </button>
              )}
            </div>
          </div>
          {selected.trashed_at && (
            <p className="mt-2 text-xs text-gray-500">This shipment is in Trash. Restore it to count again.</p>
          )}
          {selected.archived_at && !selected.trashed_at && (
            <p className="mt-2 text-xs text-gray-500">
              This shipment is in the completed archive. Unarchive it to count again.
            </p>
          )}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
            {scanCountNotice && (
              <div className="min-w-0 flex-1 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
                {scanCountNotice}
              </div>
            )}
            <div className="ml-auto flex flex-col items-center">
              <DebouncedField
                resetKey={`${selectedId ?? ''}:${fieldReset}`}
                sanitize={digitsOnly}
                onCommit={commitBoxFilter}
                inputMode="numeric"
                placeholder="Box number"
                aria-label="Show one box number"
                className="w-28 rounded-lg border border-gray-300 px-3 py-1.5 text-sm"
              />
              {rowsAreForBox && requestedBox != null && boxStored != null && (
                <span className="mt-1 text-xs font-semibold text-emerald-800">
                  {boxStored} {boxStored === 1 ? 'item' : 'items'} in Box {requestedBox}
                  {(() => {
                    const over = visibleLines.filter((line) => line.status === 'Overage').length
                    return over > 0 ? (
                      <span className="ml-2 rounded-full bg-orange-600 px-2 py-0.5 text-[11px] font-semibold text-white">
                        {over} overage{over === 1 ? '' : 's'}
                      </span>
                    ) : null
                  })()}
                </span>
              )}
            </div>
            <DebouncedField
              resetKey={`${selectedId ?? ''}:${fieldReset}`}
              onCommit={commitLineSearch}
              placeholder="Merchant SKU or external-id"
              aria-label="Merchant SKU or external-id"
              className="w-64 self-start rounded-lg border border-gray-300 px-3 py-1.5 text-sm"
            />
          </div>
          {!selected.archived_at && !selected.trashed_at && (
            <ScanEntryForm
              resetKey={selectedId}
              scanning={scanning}
              boxError={boxScanError}
              onBoxNumberChange={() => setBoxScanError(null)}
              onListedBoxChange={commitScanBox}
              onScan={handleScan}
            />
          )}
          {scanAlert && (
            <div className="mt-3 rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm font-medium text-red-800">
              {scanAlert}
            </div>
          )}
          <div className="mt-4 overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead className="border-b border-gray-200 text-xs uppercase tracking-wide text-gray-500">
                <tr>
                  <th className="bg-amber-100 px-2 py-2">Merchant SKU</th>
                  <th className="bg-amber-100 px-2 py-2">{boxForList ? 'UPC' : 'external-id'}</th>
                  {boxForList != null ? (
                    <>
                      <th className="bg-amber-100 px-2 py-2">In Box {boxForList}</th>
                      <th className="bg-amber-100 px-2 py-2">Shipment status</th>
                    </>
                  ) : (
                    <>
                      <th className="bg-amber-100 px-2 py-2">Shipped</th>
                      <th className="bg-amber-100 px-2 py-2">Counted</th>
                      <th className="bg-amber-100 px-2 py-2">Missing</th>
                      <th className="bg-amber-100 px-2 py-2">Status</th>
                    </>
                  )}
                  <th className="bg-amber-100 px-2 py-2">Boxes</th>
                </tr>
              </thead>
              <tbody>
                {showStaleBox ? (
                  <tr>
                    <td colSpan={tableColumns} className="px-2 py-6 text-gray-500">
                      {linesLoading || scanning ? 'Loading lines…' : 'The box list could not be loaded.'}
                    </td>
                  </tr>
                ) : showLinePlaceholder ? (
                  <tr>
                    <td colSpan={tableColumns} className="px-2 py-6 text-gray-500">
                      Loading lines…
                    </td>
                  </tr>
                ) : visibleLines.length === 0 && visibleUnknownLines.length === 0 ? (
                  <tr>
                    <td colSpan={tableColumns} className="px-2 py-6 text-gray-500">
                      {boxForList ? `No items scanned into Box ${boxForList}.` : 'No matching lines.'}
                    </td>
                  </tr>
                ) : (
                  [...visibleUnknownLines, ...visibleLines].map((line) => (
                    <Fragment key={line.id}>
                    <tr
                      id={`fba-line-${line.id}`}
                      className={`${
                        boxForList
                          ? `border-b ${line.status === 'Overage' ? 'border-orange-200 bg-orange-50' : 'border-gray-200'}`
                          : rowClass(line)
                      } ${activeLineId === line.id ? 'outline outline-2 outline-offset-[-2px] outline-gray-700' : ''}`}
                    >
                      <td className="px-2 py-2 font-medium">{line.merchant_sku || '—'}</td>
                      <td className="px-2 py-2">{externalId(line.external_id) || '—'}</td>
                      {boxForList != null ? (
                        <>
                          <td className="px-2 py-2 font-semibold">{line.box_counted ?? 0}</td>
                          <td className="px-2 py-2">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                              <span
                                className={`rounded-full px-2 py-0.5 text-xs font-medium ${statusClass(line.status || 'Missing Items')}`}
                              >
                                {line.status === 'Overage'
                                  ? `Overage +${Math.max(0, (line.counted ?? 0) - line.shipped)}`
                                  : line.status || 'Missing Items'}
                              </span>
                              {!line.not_in_list && (
                                <span className="text-xs text-gray-500">
                                  {line.counted ?? 0} counted of {line.shipped} shipped
                                </span>
                              )}
                            </div>
                          </td>
                        </>
                      ) : (
                        <>
                          <td className="px-2 py-2">{line.not_in_list ? '—' : line.shipped}</td>
                          <td className="px-2 py-2">{line.counted ?? 0}</td>
                          <td className="px-2 py-2">
                            {line.not_in_list ? '—' : (line.missing ?? Math.max(0, line.shipped - (line.counted ?? 0)))}
                          </td>
                          <td className="px-2 py-2">
                            <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${statusClass(line.status || 'Missing Items')}`}>
                              {line.status || 'Missing Items'}
                            </span>
                          </td>
                        </>
                      )}
                      <td className="px-2 py-2">
                        {(line.counted ?? 0) > 0 && !selected?.trashed_at ? (
                          <button
                            type="button"
                            className="text-sm font-medium text-indigo-700 hover:text-indigo-900"
                            onClick={() => void loadUnits(line)}
                          >
                            {boxLineId === line.id ? 'Hide' : 'Edit'}
                          </button>
                        ) : (
                          '—'
                        )}
                      </td>
                    </tr>
                    {boxLineId === line.id && (
                      <tr key={`${line.id}-boxes`} className="border-b border-gray-200 bg-white">
                        <td colSpan={tableColumns} className="px-3 py-3">
                          {boxesLoading ? (
                            <p className="text-sm text-gray-500">Loading units…</p>
                          ) : (
                            <div className="max-h-64 space-y-2 overflow-y-auto">
                              {boxForList ? (
                                <p className="text-xs text-gray-700">
                                  UPC <strong>{externalId(line.external_id) || '—'}</strong>
                                  {' · '}
                                  {boxUnits.filter((unit) => unit.box_number === boxForList).length} in Box {boxForList}
                                </p>
                              ) : (
                                <p className="text-xs text-gray-500">
                                  One row per counted unit. Changing a box does not change the count, and the new number
                                  cannot skip a box that is not in use yet. Delete removes that unit and lowers the
                                  count by 1. A blank box is a unit that was counted before a box number was saved.
                                </p>
                              )}
                              {(boxForList ? boxUnits.filter((unit) => unit.box_number === boxForList) : boxUnits).map((unit) => (
                                <div key={unit.unit_number} className="flex items-center gap-2">
                                  <span className="w-28 text-sm text-gray-700">Unit {unit.unit_number}</span>
                                  <input
                                    key={`${unit.box_number ?? ''}:${unit.scan_id ?? ''}`}
                                    defaultValue={unit.box_number ? String(unit.box_number) : ''}
                                    ref={(node) => {
                                      const key = String(unit.unit_number)
                                      if (node) unitBoxRefs.current[key] = node
                                      else delete unitBoxRefs.current[key]
                                    }}
                                    onChange={(event) => {
                                      noteShipmentEdit()
                                      const next = digitsOnly(event.target.value)
                                      if (event.target.value !== next) event.target.value = next
                                    }}
                                    inputMode="numeric"
                                    placeholder="Box"
                                    aria-label={`Box for unit ${unit.unit_number}`}
                                    className="w-24 rounded-lg border border-gray-300 px-2 py-1 text-sm"
                                  />
                                  <button
                                    type="button"
                                    disabled={
                                      savingUnit === String(unit.unit_number) || savingUnit === `delete:${unit.unit_number}`
                                    }
                                    className="rounded-lg bg-white px-2 py-1 text-sm font-medium text-gray-800 ring-1 ring-gray-300 hover:bg-gray-50 disabled:opacity-50"
                                    onClick={() => void saveUnit(line, unit)}
                                  >
                                    {savingUnit === String(unit.unit_number) ? 'Saving…' : 'Save'}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={
                                      savingUnit === String(unit.unit_number) || savingUnit === `delete:${unit.unit_number}`
                                    }
                                    className="rounded-lg bg-white px-2 py-1 text-sm font-medium text-red-700 ring-1 ring-red-200 hover:bg-red-50 disabled:opacity-50"
                                    onClick={() => void deleteUnit(line, unit)}
                                  >
                                    {savingUnit === `delete:${unit.unit_number}` ? 'Deleting…' : 'Delete'}
                                  </button>
                                </div>
                              ))}
                            </div>
                          )}
                        </td>
                      </tr>
                    )}
                    </Fragment>
                  ))
                )}
              </tbody>
            </table>
          </div>
          {lineTotal > LINE_PAGE_SIZE && (
            <div className="mt-3 flex items-center justify-end gap-3 text-sm text-gray-600">
              <button
                type="button"
                disabled={lineOffset === 0}
                className="rounded-lg px-2 py-1 ring-1 ring-gray-300 disabled:opacity-40"
                onClick={() => setLineOffset(Math.max(0, lineOffset - LINE_PAGE_SIZE))}
              >
                Previous
              </button>
              <span>
                {linePage} / {linePageCount}
              </span>
              <button
                type="button"
                disabled={lineOffset + LINE_PAGE_SIZE >= lineTotal}
                className="rounded-lg px-2 py-1 ring-1 ring-gray-300 disabled:opacity-40"
                onClick={() => setLineOffset(lineOffset + LINE_PAGE_SIZE)}
              >
                Next
              </button>
            </div>
          )}
        </section>
      )}
      {shortcutTool && (
        <FbaToolShortcutModal
          tool={shortcutTool}
          tools={shortcutTools}
          onSelect={setShortcutTool}
          onClose={() => setShortcutTool(null)}
        />
      )}
      {labelDesignDialog && (
        <FnskuLabelDesignModal
          mode={labelDesignDialog.mode}
          initialRemember={labelDesignRemembered}
          onCancel={() => setLabelDesignDialog(null)}
          onConfirm={confirmLabelDesign}
        />
      )}
      {pendingArchive && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          role="presentation"
          onClick={() => {
            if (!archiving) setPendingArchive(null)
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="archive-shipment-title"
            className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl"
            onClick={(event) => event.stopPropagation()}
          >
            <h2 id="archive-shipment-title" className="text-lg font-semibold text-gray-900">
              Archive {pendingArchive.shipment_id}
            </h2>
            <p className="mt-2 text-sm text-gray-600">
              Choose the folder for this shipment in Completed shipments. Anyone this shipment is shared with can archive it, including before counting starts.
            </p>
            {folders.length === 0 ? (
              <p className="mt-4 text-sm text-gray-700">Create a folder above, then archive this shipment into it.</p>
            ) : (
              <label className="mt-4 block text-sm text-gray-700">
                Folder
                <select
                  aria-label="Folder for the archived shipment"
                  value={archiveFolderId}
                  disabled={archiving}
                  className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-800 disabled:opacity-50"
                  onChange={(event) => {
                    setArchiveFolderId(event.target.value)
                    setArchiveError(null)
                  }}
                >
                  <option value="">Choose a folder</option>
                  {folders.map((folder) => (
                    <option key={folder.id} value={folder.id}>
                      {folder.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {archiveError && <p className="mt-2 text-sm text-red-700">{archiveError}</p>}
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={archiving}
                className="rounded-lg px-3 py-1.5 text-sm font-medium text-gray-700 ring-1 ring-gray-300 hover:bg-gray-50 disabled:opacity-50"
                onClick={() => setPendingArchive(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={archiving || folders.length === 0 || !archiveFolderId}
                className="rounded-lg bg-gray-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-gray-800 disabled:opacity-50"
                onClick={() => void confirmArchive()}
              >
                {archiving ? 'Archiving…' : 'Archive'}
              </button>
            </div>
          </div>
        </div>
      )}
      {shareTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          role="presentation"
          onClick={() => {
            if (!shareSaving) setShareTarget(null)
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="share-shipment-title"
            className="flex max-h-[85vh] w-full max-w-md flex-col rounded-xl bg-white p-5 shadow-xl"
            onClick={(event) => event.stopPropagation()}
          >
            <h2 id="share-shipment-title" className="text-lg font-semibold text-gray-900">
              Share {shareTarget.shipment_id}
            </h2>
            <p className="mt-2 text-sm text-gray-600">
              Choose who can open this shipment. You always keep access. Shipments already shared with
              everyone stay that way until you save a different choice.
            </p>
            <label className="mt-4 flex items-start gap-2 text-sm text-gray-800">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={shareEveryone}
                onChange={(event) => {
                  setShareEveryone(event.target.checked)
                  setShareFormError(null)
                }}
              />
              <span>
                <span className="font-medium">Everyone</span>
                <span className="mt-0.5 block text-xs text-gray-500">
                  Anyone who can use FBA Order Checker can open it.
                </span>
              </span>
            </label>
            <input
              value={shareQuery}
              onChange={(event) => setShareQuery(event.target.value)}
              placeholder="Search people"
              disabled={shareEveryone || shareLoading}
              className="mt-3 rounded-lg border border-gray-300 px-3 py-1.5 text-sm disabled:bg-gray-50"
            />
            <div className="mt-2 min-h-24 flex-1 space-y-1 overflow-y-auto rounded-lg border border-gray-200 p-2">
              {shareLoading ? (
                <p className="px-1 py-2 text-sm text-gray-500">Loading people…</p>
              ) : visibleShareUsers.length === 0 ? (
                <p className="px-1 py-2 text-sm text-gray-500">No matching people.</p>
              ) : (
                visibleShareUsers.map((person) => (
                  <label key={person.id} className="flex items-center gap-2 rounded px-1 py-1 text-sm hover:bg-gray-50">
                    <input
                      type="checkbox"
                      disabled={shareEveryone}
                      checked={!shareEveryone && shareSelected.includes(person.id)}
                      onChange={() => {
                        setShareSelected((current) =>
                          current.includes(person.id)
                            ? current.filter((id) => id !== person.id)
                            : [...current, person.id],
                        )
                        setShareFormError(null)
                      }}
                    />
                    <span className={shareEveryone ? 'text-gray-400' : 'text-gray-800'}>
                      {person.name}
                      <span className="ml-2 text-xs text-gray-500">{person.email}</span>
                    </span>
                  </label>
                ))
              )}
            </div>
            {shareFormError && <p className="mt-2 text-sm text-red-700">{shareFormError}</p>}
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={shareSaving}
                className="rounded-lg px-3 py-1.5 text-sm font-medium text-gray-700 ring-1 ring-gray-300 hover:bg-gray-50 disabled:opacity-50"
                onClick={() => setShareTarget(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={shareSaving || shareLoading || (!shareEveryone && shareSelected.length === 0)}
                className="rounded-lg bg-gray-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-gray-800 disabled:opacity-50"
                onClick={() => void saveShare()}
              >
                {shareSaving ? 'Saving…' : 'Save'}
              </button>
            </div>
          </div>
        </div>
      )}
      {duplicateUpload && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          role="presentation"
          onClick={() => setDuplicateUpload(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="duplicate-shipment-title"
            className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl"
            onClick={(event) => event.stopPropagation()}
          >
            <h2 id="duplicate-shipment-title" className="text-lg font-semibold text-gray-900">
              Shipment already uploaded
            </h2>
            <p className="mt-2 text-sm text-gray-600">{duplicateUpload}</p>
            <div className="mt-5 flex justify-end">
              <button
                type="button"
                className="rounded-lg bg-gray-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-gray-800"
                onClick={() => setDuplicateUpload(null)}
              >
                OK
              </button>
            </div>
          </div>
        </div>
      )}
      {pendingArchiveFolder && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          role="presentation"
          onClick={() => {
            if (!folderBusy) setPendingArchiveFolder(null)
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="archive-folder-title"
            className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl"
            onClick={(event) => event.stopPropagation()}
          >
            <h2 id="archive-folder-title" className="text-lg font-semibold text-gray-900">
              Archive this folder?
            </h2>
            <p className="mt-2 text-sm text-gray-600">
              All active shipments in <span className="font-medium text-gray-800">{pendingArchiveFolder.name}</span>
              {pendingArchiveFolder.shipment_count > 0
                ? ` (${pendingArchiveFolder.shipment_count} in this list)`
                : ''}{' '}
              will move to Completed shipments and stay in the same folder there. Nothing moves until you confirm.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={folderBusy}
                className="rounded-lg px-3 py-1.5 text-sm font-medium text-gray-700 ring-1 ring-gray-300 hover:bg-gray-50 disabled:opacity-50"
                onClick={() => setPendingArchiveFolder(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={folderBusy}
                className="rounded-lg bg-gray-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-gray-800 disabled:opacity-50"
                onClick={() => void confirmArchiveFolder()}
              >
                {folderBusy ? 'Archiving…' : 'Archive folder'}
              </button>
            </div>
          </div>
        </div>
      )}
      {pendingDeleteFolder && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          role="presentation"
          onClick={() => {
            if (!folderBusy) setPendingDeleteFolder(null)
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-folder-title"
            className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl"
            onClick={(event) => event.stopPropagation()}
          >
            <h2 id="delete-folder-title" className="text-lg font-semibold text-gray-900">
              Delete this folder?
            </h2>
            <p className="mt-2 text-sm text-gray-600">
              {pendingDeleteFolder.name} will be removed. The shipments stay in the list. They are only taken out of
              this folder.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={folderBusy}
                className="rounded-lg px-3 py-1.5 text-sm font-medium text-gray-700 ring-1 ring-gray-300 hover:bg-gray-50 disabled:opacity-50"
                onClick={() => setPendingDeleteFolder(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={folderBusy}
                className="rounded-lg bg-red-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-800 disabled:opacity-50"
                onClick={() => void confirmDeleteFolder()}
              >
                {folderBusy ? 'Deleting…' : 'Delete folder'}
              </button>
            </div>
          </div>
        </div>
      )}
      {pendingRemove && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          role="presentation"
          onClick={() => {
            if (!deletingId) setPendingRemove(null)
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="remove-shipment-title"
            className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl"
            onClick={(event) => event.stopPropagation()}
          >
            <h2 id="remove-shipment-title" className="text-lg font-semibold text-gray-900">
              {pendingRemove.mode === 'empty'
                ? 'Empty Trash?'
                : pendingRemove.mode === 'purge'
                  ? 'Remove this shipment for good?'
                  : 'Remove this shipment?'}
            </h2>
            <p className="mt-2 text-sm text-gray-600">
              {pendingRemove.mode === 'empty'
                ? 'Are you sure you want to empty Trash? Every shipment in Trash will be permanently removed.'
                : pendingRemove.mode === 'purge'
                  ? `Are you sure you want to permanently remove shipment ${pendingRemove.upload.shipment_id}? This cannot be undone.`
                  : `Are you sure you want to remove shipment ${pendingRemove.upload.shipment_id}? It will move to Trash and stay there until you delete it or empty Trash.`}
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={Boolean(deletingId)}
                className="rounded-lg px-3 py-1.5 text-sm font-medium text-gray-700 ring-1 ring-gray-300 hover:bg-gray-50 disabled:opacity-50"
                onClick={() => setPendingRemove(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={Boolean(deletingId)}
                className="rounded-lg bg-red-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-800 disabled:opacity-50"
                onClick={() => void confirmDelete()}
              >
                {deletingId
                  ? 'Removing…'
                  : pendingRemove.mode === 'empty'
                    ? 'Empty trash'
                    : pendingRemove.mode === 'purge'
                      ? 'Delete'
                      : 'Move to Trash'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
