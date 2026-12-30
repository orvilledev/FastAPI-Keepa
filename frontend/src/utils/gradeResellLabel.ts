import JsBarcode from 'jsbarcode'
import { jsPDF } from 'jspdf'
import {
  canvasToZplGraphic,
  DEFAULT_LABEL_DPI,
  DEFAULT_LABEL_PRINT_MODE,
  LABEL_PRINT_MODES,
  PRINTER_DPI_KEY,
  PRINTER_NAME_KEY,
  SUPPORTED_DPIS,
  type LabelDpi,
  type LabelPrintMode,
} from './warehouseLabel'

/**
 * Grade & Resell SKUs label: 2.25" × 1.5" stock.
 *
 *   Vendor
 *   STYLE (bold)
 *   COLOR (bold)                    SIZE (bold, right)
 *   External ID (bold, small)
 *
 *   |||||||||||||| (Code 128)       $PRICE (bold, largest)
 *    UPC
 *
 * Every line is measured and shrunk or wrapped to stay inside the margins, then the
 * label is rendered at the printer's own dpi and thresholded to black/white. The PDF,
 * the Zebra raster, and the on-screen preview all come from this one canvas, so what
 * the preview shows is what prints.
 */

const BASE_DPI = 203
/** Turns the soft grey edges of canvas text solid black for thermal stock. */
const MONO_THRESHOLD = 200
const FONT_FAMILY = 'Helvetica, Arial, sans-serif'
/** Heights above and below the baseline, as a share of the font size. */
const CAP = 0.74
const DESCENT = 0.22

export const GR_LABEL_WIDTH_IN = 2.25
export const GR_LABEL_HEIGHT_IN = 1.5
const BASE_W = 457
const BASE_H = 304
const PAGE_W_PT = 162
const PAGE_H_PT = 108

/** Sizes in 203-dpi dots. */
const LAYOUT = {
  /** About 0.11" and 0.10": keeps everything clear of the die-cut edge. */
  padX: 22,
  padY: 20,
  vendorFont: 26,
  styleFont: 42,
  colorFont: 42,
  /** A color that would shrink below this goes onto two lines instead. */
  colorWrapBelow: 30,
  externalIdFont: 26,
  minFont: 13,
  lineGap: 9,
  wrapGap: 6,
  sizeFont: 46,
  sizeMaxShare: 0.36,
  columnGap: 20,
  /** Least space between the text and the barcode. */
  blockGap: 12,
  barcodeHeight: 66,
  barcodeMaxShare: 0.64,
  upcGap: 7,
  upcFont: 28,
  priceFont: 54,
}

export type GradeResellLabelProduct = {
  upc: string
  external_id: string
  vendor: string
  style: string
  color: string
  size: string
  price: number
}

export type GradeResellPrintItem = {
  product: GradeResellLabelProduct
  copies: number
}

type Line = { text: string; font: number; bold: boolean }

function normalizeDpi(dpi: number | undefined): LabelDpi {
  return (SUPPORTED_DPIS as readonly number[]).includes(dpi ?? NaN)
    ? (dpi as LabelDpi)
    : DEFAULT_LABEL_DPI
}

