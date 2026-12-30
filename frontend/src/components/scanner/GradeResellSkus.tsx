import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { gradeResellApi } from '../../services/api'
import GradeResellCatalog from './GradeResellCatalog'
import { detectPrinterDpi, SUPPORTED_DPIS, type LabelDpi, type LabelPrintMode } from '../../utils/warehouseLabel'
import {
  buildGradeResellBatchPdfBlob,
  buildGradeResellBatchZpl,
  buildGradeResellPdfBlob,
  buildGradeResellZpl,
  computeGradeResellScanStatus,
  formatGradeResellPrice,
  getGradeResellDpi,
  getGradeResellPrinter,
  getGradeResellPrintMode,
  GR_LABEL_HEIGHT_IN,
  GR_LABEL_WIDTH_IN,
  GRADE_RESELL_BATCH_PDF_FILENAME,
  GRADE_RESELL_STATUS_LABELS,
  renderGradeResellCanvas,
  saveGradeResellDpi,
  saveGradeResellPrinter,
  saveGradeResellPrintMode,
  scanMatchesGradeResellProduct,
  suggestedGradeResellPdfFilename,
  type GradeResellLabelProduct,
  type GradeResellScanStatus,
} from '../../utils/gradeResellLabel'
import { auditAction } from '../../lib/auditEvents'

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

/** Sample product shown in the label preview before anything is scanned. */
const SAMPLE_PRODUCT: GradeResellLabelProduct = {
  upc: '605671170047',
  external_id: 'amzn.gr.195021736660-UG',
  vendor: 'DNK',
  style: 'UG-M-KANE',
  color: 'BLACK MOLDED',
  size: '44 M',
  price: 99.95,
}

/** The printed bitmap at 203 dpi, scaled to fit the card, so the preview is a true proof. */
function LabelPreview({ product }: { product: GradeResellLabelProduct }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const target = canvasRef.current
    if (!target) return
    const rendered = renderGradeResellCanvas(product, 203)
    target.width = rendered.width
    target.height = rendered.height
    const ctx = target.getContext('2d')
    if (ctx) ctx.drawImage(rendered, 0, 0)
  }, [product])

  return (
    <canvas
      ref={canvasRef}
      className="w-full bg-white"
      style={{
        aspectRatio: `${GR_LABEL_WIDTH_IN} / ${GR_LABEL_HEIGHT_IN}`,
        // Nearest-neighbour upscale so the on-screen proof matches the thermal
        // print (no soft browser anti-alias that looks pixelated on paper).
        imageRendering: 'pixelated',
      }}
    />
  )
}

function formatApiError(err: unknown, fallback: string): string {
  const detail = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail
  if (typeof detail === 'string' && detail.trim()) return detail.trim()
  if (Array.isArray(detail)) {
    return detail
      .map((item) =>
        item && typeof item === 'object' && 'msg' in item
          ? String((item as { msg: string }).msg)
          : String(item),
      )
      .join('; ')
  }
  const ax = err as { message?: string; code?: string }
  if (ax.code === 'ECONNABORTED' || ax.message?.toLowerCase().includes('timeout')) {
    return 'Request timed out. Try a smaller file or check your network connection.'
  }
  if (ax.message?.trim()) return ax.message.trim()
  return fallback
}

function statusBadgeClass(status: GradeResellScanStatus): string {
  switch (status) {
    case 'ready':
      return 'bg-emerald-100 text-emerald-800 border-emerald-200'
    case 'not_found':
      return 'bg-red-100 text-red-800 border-red-200'
    case 'looking_up':
      return 'bg-amber-100 text-amber-800 border-amber-200'
    default:
      return 'bg-gray-100 text-gray-600 border-gray-200'
  }
}

type LabelQueueItem = {
  id: string
  product: GradeResellLabelProduct
  quantity: number
}

function clampLabelQty(value: number): number {
  return Math.max(1, Math.min(99, Number.isFinite(value) ? value : 1))
}

// Scanner wedges often type the same code again right after the field is cleared.
// Ignore that replay briefly. A deliberate second scan of the same UPC is slower.
const SCAN_ECHO_MS = 400

type QueuedScanEcho = { value: string; until: number }