export function formatGradeResellPrice(price: number): string {
  const value = Number(price)
  if (!Number.isFinite(value)) return ''
  return `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function setFont(ctx: CanvasRenderingContext2D, px: number, bold: boolean) {
  ctx.font = `${bold ? 'bold ' : ''}${px}px ${FONT_FAMILY}`
}

function textWidth(ctx: CanvasRenderingContext2D, text: string, font: number, bold: boolean): number {
  setFont(ctx, font, bold)
  // The outline added in drawText is slightly wider than the glyphs.
  return Math.ceil(ctx.measureText(text).width) + outline(font)
}

/** Thickens large text for thermal stock. Small text gets none, so letters stay open. */
function outline(font: number): number {
  return Math.floor(font * 0.03)
}

/** Largest font up to `maxFont` that fits. Only text that cannot fit at `minFont` is cut. */
function fitLine(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxFont: number,
  minFont: number,
  bold: boolean
): Line {
  let font = maxFont
  while (font > minFont && textWidth(ctx, text, font, bold) > maxWidth) font -= 1
  if (textWidth(ctx, text, font, bold) <= maxWidth) return { text, font, bold }
  let cut = text
  while (cut && textWidth(ctx, `${cut}…`, font, bold) > maxWidth) cut = cut.slice(0, -1)
  return { text: `${cut.trimEnd()}…`, font, bold }
}

/** Two lines at the split that allows the largest font. Null when there is only one word. */
function fitTwoLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxFont: number,
  minFont: number,
  bold: boolean
): Line[] | null {
  const words = text.split(/\s+/).filter(Boolean)
  let best: Line[] | null = null
  for (let i = 1; i < words.length; i += 1) {
    const parts = [words.slice(0, i).join(' '), words.slice(i).join(' ')]
    const fits = parts.map((part) => fitLine(ctx, part, maxWidth, maxFont, minFont, bold))
    const font = Math.min(fits[0].font, fits[1].font)
    if (!best || font > best[0].font) best = fits.map((fit) => ({ ...fit, font }))
  }
  return best
}

function drawText(ctx: CanvasRenderingContext2D, line: Line, x: number, baseline: number) {
  setFont(ctx, line.font, line.bold)
  const stroke = outline(line.font)
  if (stroke > 0) {
    ctx.lineJoin = 'round'
    ctx.lineWidth = stroke
    ctx.strokeStyle = '#000000'
    ctx.strokeText(line.text, x, baseline)
  }
  ctx.fillStyle = '#000000'
  ctx.fillText(line.text, x, baseline)
}

/** Code 128 at the widest whole-dot bar that fits, so bars stay sharp. */
function renderBarcode(value: string, maxWidth: number, height: number, scale: number) {
  for (let module = Math.max(1, Math.round(3 * scale)); module >= 1; module -= 1) {
    try {
      const canvas = document.createElement('canvas')
      JsBarcode(canvas, value, {
        format: 'CODE128',
        width: module,
        height,
        displayValue: false,
        margin: 0,
        background: '#ffffff',
        lineColor: '#000000',
      })
      if (canvas.width <= maxWidth) return canvas
    } catch {
      return null
    }
  }
  return null
}

export function renderGradeResellCanvas(
  product: GradeResellLabelProduct,
  dpi: number = DEFAULT_LABEL_DPI
): HTMLCanvasElement {
  const scale = normalizeDpi(dpi) / BASE_DPI
  const d = (value: number) => Math.round(value * scale)
  const W = Math.floor(BASE_W * scale)
  const H = Math.floor(BASE_H * scale)

  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return canvas

  ctx.imageSmoothingEnabled = false
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, W, H)
  ctx.textBaseline = 'alphabetic'

  const left = d(LAYOUT.padX)
  const right = W - left
  const top = d(LAYOUT.padY)
  const bottom = H - top
  const innerWidth = right - left
  const minFont = d(LAYOUT.minFont)
  const clean = (value: string) => (value || '').trim().replace(/\s+/g, ' ')

  // Bottom row, anchored to the bottom margin: barcode with its number, then the price.
  const upc = clean(product.upc)
  const barcode = upc
    ? renderBarcode(upc, Math.floor(innerWidth * LAYOUT.barcodeMaxShare), d(LAYOUT.barcodeHeight), scale)
    : null
  const barcodeWidth = barcode?.width ?? Math.floor(innerWidth * 0.5)
  const upcLine = fitLine(ctx, upc, barcodeWidth, d(LAYOUT.upcFont), minFont, false)
  const barcodeTop =
    bottom - Math.ceil(upcLine.font * CAP) - d(LAYOUT.upcGap) - d(LAYOUT.barcodeHeight)
  if (barcode) ctx.drawImage(barcode, left, barcodeTop)
  ctx.textAlign = 'center'
  if (upc) drawText(ctx, upcLine, left + Math.round(barcodeWidth / 2), bottom - 1)

  const price = formatGradeResellPrice(product.price)
  if (price) {
    const room = innerWidth - barcodeWidth - d(LAYOUT.columnGap)
    const line = fitLine(ctx, price, room, d(LAYOUT.priceFont), minFont, true)
    const middle = barcodeTop + d(LAYOUT.barcodeHeight) / 2
    ctx.textAlign = 'right'
    drawText(ctx, line, right - 1, Math.round(middle + (line.font * CAP) / 2))
  }

  // Text block. `shrink` only drops below 1 if the lines are too tall for the space left.
  const available = barcodeTop - d(LAYOUT.blockGap) - top
  const layoutText = (shrink: number) => {
    const f = (value: number) => Math.max(minFont, Math.round(d(value) * shrink))
    const sizeText = clean(product.size)
    const size = sizeText
      ? fitLine(ctx, sizeText, Math.floor(innerWidth * LAYOUT.sizeMaxShare), f(LAYOUT.sizeFont), minFont, true)
      : null
    const colorWidth = size
      ? innerWidth - textWidth(ctx, size.text, size.font, true) - d(LAYOUT.columnGap)
      : innerWidth

    const full = (value: string, font: number, bold: boolean): Line[] => {
      const text = clean(value)
      return text ? [fitLine(ctx, text, innerWidth, f(font), minFont, bold)] : []
    }

    let color: Line[] = []
    const colorText = clean(product.color)
    if (colorText) {
      const single = fitLine(ctx, colorText, colorWidth, f(LAYOUT.colorFont), minFont, true)
      const wrapped =
        single.font < f(LAYOUT.colorWrapBelow)
          ? fitTwoLines(ctx, colorText, colorWidth, f(LAYOUT.colorFont), minFont, true)
          : null
      color = wrapped && wrapped[0].font > single.font ? wrapped : [single]
    }

    // The size shares the color's row, which is as tall as the taller of the two.
    const colorHeight =
      color.reduce((sum, line) => sum + Math.ceil(line.font * CAP), 0) +
      Math.max(0, color.length - 1) * d(LAYOUT.wrapGap)
    const sizeHeight = size ? Math.ceil(size.font * CAP) : 0
    const rowHeight = Math.max(colorHeight, sizeHeight)

    const vendor = full(product.vendor, LAYOUT.vendorFont, false)
    const style = full(product.style, LAYOUT.styleFont, true)
    const externalId = full(product.external_id, LAYOUT.externalIdFont, true)
    const heights = [
      ...[...vendor, ...style].map((line) => Math.ceil(line.font * CAP)),
      ...(rowHeight ? [rowHeight] : []),
      ...externalId.map((line) => Math.ceil(line.font * (CAP + DESCENT))),
    ]
    const height =
      heights.reduce((sum, value) => sum + value, 0) + Math.max(0, heights.length - 1) * d(LAYOUT.lineGap)
    return { vendor, style, color, size, externalId, colorHeight, sizeHeight, rowHeight, height }
  }

  let text = layoutText(1)
  for (let shrink = 0.95; text.height > available && shrink >= 0.4; shrink -= 0.05) {
    text = layoutText(shrink)
  }

  let y = top
  const drawLeft = (line: Line) => {
    y += Math.ceil(line.font * CAP)
    ctx.textAlign = 'left'
    drawText(ctx, line, left + 1, y)
    y += d(LAYOUT.lineGap)
  }
  text.vendor.forEach(drawLeft)
  text.style.forEach(drawLeft)
  if (text.rowHeight) {
    let colorY = y + Math.round((text.rowHeight - text.colorHeight) / 2)
    ctx.textAlign = 'left'
    text.color.forEach((line) => {
      colorY += Math.ceil(line.font * CAP)
      drawText(ctx, line, left + 1, colorY)
      colorY += d(LAYOUT.wrapGap)
    })
    if (text.size) {
      ctx.textAlign = 'right'
      drawText(ctx, text.size, right - 1, y + Math.round((text.rowHeight + text.sizeHeight) / 2))
    }
    y += text.rowHeight + d(LAYOUT.lineGap)
  }
  text.externalId.forEach(drawLeft)

  const image = ctx.getImageData(0, 0, W, H)
  const { data } = image
  for (let i = 0; i < data.length; i += 4) {
    const luminance = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]
    const value = luminance < MONO_THRESHOLD ? 0 : 255
    data[i] = value
    data[i + 1] = value
    data[i + 2] = value
    data[i + 3] = 255
  }
  ctx.putImageData(image, 0, 0)
  return canvas
}

function clampCopies(copies: number): number {
  return Math.max(1, Math.min(Number.isFinite(copies) ? Math.round(copies) : 1, 99))
}

export function buildGradeResellZpl(
  product: GradeResellLabelProduct,
  copies = 1,
  dpi: number = DEFAULT_LABEL_DPI
): string {
  const canvas = renderGradeResellCanvas(product, dpi)
  const { hex, totalBytes, bytesPerRow } = canvasToZplGraphic(canvas)
  return [
    '^XA',
    '^LH0,0',
    `^PW${canvas.width}`,
    `^LL${canvas.height}`,
    `^FO0,0^GFA,${totalBytes},${totalBytes},${bytesPerRow},${hex}^FS`,
    `^PQ${clampCopies(copies)},0,0,N`,
    '^XZ',
  ].join('\n')
}

export function buildGradeResellBatchZpl(
  items: GradeResellPrintItem[],
  dpi: number = DEFAULT_LABEL_DPI
): string {
  return items.map((item) => buildGradeResellZpl(item.product, item.copies, dpi)).join('\n')
}

export function buildGradeResellBatchPdfBlob(
  items: GradeResellPrintItem[],
  dpi: number = DEFAULT_LABEL_DPI
): Blob {
  const doc = new jsPDF({
    unit: 'pt',
    format: [PAGE_W_PT, PAGE_H_PT],
    orientation: 'landscape',
    compress: true,
  })
  let pageIndex = 0
  for (const item of items) {
    const dataUrl = renderGradeResellCanvas(item.product, dpi).toDataURL('image/png')
    for (let i = 0; i < clampCopies(item.copies); i += 1) {
      if (pageIndex > 0) doc.addPage([PAGE_W_PT, PAGE_H_PT], 'landscape')
      doc.addImage(dataUrl, 'PNG', 0, 0, PAGE_W_PT, PAGE_H_PT)
      pageIndex += 1
    }
  }
  return doc.output('blob')
}

export function buildGradeResellPdfBlob(
  product: GradeResellLabelProduct,
  copies = 1,
  dpi: number = DEFAULT_LABEL_DPI
): Blob {
  return buildGradeResellBatchPdfBlob([{ product, copies }], dpi)
}

export function suggestedGradeResellPdfFilename(product: GradeResellLabelProduct): string {
  const safe = (product.upc || 'label').replace(/[^A-Z0-9_-]+/gi, '')
  return `grade-resell-${safe}.pdf`
}

export const GRADE_RESELL_BATCH_PDF_FILENAME = 'grade-resell-batch.pdf'

// --- Saved station settings ------------------------------------------------
// Own keys, so this page never changes Label Station's settings. Printer and dpi
// start from Label Station's saved choice the first time.

const GR_PRINTER_NAME_KEY = 'grade_resell_printer_name'
const GR_PRINTER_DPI_KEY = 'grade_resell_printer_dpi'
const GR_PRINT_MODE_KEY = 'grade_resell_print_mode'

function readKey(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeKey(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    // Private mode or blocked storage: the choice just isn't remembered.
  }
}

export function getGradeResellPrinter(): string {
  return (readKey(GR_PRINTER_NAME_KEY) ?? readKey(PRINTER_NAME_KEY) ?? '').trim()
}

export function saveGradeResellPrinter(name: string): void {
  writeKey(GR_PRINTER_NAME_KEY, name.trim())
}

export function getGradeResellDpi(): LabelDpi {
  return normalizeDpi(Number(readKey(GR_PRINTER_DPI_KEY) ?? readKey(PRINTER_DPI_KEY)))
}

export function saveGradeResellDpi(dpi: number): void {
  writeKey(GR_PRINTER_DPI_KEY, String(normalizeDpi(dpi)))
}

export function getGradeResellPrintMode(): LabelPrintMode {
  const stored = readKey(GR_PRINT_MODE_KEY) || ''
  return (LABEL_PRINT_MODES as readonly string[]).includes(stored)
    ? (stored as LabelPrintMode)
    : DEFAULT_LABEL_PRINT_MODE
}

export function saveGradeResellPrintMode(mode: LabelPrintMode): void {
  writeKey(GR_PRINT_MODE_KEY, mode)
}

// --- Scan matching -----------------------------------------------------------

export type GradeResellScanStatus = 'awaiting' | 'looking_up' | 'not_found' | 'no_label' | 'ready'

/** True when the scan is this product's UPC, allowing for dropped leading zeros. */
export function scanMatchesGradeResellProduct(
  scanInput: string,
  product: GradeResellLabelProduct
): boolean {
  const scan = scanInput.trim()
  const upc = (product.upc || '').trim()
  if (!scan || !upc) return false
  if (scan === upc) return true
  if (!/^\d+$/.test(scan) || !/^\d+$/.test(upc)) return false
  return scan.replace(/^0+/, '') === upc.replace(/^0+/, '')
}

export function computeGradeResellScanStatus(
  scanInput: string,
  product: GradeResellLabelProduct | null,
  notFound: boolean,
  isLookingUp: boolean
): GradeResellScanStatus {
  const scan = scanInput.trim()
  if (!scan) return 'awaiting'
  if (isLookingUp) return 'looking_up'
  if (notFound) return 'not_found'
  if (!product || !scanMatchesGradeResellProduct(scan, product)) return 'no_label'
  return 'ready'
}

export const GRADE_RESELL_STATUS_LABELS: Record<GradeResellScanStatus, string> = {
  awaiting: 'Awaiting scan',
  looking_up: 'Looking up…',
  not_found: 'Not in catalog',
  no_label: 'No label yet',
  ready: 'Ready to print',
}