function isExactQueuedEcho(echo: QueuedScanEcho | null, next: string): boolean {
  if (!echo || Date.now() > echo.until) return false
  const trimmed = next.trim()
  return Boolean(trimmed) && trimmed === echo.value
}

export default function GradeResellSkus() {
  const scanInputRef = useRef<HTMLInputElement>(null)
  const pendingPrintScanRef = useRef<string | null>(null)
  const printingRef = useRef(false)
  const queueIdRef = useRef(0)
  // Each scan gets an id; it advances whenever the scan field is cleared. A scan
  // can only add to the queue once, no matter how many code paths try to commit it.
  const scanSessionRef = useRef(0)
  const lookupSeqRef = useRef(0)
  const lastQueuedSessionRef = useRef(-1)
  const scanValueRef = useRef('')
  const queuedEchoRef = useRef<QueuedScanEcho | null>(null)
  const [scanValue, setScanValue] = useState('')
  const [product, setProduct] = useState<GradeResellLabelProduct | null>(null)
  const [lookupError, setLookupError] = useState(false)
  const [notFoundDetail, setNotFoundDetail] = useState<string | null>(null)
  const [lookingUp, setLookingUp] = useState(false)
  const [quantity, setQuantity] = useState(1)
  const [printMode, setPrintMode] = useState<LabelPrintMode>(() => getGradeResellPrintMode())
  const [queue, setQueue] = useState<LabelQueueItem[]>([])
  const [printing, setPrinting] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const [printers, setPrinters] = useState<DesktopPrinter[]>([])
  const [selectedPrinter, setSelectedPrinter] = useState('')
  const [selectedDpi, setSelectedDpi] = useState<LabelDpi>(getGradeResellDpi())
  const [loadingPrinters, setLoadingPrinters] = useState(false)
  const isElectron = Boolean(window.desktop?.isElectron)

  const refreshPrinters = useCallback(async (): Promise<string> => {
    if (!window.desktop?.listPrinters) return ''
    setLoadingPrinters(true)
    try {
      const result = await window.desktop.listPrinters()
      const found = result.printers || []
      setPrinters(found)

      const saved = getGradeResellPrinter()
      const current = selectedPrinter.trim()
      let chosen = ''
      if (current && found.some((p) => p.name === current)) {
        chosen = current
      } else if (saved && found.some((p) => p.name === saved)) {
        chosen = saved
      } else {
        chosen = found.find((p) => p.isDefault)?.name || found[0]?.name || ''
      }

      if (chosen) saveGradeResellPrinter(chosen)
      setSelectedPrinter(chosen)

      const detected = detectPrinterDpi(found.find((p) => p.name === chosen)?.displayName || chosen)
      if (detected) {
        setSelectedDpi(detected)
        saveGradeResellDpi(detected)
      }
      return chosen
    } finally {
      setLoadingPrinters(false)
    }
  }, [selectedPrinter])

  useEffect(() => {
    setSelectedPrinter(getGradeResellPrinter())
    if (isElectron) void refreshPrinters()
    scanInputRef.current?.focus()
  }, [isElectron, refreshPrinters])

  const status = useMemo(
    () => computeGradeResellScanStatus(scanValue, product, lookupError, lookingUp),
    [scanValue, product, lookupError, lookingUp],
  )

  const clearScan = useCallback((opts?: { keepMessage?: boolean }) => {
    pendingPrintScanRef.current = null
    lookupSeqRef.current += 1
    scanSessionRef.current += 1
    scanValueRef.current = ''
    setScanValue('')
    setProduct(null)
    setLookupError(false)
    setNotFoundDetail(null)
    if (!opts?.keepMessage) setMessage(null)
    setError(null)
    scanInputRef.current?.focus()
  }, [])

  const queueLabelTotal = useMemo(
    () => queue.reduce((sum, row) => sum + row.quantity, 0),
    [queue],
  )

  const handleSelectPrintMode = (mode: LabelPrintMode) => {
    setPrintMode(mode)
    saveGradeResellPrintMode(mode)
    setError(null)
    setMessage(
      mode === 'queue'
        ? 'Queue mode: scans add to the list. Use Print all when ready.'
        : 'Auto-print: a successful scan prints immediately.',
    )
    scanInputRef.current?.focus()
  }

  const addToQueue = useCallback(
    (item: GradeResellLabelProduct, copies = quantity, session = scanSessionRef.current) => {
      // One scan, one queue add: ignore any later commit of the same scan.
      if (lastQueuedSessionRef.current === session) return
      const scanned = scanValueRef.current.trim()
      // The field was cleared and the wedge typed this same code back in.
      if (isExactQueuedEcho(queuedEchoRef.current, scanned)) return
      lastQueuedSessionRef.current = session
      if (scanned) {
        queuedEchoRef.current = { value: scanned, until: Date.now() + SCAN_ECHO_MS }
      }
      const addQty = clampLabelQty(copies)
      const rows: LabelQueueItem[] = Array.from({ length: addQty }, () => {
        queueIdRef.current += 1
        return { id: `q-${queueIdRef.current}`, product: item, quantity: 1 }
      })
      setQueue((prev) => [...prev, ...rows])
      setMessage(
        addQty === 1 ? `Added ${item.upc} to queue.` : `Added ${item.upc} × ${addQty} to queue.`,
      )
      clearScan({ keepMessage: true })
    },
    [quantity, clearScan],
  )

  useEffect(() => {
    scanValueRef.current = scanValue
  }, [scanValue])

  // Queue mode commits the row when the scan resolves, even if the scanner's
  // Enter never latches the pending-print flag. addToQueue ignores a second
  // commit of the same scan, so Enter and this effect can't both add a row.
  useEffect(() => {
    if (printMode !== 'queue' || status !== 'ready' || !product) return
    const scan = scanValue.trim()
    if (!scan || !scanMatchesGradeResellProduct(scan, product)) return
    if (isExactQueuedEcho(queuedEchoRef.current, scan)) return
    addToQueue(product)
  }, [printMode, status, product, scanValue, addToQueue])

  const updateQueueQty = (id: string, nextQty: number) => {
    setQueue((prev) =>
      prev.map((row) => (row.id === id ? { ...row, quantity: clampLabelQty(nextQty) } : row)),
    )
  }

  const removeFromQueue = (id: string) => {
    setQueue((prev) => prev.filter((row) => row.id !== id))
  }

  const clearQueue = () => {
    setQueue([])
    setMessage('Queue cleared.')
    scanInputRef.current?.focus()
  }

  /** Send ZPL to the selected Zebra (re-detecting once if none is selected). Returns the printer used. */
  const sendZpl = useCallback(
    async (zpl: string): Promise<string> => {
      let printerName = selectedPrinter.trim()
      if (!printerName) printerName = (await refreshPrinters()).trim()
      if (!printerName || !window.desktop?.printZpl) {
        throw new Error('No printer selected. Connect a Zebra printer and pick it below.')
      }
      const result = await window.desktop.printZpl({ printerName, zpl })
      if (!result.ok) throw new Error(result.message || 'Print failed')
      return printerName
    },
    [selectedPrinter, refreshPrinters],
  )

  const printProduct = useCallback(
    async (item: GradeResellLabelProduct) => {
      if (printingRef.current) return
      printingRef.current = true
      setPrinting(true)
      setError(null)
      setMessage(null)
      try {
        if (isElectron) {
          const printerName = await sendZpl(buildGradeResellZpl(item, quantity, selectedDpi))
          setMessage(`Sent ${quantity} label(s) to ${printerName}.`)
          auditAction(
            'grade_resell.print',
            `Printed ${quantity} Grade & Resell label(s) for ${item.upc} on ${printerName}`,
            { upc: item.upc, externalId: item.external_id, quantity, printer: printerName },
          )
        } else {
          const filename = suggestedGradeResellPdfFilename(item)
          downloadBlob(buildGradeResellPdfBlob(item, quantity, selectedDpi), filename)
          auditAction(
            'grade_resell.download_pdf',
            `Downloaded ${quantity} Grade & Resell label(s) as ${filename}`,
            { upc: item.upc, externalId: item.external_id, quantity, filename },
          )
          setMessage(
            `Downloaded PDF (${quantity} label(s)). Open the desktop app for direct Zebra printing.`,
          )
        }
        clearScan({ keepMessage: true })
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Print failed')
      } finally {
        printingRef.current = false
        setPrinting(false)
        scanInputRef.current?.focus()
      }
    },
    [quantity, selectedDpi, isElectron, sendZpl, clearScan],
  )

  const printQueue = useCallback(async () => {
    if (printingRef.current || queue.length === 0) return
    printingRef.current = true
    setPrinting(true)
    setError(null)
    setMessage(null)

    const items = queue.map((row) => ({ product: row.product, copies: clampLabelQty(row.quantity) }))
    const totalLabels = items.reduce((sum, row) => sum + row.copies, 0)
    const upcs = items.map((item) => item.product.upc)
    try {
      if (isElectron) {
        const printerName = await sendZpl(buildGradeResellBatchZpl(items, selectedDpi))
        setMessage(`Sent ${totalLabels} label(s) from ${items.length} product(s) to ${printerName}.`)
        auditAction(
          'grade_resell.print_queue',
          `Printed Grade & Resell queue: ${totalLabels} label(s), ${items.length} product(s) on ${printerName}`,
          { productCount: items.length, quantity: totalLabels, printer: printerName, upcs },
        )
      } else {
        downloadBlob(buildGradeResellBatchPdfBlob(items, selectedDpi), GRADE_RESELL_BATCH_PDF_FILENAME)
        auditAction(
          'grade_resell.download_pdf_queue',
          `Downloaded Grade & Resell queue PDF: ${totalLabels} label(s), ${items.length} product(s)`,
          {
            productCount: items.length,
            quantity: totalLabels,
            filename: GRADE_RESELL_BATCH_PDF_FILENAME,
            upcs,
          },
        )
        setMessage(
          `Downloaded PDF (${totalLabels} label(s) from ${items.length} product(s)). Open the desktop app for direct Zebra printing.`,
        )
      }
      setQueue([])
      clearScan({ keepMessage: true })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Print failed')
    } finally {
      printingRef.current = false
      setPrinting(false)
      scanInputRef.current?.focus()
    }
  }, [queue, selectedDpi, isElectron, sendZpl, clearScan])

  const lookupScan = useCallback(
    async (raw: string) => {
      const scan = raw.trim()
      if (!scan) {
        setProduct(null)
        setLookupError(false)
        setNotFoundDetail(null)
        return
      }
      if (isExactQueuedEcho(queuedEchoRef.current, scan)) {
        scanValueRef.current = ''
        setScanValue('')
        return
      }
      const session = scanSessionRef.current
      const seq = ++lookupSeqRef.current
      setLookingUp(true)
      setError(null)
      try {
        const item: GradeResellLabelProduct = await gradeResellApi.lookup(scan)
        if (seq !== lookupSeqRef.current) return
        setProduct(item)
        setLookupError(false)
        setNotFoundDetail(null)
        if (pendingPrintScanRef.current === scan && session === scanSessionRef.current) {
          pendingPrintScanRef.current = null
          if (printMode === 'queue') {
            addToQueue(item, undefined, session)
          } else {
            await printProduct(item)
          }
        }
      } catch (err) {
        if (seq !== lookupSeqRef.current) return
        if (pendingPrintScanRef.current === scan) pendingPrintScanRef.current = null
        const httpStatus = (err as { response?: { status?: number } })?.response?.status
        setProduct(null)
        if (httpStatus === 404) {
          setLookupError(true)
          setNotFoundDetail(formatApiError(err, 'Not in catalog'))
        } else {
          setLookupError(false)
          setNotFoundDetail(null)
          setError(
            httpStatus === 401
              ? 'This station was signed out. Sign in again.'
              : formatApiError(err, 'Lookup failed. Scan again.'),
          )
        }
      } finally {
        if (seq === lookupSeqRef.current) setLookingUp(false)
      }
    },
    [printProduct, printMode, addToQueue],
  )

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void lookupScan(scanValue)
    }, 200)
    return () => window.clearTimeout(timer)
  }, [scanValue, lookupScan])

  useEffect(() => {
    const scan = scanValue.trim()
    const pending = pendingPrintScanRef.current
    if (!pending || !scan || scan === pending) return
    // The scanner can still be delivering characters after Enter. Keep the
    // pending code aligned with the field instead of dropping the print.
    if (scan.startsWith(pending) || pending.startsWith(scan)) {
      pendingPrintScanRef.current = scan.length >= pending.length ? scan : pending
      return
    }
    pendingPrintScanRef.current = null
  }, [scanValue])

  const handlePrint = useCallback(async () => {
    const scan = scanValue.trim()
    if (!product || !scan || !scanMatchesGradeResellProduct(scan, product) || status !== 'ready') return
    await printProduct(product)
  }, [product, scanValue, status, printProduct])

  const handleAddToQueue = useCallback(() => {
    const scan = scanValue.trim()
    if (!product || !scan || !scanMatchesGradeResellProduct(scan, product) || status !== 'ready') return
    addToQueue(product)
  }, [product, scanValue, status, addToQueue])

  const commitScannedCode = (raw: string) => {
    const scan = raw.trim()
    if (!scan) return
    if (isExactQueuedEcho(queuedEchoRef.current, scan)) {
      scanValueRef.current = ''
      setScanValue('')
      if (scanInputRef.current) scanInputRef.current.value = ''
      return
    }
    scanValueRef.current = scan
    if (scan !== scanValue.trim()) setScanValue(scan)

    const alreadyMatched =
      Boolean(product) &&
      !lookupError &&
      !lookingUp &&
      scanMatchesGradeResellProduct(scan, product as GradeResellLabelProduct)

    if (alreadyMatched && product) {
      pendingPrintScanRef.current = null
      if (printMode === 'queue') addToQueue(product)
      else void printProduct(product)
      return
    }

    pendingPrintScanRef.current = scan
    void lookupScan(scan)
  }

  const handleScanKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' && event.key !== 'Tab') return
    event.preventDefault()
    commitScannedCode(event.currentTarget.value)
  }

  const handleSelectPrinter = (name: string) => {
    setSelectedPrinter(name)
    saveGradeResellPrinter(name)
    const detected = detectPrinterDpi(printers.find((p) => p.name === name)?.displayName || name)
    if (detected) {
      setSelectedDpi(detected)
      saveGradeResellDpi(detected)
    }
  }

  const handleSelectDpi = (dpi: LabelDpi) => {
    setSelectedDpi(dpi)
    saveGradeResellDpi(dpi)
  }

  return (
    <div className="max-w-5xl mx-auto space-y-8 p-4 sm:p-6">
      <div>
        <h1 className="text-2xl font-bold text-[#404040]">Grade &amp; Resell SKUs</h1>
        <p className="text-sm text-gray-600 mt-1">
          Scan a UPC to print its 2.25&quot; × 1.5&quot; label. Vendor, style, color, size, External
          ID, and price come from the GRS Catalog below. Use{' '}
          <span className="font-medium">Auto-print</span> for immediate labels, or{' '}
          <span className="font-medium">Queue mode</span> to scan into a list and Print all.
        </p>
      </div>

      {/* Auto-print vs Queue mode */}
      <section className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold text-gray-800">Scan mode</h2>
          <p className="text-xs text-gray-500">Choice is saved on this device. Default is Auto-print.</p>
        </div>
        <div
          className="inline-flex w-full max-w-xl rounded-full border border-gray-300 bg-gray-100 p-1"
          role="radiogroup"
          aria-label="Scan mode"
        >
          {(
            [
              ['auto', 'Auto-print', 'Scan prints immediately'],
              ['queue', 'Queue mode', 'Scan adds to a list; Print all when ready'],
            ] as const
          ).map(([mode, label, hint]) => (
            <button
              key={mode}
              type="button"
              role="radio"
              aria-checked={printMode === mode}
              onClick={() => handleSelectPrintMode(mode)}
              className={`min-w-0 flex-1 rounded-full px-4 py-2.5 text-center transition ${
                printMode === mode
                  ? 'bg-[#404040] text-white shadow-sm'
                  : 'text-gray-600 hover:bg-white/70 hover:text-gray-900'
              }`}
            >
              <span className="block text-sm font-semibold leading-tight">{label}</span>
              <span
                className={`mt-0.5 block text-[11px] leading-snug ${
                  printMode === mode ? 'text-gray-200' : 'text-gray-500'
                }`}
              >
                {hint}
              </span>
            </button>
          ))}
        </div>
      </section>

      {message && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {message}
        </div>
      )}
      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {error}
        </div>
      )}

      {/* Scanner */}
      <section className="rounded-xl border border-gray-200 bg-white shadow-sm overflow-hidden">
        <div className="grid grid-cols-1 sm:grid-cols-7 gap-0 border-b border-gray-200 bg-gray-50 text-xs font-semibold uppercase tracking-wide text-gray-600">
          <div className="px-4 py-3 sm:col-span-2">Scan</div>
          <div className="px-4 py-3 hidden sm:block">UPC</div>
          <div className="px-4 py-3 hidden sm:col-span-2 sm:block">Style / Color</div>
          <div className="px-4 py-3 hidden sm:block">Size / Price</div>
          <div className="px-4 py-3 hidden sm:block">Status</div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-7 gap-4 p-4 items-start">
          <div className="sm:col-span-2">
            <label className="sm:sr-only" htmlFor="gr-scan">
              Scan UPC
            </label>
            <input
              id="gr-scan"
              ref={scanInputRef}
              type="text"
              autoComplete="off"
              value={scanValue}
              onChange={(e) => {
                const next = e.target.value
                if (isExactQueuedEcho(queuedEchoRef.current, next)) {
                  scanValueRef.current = ''
                  setScanValue('')
                  e.target.value = ''
                  return
                }
                scanValueRef.current = next
                setScanValue(next)
              }}
              onKeyDown={handleScanKeyDown}
              placeholder="Scan UPC…"
              className="w-full rounded-lg border border-gray-300 px-3 py-2.5 text-lg font-mono focus:border-[#404040] focus:ring-1 focus:ring-[#404040]"
            />
            {lookingUp && <p className="text-xs text-gray-500 mt-1">Looking up…</p>}
          </div>

          <div className="sm:col-span-1">
            <p className="text-xs text-gray-500 sm:hidden mb-1">UPC</p>
            <p className="font-mono text-sm font-medium text-gray-900 break-all">{product?.upc || '—'}</p>
            {product?.external_id && (
              <p className="font-mono text-xs text-gray-500 break-all mt-0.5">{product.external_id}</p>
            )}
          </div>

          <div className="sm:col-span-2">
            <p className="text-xs text-gray-500 sm:hidden mb-1">Style / Color</p>
            {product ? (
              <div className="text-sm text-gray-900 leading-snug">
                <p className="text-xs text-gray-600">{product.vendor || '—'}</p>
                <p className="font-semibold">{product.style || '—'}</p>
                {product.color && <p className="text-xs text-gray-700">{product.color}</p>}
              </div>
            ) : (
              <p className="text-sm text-gray-900">—</p>
            )}
          </div>

          <div className="sm:col-span-1">
            <p className="text-xs text-gray-500 sm:hidden mb-1">Size / Price</p>
            <p className="text-sm font-semibold text-gray-900">{product?.size || '—'}</p>
            {product && <p className="text-xs text-gray-700">{formatGradeResellPrice(product.price)}</p>}
          </div>

          <div className="sm:col-span-1">
            <p className="text-xs text-gray-500 sm:hidden mb-1">Status</p>
            <span
              className={`inline-block rounded-full border px-2.5 py-0.5 text-xs font-medium ${statusBadgeClass(status)}`}
            >
              {GRADE_RESELL_STATUS_LABELS[status]}
            </span>
            {status === 'not_found' && notFoundDetail && (
              <p className="mt-1 text-xs text-red-700 leading-snug">{notFoundDetail}</p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 border-t border-gray-100 bg-gray-50/80 px-4 py-3">
          <label className="flex items-center gap-2 text-sm text-gray-700">
            Labels
            <input
              type="number"
              min={1}
              max={99}
              value={quantity}
              onChange={(e) => setQuantity(clampLabelQty(Number(e.target.value) || 1))}
              className="w-16 rounded border border-gray-300 px-2 py-1 text-center"
            />
          </label>
          {printMode === 'queue' ? (
            <button
              type="button"
              disabled={status !== 'ready' || printing || !product}
              onClick={handleAddToQueue}
              className="rounded-lg bg-[#404040] px-4 py-2 text-sm font-medium text-white hover:bg-[#2d2d2d] disabled:opacity-40"
            >
              Add to queue
            </button>
          ) : (
            <button
              type="button"
              disabled={status !== 'ready' || printing || !product}
              onClick={() => void handlePrint()}
              className="rounded-lg bg-[#404040] px-4 py-2 text-sm font-medium text-white hover:bg-[#2d2d2d] disabled:opacity-40"
            >
              {printing ? 'Printing…' : 'Print label'}
            </button>
          )}
          <button
            type="button"
            onClick={() => clearScan()}
            className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm text-gray-700 hover:bg-gray-50"
          >
            Clear
          </button>
          {product && status === 'ready' && (
            <button
              type="button"
              className="text-sm text-gray-600 underline hover:text-gray-900"
              onClick={() =>
                downloadBlob(
                  buildGradeResellPdfBlob(product, quantity, selectedDpi),
                  suggestedGradeResellPdfFilename(product),
                )
              }
            >
              Preview PDF
            </button>
          )}
        </div>
      </section>

      {printMode === 'queue' && (
        <section className="rounded-xl border border-gray-200 bg-white shadow-sm overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-200 bg-gray-50 px-4 py-3">
            <div>
              <h2 className="text-sm font-semibold text-gray-800">Print queue</h2>
              <p className="text-xs text-gray-500 mt-0.5">
                {queue.length === 0
                  ? 'Each scan adds its own row at qty 1, including repeat UPCs, so labels print in scan order.'
                  : `${queue.length} product(s) · ${queueLabelTotal} label(s) total`}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={queue.length === 0 || printing}
                onClick={clearQueue}
                className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-40"
              >
                Clear queue
              </button>
              <button
                type="button"
                disabled={queue.length === 0 || printing}
                onClick={() => void printQueue()}
                className="rounded-lg bg-[#404040] px-4 py-2 text-sm font-medium text-white hover:bg-[#2d2d2d] disabled:opacity-40"
              >
                {printing ? 'Printing…' : queue.length === 0 ? 'Print all' : `Print all (${queueLabelTotal})`}
              </button>
            </div>
          </div>

          {queue.length === 0 ? (
            <p className="px-4 py-6 text-sm text-gray-500">Queue is empty.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full text-sm">
                <thead className="bg-gray-50 text-left text-xs uppercase tracking-wide text-gray-500">
                  <tr>
                    <th className="px-4 py-2 font-semibold">UPC</th>
                    <th className="px-4 py-2 font-semibold">External ID</th>
                    <th className="px-4 py-2 font-semibold">Style / Color</th>
                    <th className="px-4 py-2 font-semibold">Size</th>
                    <th className="px-4 py-2 font-semibold">Price</th>
                    <th className="px-4 py-2 font-semibold w-24">Qty</th>
                    <th className="px-4 py-2 font-semibold w-20" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {queue.map((row) => (
                    <tr key={row.id} className="align-top">
                      <td className="px-4 py-2 font-mono text-xs text-gray-900 whitespace-nowrap">
                        {row.product.upc}
                      </td>
                      <td className="px-4 py-2 font-mono text-xs text-gray-700 whitespace-nowrap">
                        {row.product.external_id || '—'}
                      </td>
                      <td className="px-4 py-2 text-gray-800 max-w-xs">
                        <span className="line-clamp-2">
                          {[row.product.vendor, row.product.style, row.product.color]
                            .filter(Boolean)
                            .join(' · ') || '—'}
                        </span>
                      </td>
                      <td className="px-4 py-2 text-gray-800 whitespace-nowrap">{row.product.size || '—'}</td>
                      <td className="px-4 py-2 text-gray-800 whitespace-nowrap">
                        {formatGradeResellPrice(row.product.price)}
                      </td>
                      <td className="px-4 py-2">
                        <input
                          type="number"
                          min={1}
                          max={99}
                          value={row.quantity}
                          disabled={printing}
                          onChange={(e) => updateQueueQty(row.id, Number(e.target.value) || 1)}
                          className="w-16 rounded border border-gray-300 px-2 py-1 text-center disabled:opacity-50"
                          aria-label={`Quantity for ${row.product.upc}`}
                        />
                      </td>
                      <td className="px-4 py-2 text-right">
                        <button
                          type="button"
                          disabled={printing}
                          onClick={() => removeFromQueue(row.id)}
                          className="text-sm text-red-700 hover:text-red-900 disabled:opacity-40"
                        >
                          Remove
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Label preview — one fixed 2.25" × 1.5" stock */}
      <section className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold text-gray-800">Label</h2>
          <p className="text-xs text-gray-500">
            The preview is the exact image sent to the printer.
          </p>
        </div>
        <div className="max-w-sm rounded-lg border-2 border-[#404040] bg-gray-50 p-2 ring-1 ring-[#404040]">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-sm font-medium text-gray-800">
              {GR_LABEL_WIDTH_IN}&quot; × {GR_LABEL_HEIGHT_IN}&quot;
            </span>
          </div>
          <div className="overflow-hidden rounded border border-gray-300">
            <LabelPreview product={product ?? SAMPLE_PRODUCT} />
          </div>
        </div>
        {!product && (
          <p className="text-xs text-gray-400">Showing a sample label; scan a UPC to preview the real one.</p>
        )}
      </section>

      {/* Printer selection */}
      <section className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm space-y-3">
        <h2 className="text-sm font-semibold text-gray-800">Zebra printer</h2>
        {isElectron ? (
          <>
            <p className="text-xs text-gray-600">
              Printers connected to this computer are detected automatically — no IP or port needed.
              Plug in your Zebra printer, then pick it below. Use Refresh after connecting a new one.
              This choice is saved separately from Label Station.
            </p>
            <div className="flex flex-wrap gap-3 items-end">
              <label className="text-sm">
                <span className="block text-gray-600 mb-1">Printer</span>
                <select
                  value={selectedPrinter}
                  onChange={(e) => handleSelectPrinter(e.target.value)}
                  disabled={loadingPrinters}
                  className="rounded border border-gray-300 px-3 py-2 text-sm w-72 bg-white disabled:opacity-50"
                >
                  {printers.length === 0 && (
                    <option value="">{loadingPrinters ? 'Detecting printers…' : 'No printers detected'}</option>
                  )}
                  {printers.map((p) => (
                    <option key={p.name} value={p.name}>
                      {p.displayName}
                      {p.isDefault ? ' (default)' : ''}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-sm">
                <span className="block text-gray-600 mb-1">Print resolution</span>
                <select
                  value={selectedDpi}
                  onChange={(e) => handleSelectDpi(Number(e.target.value) as LabelDpi)}
                  className="rounded border border-gray-300 px-3 py-2 text-sm w-40 bg-white"
                >
                  {SUPPORTED_DPIS.map((dpi) => (
                    <option key={dpi} value={dpi}>
                      {dpi} dpi
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                onClick={() => void refreshPrinters()}
                disabled={loadingPrinters}
                className="rounded-lg border border-gray-300 px-3 py-2 text-sm hover:bg-gray-50 disabled:opacity-50"
              >
                {loadingPrinters ? 'Refreshing…' : 'Refresh'}
              </button>
            </div>
            <p className="text-xs text-gray-500">
              Match this to your printer&apos;s print head (e.g. ZD420-203 = 203 dpi, ZD420-300 = 300
              dpi). It&apos;s auto-detected from the printer name when possible; set it manually if the
              label prints too small or gets cut off.
            </p>
          </>
        ) : (
          <p className="text-xs text-gray-600">
            Open the desktop app to print directly to a connected Zebra printer. In the browser,
            labels download as a PDF you can print manually.
          </p>
        )}
      </section>

      <GradeResellCatalog
        onSelectScan={(upc) => {
          setScanValue(upc)
          scanInputRef.current?.focus()
        }}
        onImported={() => {
          // Refresh the scan on screen so it cannot print outdated details.
          void lookupScan(scanValueRef.current)
        }}
      />
    </div>
  )
}
