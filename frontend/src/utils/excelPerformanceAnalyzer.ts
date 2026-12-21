/**
 * Excel Performance Analyzer: reads an .xlsx/.xlsm package in the browser and
 * reports what tends to make Excel slow to open, scroll, or recalculate.
 * Worksheets are streamed in chunks so very large tabs never have to fit in
 * one string.
 */
import {
  MasterSheetTrimmerError,
  decodeXml,
  entryMap,
  parseSheets,
  parseWorksheetRels,
  readCentralDirectory,
  resolveZipPath,
  sheetRelsPath,
  sourceFromBlob,
  xmlAttr,
  type ByteSource,
  type MasterSheetTabState,
  type ZipEntry,
} from './masterSheetTrimmer'

export class ExcelAnalyzerError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ExcelAnalyzerError'
  }
}

export type FindingSeverity = 'high' | 'medium' | 'low' | 'info'

export type AnalyzerFinding = {
  id: string
  severity: FindingSeverity
  title: string
  detail: string
  fix: string
  where: string[]
}

export type SheetStats = {
  index: number
  name: string
  state: MasterSheetTabState
  isChart: boolean
  /** Unpacked size of the worksheet XML. */
  xmlBytes: number
  zipBytes: number
  dimension: string | null
  rows: number
  /** Last row or column that has any cell or row record, including formatting-only ones. */
  lastRow: number
  lastCol: number
  /** Last row or column that holds a value or formula. */
  lastDataRow: number
  lastDataCol: number
  cells: number
  valueCells: number
  blankCells: number
  formulaCells: number
  volatileFormulas: number
  volatileByName: Record<string, number>
  largeRangeFormulas: number
  heavyLookupFormulas: number
  externalFormulas: number
  refErrorFormulas: number
  arrayFormulas: number
  longFormulas: number
  errorCells: number
  cfBlocks: number
  cfRules: number
  cfCells: number
  cfVolatileRules: number
  validations: number
  validationCells: number
  mergedCells: number
  hyperlinks: number
  tables: number
  examples: {
    volatile: string[]
    heavyLookup: string[]
    external: string[]
    refError: string[]
  }
  readMs: number
}

export type PackagePart = {
  path: string
  label: string
  bytes: number
  zipBytes: number
}

export type AnalyzerTotals = {
  cells: number
  blankCells: number
  formulas: number
  volatile: number
  volatileByName: Record<string, number>
  largeRange: number
  heavyLookups: number
  external: number
  refErrors: number
  arrays: number
  longFormulas: number
  errorCells: number
  cfRules: number
  cfBlocks: number
  validations: number
  merged: number
  hyperlinks: number
}

export type WorkbookAnalysis = {
  fileName: string
  fileSize: number
  macroEnabled: boolean
  unpackedBytes: number
  sheets: SheetStats[]
  calc: { mode: 'automatic' | 'manual' | 'automatic except tables'; fullCalcOnLoad: boolean; iterate: boolean }
  names: { total: number; broken: number; external: number; volatile: number; hidden: number }
  externalLinks: string[]
  styles: {
    cellFormats: number
    cellStyles: number
    customCellStyles: number
    fonts: number
    fills: number
    conditionalFormats: number
    numberFormats: number
  }
  sharedStrings: { count: number; unique: number; bytes: number }
  objects: {
    anchors: number
    pictures: number
    charts: number
    legacyShapes: number
    comments: number
    threadedComments: number
    activeX: number
    formControls: number
    slicers: number
  }
  media: { count: number; bytes: number; largest: PackagePart | null }
  pivots: { caches: number; tables: number; recordBytes: number; refreshOnLoad: number }
  connections: { total: number; refreshOnLoad: number; powerQuery: number; dataModelBytes: number }
  vbaBytes: number
  largestParts: PackagePart[]
  totals: AnalyzerTotals
  findings: AnalyzerFinding[]
  passed: string[]
  analyzeMs: number
}

export type AnalyzerProgress = {
  label: string
  fraction: number
}

type AnalyzeOptions = {
  onProgress?: (progress: AnalyzerProgress) => void
  signal?: AbortSignal
}

const MAX_ROWS = 1_048_576
const MAX_COLS = 16_384
/** A single range reference at or above this many cells counts as a large range. */
const LARGE_RANGE_CELLS = 100_000
const LONG_FORMULA_CHARS = 1_000
const EXAMPLE_LIMIT = 3
const WHERE_LIMIT = 12

const SEVERITY_ORDER: Record<FindingSeverity, number> = { high: 0, medium: 1, low: 2, info: 3 }

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function abortError(): DOMException {
  return new DOMException('The analysis was stopped.', 'AbortError')
}

function fmt(value: number): string {
  return Math.round(value).toLocaleString('en-US')
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${fmt(count)} ${count === 1 ? one : many}`
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${bytes} B`
}

export function columnName(col: number): string {
  let name = ''
  let n = col
  while (n > 0) {
    const rem = (n - 1) % 26
    name = String.fromCharCode(65 + rem) + name
    n = Math.floor((n - 1) / 26)
  }
  return name
}

export function cellName(col: number, row: number): string {
  return `${columnName(Math.max(1, col))}${Math.max(1, row)}`
}

function columnNumber(letters: string): number {
  let col = 0
  for (let i = 0; i < letters.length; i += 1) {
    const code = letters.charCodeAt(i)
    if (code >= 65 && code <= 90) col = col * 26 + code - 64
    else if (code >= 97 && code <= 122) col = col * 26 + code - 96
  }
  return col
}

/** "AB12" → [28, 12]. Missing parts come back as 0 ("C" → [3, 0], "7" → [0, 7]). */
function parseCellRef(ref: string): [number, number] {
  let col = 0
  let i = 0
  for (; i < ref.length; i += 1) {
    const code = ref.charCodeAt(i)
    if (code === 36) continue
    if (code >= 65 && code <= 90) col = col * 26 + code - 64
    else if (code >= 97 && code <= 122) col = col * 26 + code - 96
    else break
  }
  const row = Number(ref.slice(i).replace(/\$/g, ''))
  return [col, Number.isFinite(row) ? row : 0]
}

/** Number of cells covered by an sqref such as "A1:B10 D:D 4:4". */
function sqrefArea(sqref: string): number {
  let total = 0
  for (const token of sqref.trim().split(/\s+/)) {
    if (!token) continue
    const [first, second = first] = token.split(':')
    const [c1, r1] = parseCellRef(first)
    const [c2, r2] = parseCellRef(second)
    const cols = c1 && c2 ? Math.abs(c2 - c1) + 1 : MAX_COLS
    const rows = r1 && r2 ? Math.abs(r2 - r1) + 1 : MAX_ROWS
    total += cols * rows
  }
  return total
}

const attrPatterns = new Map<string, RegExp>()

/** Raw (undecoded) attribute value; fast path for the hot worksheet loop. */
function attr(attrs: string, name: string): string | null {
  let pattern = attrPatterns.get(name)
  if (!pattern) {
    pattern = new RegExp(`(?:^|\\s)${name}="([^"]*)"`)
    attrPatterns.set(name, pattern)
  }
  const match = pattern.exec(attrs)
  return match ? match[1] : null
}

function pushExample(list: string[], value: string) {
  if (list.length < EXAMPLE_LIMIT) list.push(value)
}

function addCount(target: Record<string, number>, key: string, amount = 1) {
  target[key] = (target[key] || 0) + amount
}

// ---------------------------------------------------------------------------
// Formula inspection
// ---------------------------------------------------------------------------

type FormulaFlags = {
  volatile: string[]
  largeRange: boolean
  lookup: boolean
  external: boolean
  refError: boolean
}

const VOLATILE_RE =
  /(?:^|[^A-Za-z0-9_.])(?:_xlfn\.)?(NOW|TODAY|RAND|RANDBETWEEN|RANDARRAY|OFFSET|INDIRECT|CELL|INFO)\s*\(/gi
const LOOKUP_RE =
  /(?:^|[^A-Za-z0-9_.])(?:_xlfn\.)?(?:_xlws\.)?(?:VLOOKUP|HLOOKUP|XLOOKUP|LOOKUP|MATCH|XMATCH|SUMIFS?|COUNTIFS?|AVERAGEIFS?|MAXIFS|MINIFS|SUMPRODUCT|FILTER|UNIQUE|SORT|SORTBY)\s*\(/i
const WHOLE_COLUMN_RE = /(?:^|[^A-Za-z0-9_.$\]])\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}(?![A-Za-z0-9_(!.[])/
const WHOLE_ROW_RE = /(?:^|[^A-Za-z0-9_.$\]:])\$?\d{1,7}:\$?\d{1,7}(?![A-Za-z0-9_(!.:[])/
const AREA_RE = /\$?([A-Za-z]{1,3})\$?(\d{1,7}):\$?([A-Za-z]{1,3})\$?(\d{1,7})/g
const EXTERNAL_RE = /\[\d+\][^!\[\](),]*!/
const STRING_LITERAL_RE = /"(?:[^"]|"")*"/g

function analyzeFormula(raw: string): FormulaFlags {
  let text = raw.includes('&') ? decodeXml(raw) : raw
  if (text.includes('"')) text = text.replace(STRING_LITERAL_RE, '""')
  const volatile: string[] = []
  for (const match of text.matchAll(VOLATILE_RE)) volatile.push(match[1].toUpperCase())
  let largeRange = false
  if (text.includes(':')) {
    largeRange = WHOLE_COLUMN_RE.test(text) || WHOLE_ROW_RE.test(text)
    if (!largeRange) {
      for (const match of text.matchAll(AREA_RE)) {
        const rows = Math.abs(Number(match[4]) - Number(match[2])) + 1
        const cols = Math.abs(columnNumber(match[3]) - columnNumber(match[1])) + 1
        if (rows * cols >= LARGE_RANGE_CELLS) {
          largeRange = true
          break
        }
      }
    }
  }
  return {
    volatile,
    largeRange,
    lookup: LOOKUP_RE.test(text),
    external: text.includes('[') && EXTERNAL_RE.test(text),
    refError: text.includes('#REF!'),
  }
}

// ---------------------------------------------------------------------------
// Streaming XML
// ---------------------------------------------------------------------------

type TagHandler = {
  /** When true, text between tags is passed to text(). */
  capturing: boolean
  /** When true, the rest of the part is skipped. */
  stop?: boolean
  text(value: string): void
  tag(name: string, attrs: string, closing: boolean, selfClosing: boolean): void
}

const TAG_RE = /<(\/?)(?:[A-Za-z_][\w.-]*:)?([A-Za-z_][\w.-]*)([^>]*)>/g

/** `region` must end right before a '<' (or at the end of the part) so no tag or text run is cut. */
function scanRegion(region: string, handler: TagHandler) {
  TAG_RE.lastIndex = 0
  let last = 0
  let match: RegExpExecArray | null
  while ((match = TAG_RE.exec(region)) !== null) {
    if (handler.capturing && match.index > last) handler.text(region.slice(last, match.index))
    const rawAttrs = match[3]
    const selfClosing = rawAttrs.endsWith('/')
    handler.tag(match[2], selfClosing ? rawAttrs.slice(0, -1) : rawAttrs, match[1] === '/', selfClosing)
    last = TAG_RE.lastIndex
    if (handler.stop) return
  }
  if (handler.capturing && last < region.length) handler.text(region.slice(last))
}

async function openEntry(source: ByteSource, entry: ZipEntry): Promise<ReadableStream<Uint8Array>> {
  const header = await source.read(entry.localOffset, entry.localOffset + 30)
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength)
  if (header.length < 30 || view.getUint32(0, true) !== 0x04034b50) {
    throw new ExcelAnalyzerError(`Could not read “${entry.name}” inside the workbook.`)
  }
  if ((entry.flags & 0x1) !== 0) {
    throw new ExcelAnalyzerError('This workbook is encrypted. Save a copy without a password and try again.')
  }
  const start = entry.localOffset + 30 + view.getUint16(26, true) + view.getUint16(28, true)
  const raw = source.slice(start, start + entry.compSize).stream() as ReadableStream<Uint8Array>
  if (entry.method === 0) return raw
  if (entry.method === 8) {
    return raw.pipeThrough(
      new DecompressionStream('deflate-raw') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>,
    )
  }
  throw new ExcelAnalyzerError(`“${entry.name}” uses a compression method this tool cannot read.`)
}

class ProgressMeter {
  private done = 0
  private lastEmit = 0
  private label = ''

  constructor(
    private readonly total: number,
    private readonly emit?: (progress: AnalyzerProgress) => void,
  ) {}

  step(label: string) {
    this.label = label
    this.flush(true)
  }

  add(bytes: number) {
    this.done += bytes
    this.flush(false)
  }

  private flush(force: boolean) {
    if (!this.emit) return
    const now = performance.now()
    if (!force && now - this.lastEmit < 120) return
    this.lastEmit = now
    this.emit({ label: this.label, fraction: this.total > 0 ? Math.min(1, this.done / this.total) : 0 })
  }
}

async function streamXml(
  source: ByteSource,
  entry: ZipEntry,
  handler: TagHandler,
  meter: ProgressMeter,
  signal?: AbortSignal,
): Promise<void> {
  const reader = (await openEntry(source, entry)).getReader()
  const decoder = new TextDecoder('utf-8')
  let carry = ''
  let counted = 0
  try {
    for (;;) {
      if (signal?.aborted) throw abortError()
      const { done, value } = await reader.read()
      if (done) {
        scanRegion(carry + decoder.decode(), handler)
        break
      }
      counted += value.length
      meter.add(value.length)
      const text = carry + decoder.decode(value, { stream: true })
      const cut = text.lastIndexOf('<')
      if (cut <= 0) {
        carry = text
        continue
      }
      scanRegion(text.slice(0, cut), handler)
      carry = text.slice(cut)
      if (handler.stop) break
    }
  } catch (err: unknown) {
    await reader.cancel().catch(() => undefined)
    if (err instanceof ExcelAnalyzerError || (err as { name?: string })?.name === 'AbortError') throw err
    throw new ExcelAnalyzerError(`Could not read “${entry.name}” inside the workbook. The file may be damaged.`)
  }
  if (handler.stop) await reader.cancel().catch(() => undefined)
  meter.add(Math.max(0, entry.uncompSize - counted))
}

async function readText(source: ByteSource, entry: ZipEntry): Promise<string> {
  try {
    return await new Response(await openEntry(source, entry)).text()
  } catch (err: unknown) {
    if (err instanceof ExcelAnalyzerError) throw err
    throw new ExcelAnalyzerError(`Could not read “${entry.name}” inside the workbook. The file may be damaged.`)
  }
}

/** Counts tags by local name in one part. */
function tagCounter(names: readonly string[]): TagHandler & { counts: Record<string, number> } {
  const wanted = new Set(names)
  const counts: Record<string, number> = {}
  return {
    capturing: false,
    counts,
    text() {},
    tag(name, _attrs, closing) {
      if (!closing && wanted.has(name)) addCount(counts, name)
    },
  }
}

// ---------------------------------------------------------------------------
// Worksheet scan
// ---------------------------------------------------------------------------

function emptySheet(index: number, name: string, state: MasterSheetTabState, isChart: boolean): SheetStats {
  return {
    index,
    name,
    state,
    isChart,
    xmlBytes: 0,
    zipBytes: 0,
    dimension: null,
    rows: 0,
    lastRow: 0,
    lastCol: 0,
    lastDataRow: 0,
    lastDataCol: 0,
    cells: 0,
    valueCells: 0,
    blankCells: 0,
    formulaCells: 0,
    volatileFormulas: 0,
    volatileByName: {},
    largeRangeFormulas: 0,
    heavyLookupFormulas: 0,
    externalFormulas: 0,
    refErrorFormulas: 0,
    arrayFormulas: 0,
    longFormulas: 0,
    errorCells: 0,
    cfBlocks: 0,
    cfRules: 0,
    cfCells: 0,
    cfVolatileRules: 0,
    validations: 0,
    validationCells: 0,
    mergedCells: 0,
    hyperlinks: 0,
    tables: 0,
    examples: { volatile: [], heavyLookup: [], external: [], refError: [] },
    readMs: 0,
  }
}

class SheetScanner implements TagHandler {
  capturing = false
  private buffer = ''
  private target: 'formula' | 'cf' | 'sqref' | null = null
  private row = 0
  private col = 0
  private inCell = false
  private cellRef = ''
  private cellRow = 0
  private cellCol = 0
  private cellType = ''
  private cellDynamic = false
  private cellHasValue = false
  private cellHasFormula = false
  private formulaAttrs = ''
  private inCfRule = false
  private context: 'cf' | 'dv' | null = null
  private readonly shared = new Map<string, FormulaFlags>()

  constructor(private readonly stats: SheetStats) {}

  text(value: string) {
    this.buffer += value
  }

  private startCapture(target: 'formula' | 'cf' | 'sqref') {
    this.capturing = true
    this.target = target
    this.buffer = ''
  }

  private endCapture(): string {
    const value = this.buffer
    this.capturing = false
    this.target = null
    this.buffer = ''
    return value
  }

  private applyFlags(flags: FormulaFlags | undefined) {
    if (!flags) return
    const s = this.stats
    if (flags.volatile.length > 0) {
      s.volatileFormulas += 1
      for (const name of new Set(flags.volatile)) addCount(s.volatileByName, name)
      pushExample(s.examples.volatile, this.cellRef)
    }
    if (flags.largeRange) {
      s.largeRangeFormulas += 1
      if (flags.lookup) {
        s.heavyLookupFormulas += 1
        pushExample(s.examples.heavyLookup, this.cellRef)
      }
    }
    if (flags.external) {
      s.externalFormulas += 1
      pushExample(s.examples.external, this.cellRef)
    }
    if (flags.refError) {
      s.refErrorFormulas += 1
      pushExample(s.examples.refError, this.cellRef)
    }
  }

  private finishFormula(text: string) {
    const type = attr(this.formulaAttrs, 't')
    const si = attr(this.formulaAttrs, 'si')
    if (!text.trim()) {
      if (type === 'shared' && si) this.applyFlags(this.shared.get(si))
      return
    }
    const flags = analyzeFormula(text)
    if (type === 'shared' && si) this.shared.set(si, flags)
    if (type === 'array' && !this.cellDynamic) this.stats.arrayFormulas += 1
    if (text.length >= LONG_FORMULA_CHARS) this.stats.longFormulas += 1
    this.applyFlags(flags)
  }

  private finishCell() {
    const s = this.stats
    s.cells += 1
    if (this.cellHasFormula) s.formulaCells += 1
    if (this.cellHasValue || this.cellHasFormula) {
      s.valueCells += 1
      if (this.cellRow > s.lastDataRow) s.lastDataRow = this.cellRow
      if (this.cellCol > s.lastDataCol) s.lastDataCol = this.cellCol
    } else {
      s.blankCells += 1
    }
    if (this.cellType === 'e') s.errorCells += 1
    this.inCell = false
  }

  tag(name: string, attrs: string, closing: boolean, selfClosing: boolean) {
    const s = this.stats
    if (closing) {
      switch (name) {
        case 'f':
          if (this.target === 'formula') this.finishFormula(this.endCapture())
          else if (this.target === 'cf') this.finishCfFormula(this.endCapture())
          return
        case 'formula':
          if (this.target === 'cf') this.finishCfFormula(this.endCapture())
          return
        case 'sqref':
          if (this.target === 'sqref') {
            const area = sqrefArea(this.endCapture())
            if (this.context === 'cf') s.cfCells += area
            else if (this.context === 'dv') s.validationCells += area
          }
          return
        case 'c':
          if (this.inCell) this.finishCell()
          return
        case 'cfRule':
          this.inCfRule = false
          return
        case 'conditionalFormatting':
        case 'dataValidation':
          this.context = null
          return
        default:
          return
      }
    }

    switch (name) {
      case 'row': {
        const r = attr(attrs, 'r')
        const next = r ? Number(r) : Number.NaN
        this.row = Number.isFinite(next) && next > 0 ? next : this.row + 1
        this.col = 0
        s.rows += 1
        if (this.row > s.lastRow) s.lastRow = this.row
        return
      }
      case 'c': {
        const ref = attr(attrs, 'r')
        let col = this.col + 1
        let row = this.row
        if (ref) {
          const [c, r] = parseCellRef(ref)
          if (c > 0) col = c
          if (r > 0) row = r
        }
        this.col = col
        if (row > s.lastRow) s.lastRow = row
        if (col > s.lastCol) s.lastCol = col
        this.cellRow = row
        this.cellCol = col
        this.cellRef = ref || cellName(col, row)
        if (selfClosing) {
          s.cells += 1
          s.blankCells += 1
          return
        }
        this.inCell = true
        this.cellType = attr(attrs, 't') || ''
        this.cellDynamic = attr(attrs, 'cm') != null
        this.cellHasValue = false
        this.cellHasFormula = false
        return
      }
      case 'v':
      case 'is':
        if (this.inCell) this.cellHasValue = true
        return
      case 'f':
        if (this.inCell) {
          this.cellHasFormula = true
          this.formulaAttrs = attrs
          if (selfClosing) this.finishFormula('')
          else this.startCapture('formula')
        } else if (this.inCfRule && !selfClosing) {
          this.startCapture('cf')
        }
        return
      case 'formula':
        if (this.inCfRule && !selfClosing) this.startCapture('cf')
        return
      case 'conditionalFormatting': {
        s.cfBlocks += 1
        const sqref = attr(attrs, 'sqref')
        if (sqref) s.cfCells += sqrefArea(sqref)
        this.context = selfClosing ? null : 'cf'
        return
      }
      case 'cfRule':
        s.cfRules += 1
        this.inCfRule = !selfClosing
        return
      case 'dataValidation': {
        s.validations += 1
        const sqref = attr(attrs, 'sqref')
        if (sqref) s.validationCells += sqrefArea(sqref)
        this.context = selfClosing ? null : 'dv'
        return
      }
      case 'sqref':
        if (this.context && !selfClosing) this.startCapture('sqref')
        return
      case 'mergeCell':
        s.mergedCells += 1
        return
      case 'hyperlink':
        s.hyperlinks += 1
        return
      case 'tablePart':
        s.tables += 1
        return
      case 'dimension':
        s.dimension = attr(attrs, 'ref')
        return
      case 'col': {
        // A column style or width applied across many columns extends the area Excel treats as used.
        const style = attr(attrs, 'style')
        const max = Number(attr(attrs, 'max'))
        if (style && style !== '0' && Number.isFinite(max) && max > s.lastCol) {
          s.lastCol = Math.min(max, MAX_COLS)
        }
        return
      }
      default:
        return
    }
  }

  private finishCfFormula(text: string) {
    if (!text.trim()) return
    if (analyzeFormula(text).volatile.length > 0) this.stats.cfVolatileRules += 1
  }
}

// ---------------------------------------------------------------------------
// Workbook-level parts
// ---------------------------------------------------------------------------

function parseCalc(workbookXml: string): WorkbookAnalysis['calc'] {
  const tag = workbookXml.match(/<(?:[\w.-]+:)?calcPr\b[^>]*>/)?.[0] || ''
  const mode = xmlAttr(tag, 'calcMode')
  const on = (name: string) => {
    const value = xmlAttr(tag, name)
    return value === '1' || value === 'true'
  }
  return {
    mode: mode === 'manual' ? 'manual' : mode === 'autoNoTable' ? 'automatic except tables' : 'automatic',
    fullCalcOnLoad: on('fullCalcOnLoad') || on('forceFullCalc'),
    iterate: on('iterate'),
  }
}

function parseNames(workbookXml: string): WorkbookAnalysis['names'] {
  const result = { total: 0, broken: 0, external: 0, volatile: 0, hidden: 0 }
  const re = /<(?:[\w.-]+:)?definedName\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[\w.-]+:)?definedName>)/g
  for (const match of workbookXml.matchAll(re)) {
    const attrs = match[1]
    const name = xmlAttr(attrs, 'name') || ''
    if (name.startsWith('_xlnm.')) continue
    result.total += 1
    const hidden = xmlAttr(attrs, 'hidden')
    if (hidden === '1' || hidden === 'true') result.hidden += 1
    const body = match[2] || ''
    if (!body) continue
    const flags = analyzeFormula(body)
    if (flags.refError) result.broken += 1
    if (flags.external || /^\s*\[\d+\]/.test(decodeXml(body))) result.external += 1
    if (flags.volatile.length > 0) result.volatile += 1
  }
  return result
}

const EXTERNAL_LINK_TYPE_SUFFIX = '/externalLink'

async function readExternalLinks(
  source: ByteSource,
  byName: Map<string, ZipEntry>,
  relsXml: string,
): Promise<string[]> {
  const targets: string[] = []
  const elements = relsXml.match(/<Relationship\b[^>]*\/>|<Relationship\b[^>]*>[\s\S]*?<\/Relationship>/g) || []
  for (const element of elements) {
    const type = xmlAttr(element, 'Type') || ''
    if (!type.endsWith(EXTERNAL_LINK_TYPE_SUFFIX)) continue
    const target = xmlAttr(element, 'Target')
    if (!target) continue
    const partPath = resolveZipPath('xl', target)
    const linkRels = byName.get(sheetRelsPath(partPath))
    let label = partPath.split('/').pop() || partPath
    if (linkRels) {
      const linkXml = await readText(source, linkRels)
      const external = (linkXml.match(/<Relationship\b[^>]*>/g) || []).find(
        (rel) => (xmlAttr(rel, 'TargetMode') || '') === 'External',
      )
      const path = external ? xmlAttr(external, 'Target') : null
      if (path) label = safeDecodeUri(path)
    }
    targets.push(label)
  }
  return targets
}

function safeDecodeUri(value: string): string {
  try {
    return decodeURI(value).replace(/^file:\/\/\/?/i, '')
  } catch {
    return value
  }
}

function stylesCounter(): TagHandler & { result: WorkbookAnalysis['styles'] } {
  const result = {
    cellFormats: 0,
    cellStyles: 0,
    customCellStyles: 0,
    fonts: 0,
    fills: 0,
    conditionalFormats: 0,
    numberFormats: 0,
  }
  const containers = new Set(['cellXfs', 'cellStyles', 'fonts', 'fills', 'dxfs', 'numFmts'])
  let container: string | null = null
  return {
    capturing: false,
    result,
    text() {},
    tag(name, attrs, closing, selfClosing) {
      if (containers.has(name)) {
        container = closing || selfClosing ? null : name
        return
      }
      if (closing || !container) return
      if (container === 'cellXfs' && name === 'xf') result.cellFormats += 1
      else if (container === 'cellStyles' && name === 'cellStyle') {
        result.cellStyles += 1
        if (attr(attrs, 'builtinId') == null) result.customCellStyles += 1
      } else if (container === 'fonts' && name === 'font') result.fonts += 1
      else if (container === 'fills' && name === 'fill') result.fills += 1
      else if (container === 'dxfs' && name === 'dxf') result.conditionalFormats += 1
      else if (container === 'numFmts' && name === 'numFmt') result.numberFormats += 1
    },
  }
}

function partLabel(path: string, sheetByPath: Map<string, string>): string {
  const sheet = sheetByPath.get(path)
  if (sheet) return `Tab “${sheet}”`
  if (path === 'xl/sharedStrings.xml') return 'Shared text (every unique text value)'
  if (path === 'xl/styles.xml') return 'Cell formats and styles'
  if (path === 'xl/calcChain.xml') return 'Calculation order'
  if (path === 'xl/vbaProject.bin') return 'Macros (VBA)'
  if (path === 'xl/model/item.data') return 'Data Model (Power Pivot)'
  if (path.startsWith('xl/media/')) return `Image ${path.slice('xl/media/'.length)}`
  if (path.startsWith('xl/pivotCache/pivotCacheRecords')) return 'Pivot cache data'
  if (path.startsWith('xl/pivotCache/')) return 'Pivot cache definition'
  if (path.startsWith('xl/externalLinks/')) return 'Link to another workbook'
  if (path.startsWith('xl/drawings/vmlDrawing')) return 'Comments and legacy controls'
  if (path.startsWith('xl/drawings/')) return 'Shapes, pictures, and charts'
  if (path.startsWith('xl/charts/')) return 'Chart'
  if (path.startsWith('xl/comments')) return 'Comments'
  if (path.startsWith('xl/printerSettings/')) return 'Printer settings'
  if (path.startsWith('customXml/')) return 'Custom XML (often Power Query)'
  return path
}

// ---------------------------------------------------------------------------
// Findings
// ---------------------------------------------------------------------------

function topVolatile(byName: Record<string, number>): string {
  return Object.entries(byName)
    .sort((a, b) => b[1] - a[1])
    .map(([name, count]) => `${name} ${fmt(count)}`)
    .join(' · ')
}

function examplesText(list: string[]): string {
  return list.length > 0 ? ` (e.g. ${list.join(', ')})` : ''
}

function limitWhere(lines: string[]): string[] {
  if (lines.length <= WHERE_LIMIT) return lines
  return [...lines.slice(0, WHERE_LIMIT), `…and ${fmt(lines.length - WHERE_LIMIT)} more tabs`]
}

function buildFindings(a: Omit<WorkbookAnalysis, 'findings' | 'passed' | 'analyzeMs'>): {
  findings: AnalyzerFinding[]
  passed: string[]
} {
  const findings: AnalyzerFinding[] = []
  const passed: string[] = []
  const t = a.totals
  const worksheets = a.sheets.filter((sheet) => !sheet.isChart)
  const add = (finding: AnalyzerFinding) => findings.push({ ...finding, where: limitWhere(finding.where) })

  // Formatting that runs far past the data (the classic "used range" bloat).
  const bloated: { sheet: SheetStats; severe: boolean }[] = []
  for (const sheet of worksheets) {
    const tailRows = sheet.lastRow - sheet.lastDataRow
    const tailCols = sheet.lastCol - sheet.lastDataCol
    const rowBloat = tailRows >= 5_000 && sheet.lastRow >= 2 * Math.max(sheet.lastDataRow, 1)
    const colBloat = tailCols >= 100 && sheet.lastCol >= 2 * Math.max(sheet.lastDataCol, 1)
    if (!rowBloat && !colBloat) continue
    const severe = tailRows >= 100_000 || tailCols >= 1_000 || sheet.blankCells >= 200_000
    bloated.push({ sheet, severe })
  }
  if (bloated.length > 0) {
    add({
      id: 'used-range',
      severity: bloated.some((item) => item.severe) ? 'high' : 'medium',
      title: 'Formatting runs far past the real data',
      detail:
        `${plural(bloated.length, 'tab')} ${bloated.length === 1 ? 'stores' : 'store'} empty rows or columns that still carry formatting. ` +
        'Excel loads, saves, and scrolls through all of them, and Ctrl+End jumps far past the last real cell.',
      fix:
        'On each tab below, click the first empty row under the data, press Ctrl+Shift+Down, then right-click › Delete ' +
        '(Delete, not Clear Contents). Do the same for empty columns to the right with Ctrl+Shift+Right. ' +
        'Save, close, and reopen. Ctrl+End should then stop at the last real cell.',
      where: bloated.map(({ sheet }) => {
        const dataEnd = sheet.lastDataRow > 0 ? cellName(sheet.lastDataCol, sheet.lastDataRow) : 'nothing (no data)'
        return `“${sheet.name}”: data ends at ${dataEnd}, but formatted cells reach ${cellName(sheet.lastCol, sheet.lastRow)}`
      }),
    })
  } else {
    passed.push('No tab has formatting running far past its data.')
  }

  const blankHeavy = worksheets.filter(
    (sheet) => sheet.blankCells >= 100_000 && !bloated.some((item) => item.sheet === sheet),
  )
  if (blankHeavy.length > 0) {
    add({
      id: 'blank-formatted-cells',
      severity: 'medium',
      title: 'Many blank cells carry formatting',
      detail:
        'These tabs store a large number of empty cells that only hold a color, border, or number format. ' +
        'Each one is saved and loaded like a real cell.',
      fix:
        'Select the empty area, then Home › Clear › Clear Formats. Format whole columns once instead of cell by cell.',
      where: blankHeavy.map((sheet) => `“${sheet.name}”: ${fmt(sheet.blankCells)} blank formatted cells`),
    })
  }

  // Volatile functions.
  if (t.volatile > 0) {
    const sheets = worksheets.filter((sheet) => sheet.volatileFormulas > 0)
    add({
      id: 'volatile',
      severity: t.volatile >= 1_000 ? 'high' : t.volatile >= 100 ? 'medium' : 'low',
      title: 'Volatile functions recalculate on every change',
      detail:
        `${plural(t.volatile, 'formula')} use functions Excel recalculates after every edit, ` +
        `along with everything that depends on them: ${topVolatile(t.volatileByName)}.`,
      fix:
        'Put TODAY() or NOW() in one cell and point other formulas at that cell. Replace OFFSET with INDEX ' +
        '(for example INDEX(A:A, n)). Replace INDIRECT with direct references, CHOOSE, or XLOOKUP. ' +
        'Where results no longer change, copy and Paste Special › Values.',
      where: sheets
        .sort((x, y) => y.volatileFormulas - x.volatileFormulas)
        .map((sheet) => `“${sheet.name}”: ${fmt(sheet.volatileFormulas)}${examplesText(sheet.examples.volatile)}`),
    })
  } else {
    passed.push('No volatile functions (TODAY, NOW, OFFSET, INDIRECT, RAND).')
  }

  // Lookups over whole columns or huge ranges.
  if (t.heavyLookups > 0) {
    const sheets = worksheets.filter((sheet) => sheet.heavyLookupFormulas > 0)
    add({
      id: 'heavy-lookups',
      severity: t.heavyLookups >= 5_000 ? 'high' : t.heavyLookups >= 500 ? 'medium' : 'low',
      title: 'Lookups search whole columns or very large ranges',
      detail:
        `${plural(t.heavyLookups, 'formula')} use VLOOKUP, XLOOKUP, MATCH, SUMIFS, COUNTIFS, SUMPRODUCT, or similar over ` +
        `whole columns (like A:A) or ranges of ${fmt(LARGE_RANGE_CELLS)}+ cells. Each one rescans that range when it recalculates.`,
      fix:
        'Limit ranges to the data (for example $A$2:$A$5000), or turn the source into a Table (Ctrl+T) and use ' +
        'its column names. If many rows look up the same key, do the MATCH once in a helper column and reuse it with INDEX.',
      where: sheets
        .sort((x, y) => y.heavyLookupFormulas - x.heavyLookupFormulas)
        .map((sheet) => `“${sheet.name}”: ${fmt(sheet.heavyLookupFormulas)}${examplesText(sheet.examples.heavyLookup)}`),
    })
  } else {
    passed.push('No lookups over whole columns or very large ranges.')
  }

  const otherLarge = t.largeRange - t.heavyLookups
  if (otherLarge >= 20_000) {
    add({
      id: 'large-range-formulas',
      severity: 'medium',
      title: 'Many formulas reference whole columns',
      detail: `${plural(otherLarge, 'other formula')} reference whole columns, whole rows, or ${fmt(LARGE_RANGE_CELLS)}+ cell ranges.`,
      fix: 'Point these formulas at the rows that actually hold data, or use Table references that grow with the data.',
      where: worksheets
        .filter((sheet) => sheet.largeRangeFormulas - sheet.heavyLookupFormulas > 0)
        .sort((x, y) => y.largeRangeFormulas - x.largeRangeFormulas)
        .map((sheet) => `“${sheet.name}”: ${fmt(sheet.largeRangeFormulas - sheet.heavyLookupFormulas)}`),
    })
  }

  // Sheer formula volume.
  if (t.formulas >= 100_000) {
    add({
      id: 'formula-count',
      severity: t.formulas >= 500_000 ? 'high' : 'medium',
      title: 'Very large number of formulas',
      detail: `The workbook holds ${fmt(t.formulas)} formulas. Saving, opening, and full recalculation all scale with this number.`,
      fix:
        'For rows that no longer change (past months, closed orders), copy them and Paste Special › Values so only live rows keep formulas.',
      where: worksheets
        .filter((sheet) => sheet.formulaCells >= 10_000)
        .sort((x, y) => y.formulaCells - x.formulaCells)
        .map((sheet) => `“${sheet.name}”: ${fmt(sheet.formulaCells)} formulas`),
    })
  }

  if (t.arrays >= 100) {
    add({
      id: 'array-formulas',
      severity: t.arrays >= 1_000 ? 'medium' : 'low',
      title: 'Many legacy array (Ctrl+Shift+Enter) formulas',
      detail: `${plural(t.arrays, 'legacy array formula')} found. These evaluate every cell of their ranges each time they recalculate.`,
      fix: 'Replace them with SUMIFS, COUNTIFS, or XLOOKUP, or with one dynamic-array formula that spills.',
      where: worksheets
        .filter((sheet) => sheet.arrayFormulas > 0)
        .map((sheet) => `“${sheet.name}”: ${fmt(sheet.arrayFormulas)}`),
    })
  }

  if (t.longFormulas >= 100) {
    add({
      id: 'long-formulas',
      severity: 'low',
      title: 'Very long formulas',
      detail: `${plural(t.longFormulas, 'formula')} are over ${fmt(LONG_FORMULA_CHARS)} characters, usually deeply nested IFs.`,
      fix: 'Replace nested IFs with IFS, SWITCH, or a small lookup table, or split the work into helper columns.',
      where: worksheets
        .filter((sheet) => sheet.longFormulas > 0)
        .map((sheet) => `“${sheet.name}”: ${fmt(sheet.longFormulas)}`),
    })
  }

  // External links.
  if (a.externalLinks.length > 0 || t.external > 0 || a.names.external > 0) {
    const where = a.externalLinks.map((target) => `Linked file: ${target}`)
    for (const sheet of worksheets.filter((item) => item.externalFormulas > 0)) {
      where.push(`“${sheet.name}”: ${fmt(sheet.externalFormulas)} formulas${examplesText(sheet.examples.external)}`)
    }
    if (a.names.external > 0) where.push(`${plural(a.names.external, 'named range')} point to other workbooks`)
    const networkLink = a.externalLinks.some((target) => /^(\\\\|\/\/|https?:)/i.test(target))
    add({
      id: 'external-links',
      severity: a.externalLinks.length >= 5 || t.external >= 1_000 || networkLink ? 'high' : 'medium',
      title: 'Links to other workbooks',
      detail:
        `This workbook pulls from ${plural(a.externalLinks.length || 1, 'other file')}. On open, Excel may try to reach those files, ` +
        'which is slow on network drives or SharePoint and stalls when a file has moved.',
      fix:
        'Data › Edit Links (Workbook Links). If the copied values are enough, choose Break Link. Otherwise keep the source files on a ' +
        'local drive, and delete any named ranges that point to other workbooks (Formulas › Name Manager).',
      where,
    })
  } else {
    passed.push('No links to other workbooks.')
  }

  // Broken references.
  if (t.refErrors > 0 || a.names.broken > 0) {
    const where = worksheets
      .filter((sheet) => sheet.refErrorFormulas > 0)
      .map((sheet) => `“${sheet.name}”: ${fmt(sheet.refErrorFormulas)}${examplesText(sheet.examples.refError)}`)
    if (a.names.broken > 0) where.push(`${plural(a.names.broken, 'named range')} with #REF!`)
    add({
      id: 'ref-errors',
      severity: t.refErrors + a.names.broken >= 1_000 ? 'medium' : 'low',
      title: 'Broken #REF! references',
      detail:
        `${[
          t.refErrors > 0 ? plural(t.refErrors, 'formula') : '',
          a.names.broken > 0 ? plural(a.names.broken, 'named range') : '',
        ].filter(Boolean).join(' and ')} ${t.refErrors + a.names.broken === 1 ? 'points' : 'point'} at cells or tabs that were deleted.`,
      fix: 'Fix or delete these formulas. In Formulas › Name Manager, use Filter › Names with Errors and delete them.',
      where,
    })
  }

  // Conditional formatting.
  const cfHeavy = worksheets.filter((sheet) => sheet.cfBlocks >= 200 || sheet.cfRules >= 300)
  const cfVolatile = worksheets.reduce((sum, sheet) => sum + sheet.cfVolatileRules, 0)
  const cfCells = worksheets.reduce((sum, sheet) => sum + sheet.cfCells, 0)
  if (cfHeavy.length > 0 || t.cfRules >= 100 || cfVolatile > 0 || cfCells >= 5_000_000) {
    add({
      id: 'conditional-formatting',
      severity: cfHeavy.length > 0 ? 'high' : 'medium',
      title: 'Heavy or fragmented conditional formatting',
      detail:
        `${plural(t.cfRules, 'rule')} in ${plural(t.cfBlocks, 'block')}` +
        (cfVolatile > 0 ? `, ${plural(cfVolatile, 'rule')} using volatile functions` : '') +
        '. Copying, inserting, and sorting rows splits rules into many small pieces. Excel re-checks every rule each time the screen redraws.',
      fix:
        'Home › Conditional Formatting › Manage Rules › Show formatting rules for: This Worksheet. Delete duplicates and ' +
        're-create one rule per format that applies to the full column range (for example $A$2:$A$50000).',
      where: worksheets
        .filter((sheet) => sheet.cfRules > 0)
        .sort((x, y) => y.cfRules - x.cfRules)
        .map((sheet) => `“${sheet.name}”: ${fmt(sheet.cfRules)} rules in ${fmt(sheet.cfBlocks)} blocks`),
    })
  } else if (t.cfRules > 0) {
    passed.push(`Conditional formatting is light (${plural(t.cfRules, 'rule')}).`)
  }

  if (t.validations >= 1_000) {
    add({
      id: 'data-validation',
      severity: 'medium',
      title: 'Fragmented data validation',
      detail: `${plural(t.validations, 'data validation rule')} found, usually from copied cells.`,
      fix: 'Select the affected columns, Data › Data Validation › Clear All, then apply one rule to the whole column range.',
      where: worksheets
        .filter((sheet) => sheet.validations > 0)
        .sort((x, y) => y.validations - x.validations)
        .map((sheet) => `“${sheet.name}”: ${fmt(sheet.validations)}`),
    })
  }

  // Styles.
  const s = a.styles
  if (s.cellStyles >= 200 || s.cellFormats >= 4_000) {
    add({
      id: 'styles',
      severity: s.cellStyles >= 1_000 || s.cellFormats >= 10_000 ? 'high' : 'medium',
      title: 'Too many cell styles and formats',
      detail:
        `The workbook has ${fmt(s.cellFormats)} cell formats and ${fmt(s.cellStyles)} named cell styles ` +
        `(${fmt(s.customCellStyles)} custom). These pile up when tabs are copied in from other workbooks, ` +
        'and Excel stops at 64,000 ("Too many different cell formats").',
      fix:
        'Delete unused custom styles (Home › Cell Styles › right-click › Delete), or open the file in Excel and run ' +
        'Inquire › Clean Excess Cell Formatting if it is available. Avoid Move or Copy of tabs from other workbooks. Paste values instead.',
      where: [],
    })
  } else {
    passed.push(
      `Cell styles are under control (${plural(s.cellFormats, 'format')}, ${plural(s.cellStyles, 'style')}).`,
    )
  }

  // Defined names.
  if (a.names.total >= 300) {
    add({
      id: 'names',
      severity: a.names.total >= 1_000 ? 'high' : 'medium',
      title: 'Large number of named ranges',
      detail:
        `${fmt(a.names.total)} named ranges (${fmt(a.names.hidden)} hidden). Old names usually come along when tabs are copied ` +
        'from other workbooks, and broken ones slow every recalculation.',
      fix: 'Formulas › Name Manager. Sort by Refers To, delete names with #REF! or links to other files, and delete names nothing uses.',
      where: [],
    })
  }
  if (a.names.volatile > 0) {
    add({
      id: 'volatile-names',
      severity: 'low',
      title: 'Named ranges built with OFFSET or INDIRECT',
      detail: `${plural(a.names.volatile, 'named range')} use volatile functions, so every formula that uses them recalculates constantly.`,
      fix: 'Rebuild dynamic ranges with INDEX (for example =$A$2:INDEX($A:$A, COUNTA($A:$A))) or turn the data into a Table.',
      where: [],
    })
  }

  // Objects, pictures, comments, controls.
  const o = a.objects
  const shapeTotal = o.anchors + o.legacyShapes
  if (shapeTotal >= 1_000) {
    add({
      id: 'shapes',
      severity: shapeTotal >= 5_000 ? 'high' : 'medium',
      title: 'Large number of shapes and objects',
      detail:
        `${fmt(o.anchors)} drawing objects (pictures, shapes, charts, text boxes) and ${fmt(o.legacyShapes)} comment or ` +
        'form-control shapes. Hidden copies of shapes often pile up when rows are copied and pasted.',
      fix:
        'Home › Find & Select › Go To Special › Objects selects every object on a tab. Press Delete after checking that no charts ' +
        'or buttons you need are selected. Use the Selection Pane (Alt+F10) to review them one by one.',
      where: [],
    })
  }
  if (a.media.bytes >= 5 * 1024 * 1024) {
    add({
      id: 'media',
      severity: a.media.bytes >= 20 * 1024 * 1024 ? 'high' : 'medium',
      title: 'Large pictures',
      detail:
        `${plural(a.media.count, 'image')} use ${formatBytes(a.media.bytes)}` +
        (a.media.largest ? `; the largest is ${formatBytes(a.media.largest.bytes)}` : '') + '.',
      fix: 'Select a picture › Picture Format › Compress Pictures. Uncheck "Apply only to this picture", choose 150 ppi or lower, and delete cropped areas.',
      where: [],
    })
  }
  if (o.comments + o.threadedComments >= 5_000) {
    add({
      id: 'comments',
      severity: 'medium',
      title: 'Thousands of comments',
      detail: `${fmt(o.comments + o.threadedComments)} comments and notes. Each legacy note is a drawn shape Excel has to load.`,
      fix: 'Review › Delete removes comments from a selection. Move notes that need keeping into a regular column.',
      where: [],
    })
  }
  if (o.activeX > 0) {
    add({
      id: 'activex',
      severity: o.activeX >= 50 ? 'high' : 'medium',
      title: 'ActiveX controls',
      detail: `${plural(o.activeX, 'ActiveX control')} found. They load slowly, can freeze scrolling, and are blocked on some PCs.`,
      fix: 'Replace them with Form Controls (Developer › Insert › Form Controls) or with data validation dropdowns.',
      where: [],
    })
  }
  if (o.formControls >= 500) {
    add({
      id: 'form-controls',
      severity: 'medium',
      title: 'Hundreds of form controls',
      detail: `${fmt(o.formControls)} check boxes, buttons, or dropdown controls.`,
      fix: 'Use data validation lists or regular cells with TRUE/FALSE instead of one control per row.',
      where: [],
    })
  }

  // Pivots and data connections.
  const p = a.pivots
  if (p.recordBytes >= 10 * 1024 * 1024 || p.refreshOnLoad > 0 || (p.caches >= 3 && p.caches >= p.tables)) {
    const notes: string[] = []
    if (p.recordBytes > 0) notes.push(`pivot caches store ${formatBytes(p.recordBytes)} of copied source data`)
    if (p.refreshOnLoad > 0) notes.push(`${plural(p.refreshOnLoad, 'pivot cache')} refresh every time the file opens`)
    if (p.caches >= 3 && p.caches >= p.tables) notes.push(`${fmt(p.tables)} pivot tables use ${fmt(p.caches)} separate caches`)
    add({
      id: 'pivots',
      severity: p.recordBytes >= 50 * 1024 * 1024 ? 'high' : 'medium',
      title: 'Pivot tables add weight',
      detail: `${notes.join('; ')}.`,
      fix:
        'PivotTable Analyze › Options › Data: uncheck "Save source data with file" if the source stays in the workbook, and uncheck ' +
        '"Refresh data when opening the file". Build new pivots by copying an existing one so they share one cache.',
      where: [],
    })
  }
  const c = a.connections
  if (c.refreshOnLoad > 0) {
    add({
      id: 'refresh-on-open',
      severity: 'medium',
      title: 'Queries refresh when the file opens',
      detail:
        `${plural(c.refreshOnLoad, 'connection or query', 'connections or queries')} refresh on open` +
        (c.powerQuery > 0 ? ` (${plural(c.powerQuery, 'Power Query query', 'Power Query queries')} in total)` : '') +
        '. Opening waits for that data.',
      fix: 'Data › Queries & Connections › right-click › Properties › uncheck "Refresh data when opening the file". Refresh by hand when needed.',
      where: [],
    })
  }
  if (c.dataModelBytes >= 50 * 1024 * 1024) {
    add({
      id: 'data-model',
      severity: 'medium',
      title: 'Large Data Model',
      detail: `The Power Pivot Data Model takes ${formatBytes(c.dataModelBytes)}.`,
      fix: 'In Power Query, remove columns and rows the reports do not use before loading them into the Data Model.',
      where: [],
    })
  }

  // Calculation settings.
  // Programs such as openpyxl write fullCalcOnLoad on every file they save.
  // A full recalculation only matters when the workbook has enough formulas for it to take time.
  if (a.calc.fullCalcOnLoad && t.formulas >= 1_000) {
    add({
      id: 'full-calc-on-load',
      severity: t.formulas >= 10_000 ? 'medium' : 'low',
      title: 'Every formula recalculates on open',
      detail:
        'The file tells Excel to run a full recalculation each time it opens. This is common in files written by other programs or macros.',
      fix:
        'Open the file in Excel, let it finish, press Ctrl+Alt+F9 once, and save. If a macro sets ForceFullCalculation, remove that line.',
      where: [],
    })
  }
  if (a.calc.mode !== 'automatic') {
    add({
      id: 'calc-mode',
      severity: 'info',
      title: `Calculation is set to ${a.calc.mode}`,
      detail:
        'Someone may have switched this to work around slowness. Results can be out of date until F9 is pressed. ' +
        'This setting also carries over to other workbooks opened in the same Excel session.',
      fix: 'Fix the causes above, then set Formulas › Calculation Options › Automatic.',
      where: [],
    })
  }
  if (a.calc.iterate) {
    add({
      id: 'iterative-calc',
      severity: 'low',
      title: 'Iterative calculation is on',
      detail: 'Excel repeats calculation loops instead of reporting circular references, which can hide slow, circular formulas.',
      fix: 'File › Options › Formulas: uncheck "Enable iterative calculation" and fix any circular references Excel then reports.',
      where: [],
    })
  }

  // Size.
  if (a.fileSize >= 25 * 1024 * 1024 || a.unpackedBytes >= 250 * 1024 * 1024) {
    add({
      id: 'size',
      severity: a.fileSize >= 100 * 1024 * 1024 || a.unpackedBytes >= 1024 * 1024 * 1024 ? 'high' : 'medium',
      title: 'Large workbook',
      detail:
        `The file is ${formatBytes(a.fileSize)} and unpacks to ${formatBytes(a.unpackedBytes)} that Excel reads on every open.`,
      fix:
        'Archive old data into a separate file and keep only active rows here. Saving as Excel Binary Workbook (.xlsb) often opens ' +
        'faster and is smaller, but other tools may not read .xlsb.',
      where: a.largestParts.slice(0, 5).map((part) => `${part.label}: ${formatBytes(part.bytes)}`),
    })
  }

  if (a.sharedStrings.unique >= 1_000_000) {
    add({
      id: 'shared-strings',
      severity: 'medium',
      title: 'Over a million unique text values',
      detail: `${fmt(a.sharedStrings.unique)} unique text values (${formatBytes(a.sharedStrings.bytes)}) load before any tab opens.`,
      fix: 'Move long text, IDs, or notes that nobody filters on into a separate file, or store numeric IDs as numbers instead of text.',
      where: [],
    })
  }

  if (t.merged >= 1_000) {
    add({
      id: 'merged',
      severity: t.merged >= 10_000 ? 'medium' : 'low',
      title: 'Many merged cells',
      detail: `${plural(t.merged, 'merged range')}. Merged cells slow sorting, filtering, copying, and scrolling.`,
      fix: 'Unmerge them and use Format Cells › Alignment › Horizontal › Center Across Selection for the same look.',
      where: worksheets
        .filter((sheet) => sheet.mergedCells >= 100)
        .sort((x, y) => y.mergedCells - x.mergedCells)
        .map((sheet) => `“${sheet.name}”: ${fmt(sheet.mergedCells)}`),
    })
  }

  if (t.hyperlinks >= 50_000) {
    add({
      id: 'hyperlinks',
      severity: 'low',
      title: 'Tens of thousands of hyperlinks',
      detail: `${fmt(t.hyperlinks)} hyperlinks are stored one by one.`,
      fix: 'Use one =HYPERLINK() formula column instead of pasted links, or remove links nobody clicks.',
      where: [],
    })
  }

  if (t.errorCells >= 1_000) {
    add({
      id: 'error-cells',
      severity: 'low',
      title: 'Many cells show errors',
      detail: `${fmt(t.errorCells)} cells currently show #N/A, #VALUE!, #REF!, or another error.`,
      fix: 'Fix the source of the errors. Wrapping thousands of lookups in IFERROR hides problems but does not make them faster.',
      where: worksheets
        .filter((sheet) => sheet.errorCells >= 100)
        .sort((x, y) => y.errorCells - x.errorCells)
        .map((sheet) => `“${sheet.name}”: ${fmt(sheet.errorCells)}`),
    })
  }

  if (a.sheets.length >= 100) {
    add({
      id: 'sheet-count',
      severity: a.sheets.length >= 200 ? 'medium' : 'low',
      title: 'Very many tabs',
      detail: `${plural(a.sheets.length, 'tab')}. Every tab loads and calculates even when it is not open.`,
      fix: 'Move tabs that are only kept for history into an archive workbook.',
      where: [],
    })
  }

  const hidden = a.sheets.filter((sheet) => sheet.state !== 'visible')
  if (hidden.length > 0) {
    const veryHidden = hidden.filter((sheet) => sheet.state === 'veryHidden').length
    add({
      id: 'hidden-tabs',
      severity: 'info',
      title: 'Hidden tabs still load',
      detail:
        `${plural(hidden.length, 'hidden tab')}${veryHidden > 0 ? ` (${fmt(veryHidden)} very hidden, only visible from VBA)` : ''}. ` +
        'They open and recalculate like any other tab.',
      fix: 'Right-click any tab › Unhide to review them, and delete the ones nobody needs.',
      where: hidden.map((sheet) => `“${sheet.name}”${sheet.state === 'veryHidden' ? ' (very hidden)' : ''}: ${plural(sheet.cells, 'cell')}`),
    })
  }

  if (a.vbaBytes > 0) {
    add({
      id: 'vba',
      severity: a.vbaBytes >= 10 * 1024 * 1024 ? 'low' : 'info',
      title: 'Workbook contains macros',
      detail:
        `VBA project size: ${formatBytes(a.vbaBytes)}. This tool cannot see what the macros do. A Workbook_Open or Worksheet_Change ` +
        'macro can make opening or typing slow.',
      fix: 'Press Alt+F11 and check ThisWorkbook and each sheet module for code that runs on open, on change, or on selection change.',
      where: [],
    })
  }

  findings.sort((x, y) => SEVERITY_ORDER[x.severity] - SEVERITY_ORDER[y.severity])
  return { findings, passed }
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

function totalsFor(sheets: SheetStats[]): AnalyzerTotals {
  const totals: AnalyzerTotals = {
    cells: 0,
    blankCells: 0,
    formulas: 0,
    volatile: 0,
    volatileByName: {},
    largeRange: 0,
    heavyLookups: 0,
    external: 0,
    refErrors: 0,
    arrays: 0,
    longFormulas: 0,
    errorCells: 0,
    cfRules: 0,
    cfBlocks: 0,
    validations: 0,
    merged: 0,
    hyperlinks: 0,
  }
  for (const sheet of sheets) {
    totals.cells += sheet.cells
    totals.blankCells += sheet.blankCells
    totals.formulas += sheet.formulaCells
    totals.volatile += sheet.volatileFormulas
    for (const [name, count] of Object.entries(sheet.volatileByName)) addCount(totals.volatileByName, name, count)
    totals.largeRange += sheet.largeRangeFormulas
    totals.heavyLookups += sheet.heavyLookupFormulas
    totals.external += sheet.externalFormulas
    totals.refErrors += sheet.refErrorFormulas
    totals.arrays += sheet.arrayFormulas
    totals.longFormulas += sheet.longFormulas
    totals.errorCells += sheet.errorCells
    totals.cfRules += sheet.cfRules
    totals.cfBlocks += sheet.cfBlocks
    totals.validations += sheet.validations
    totals.merged += sheet.mergedCells
    totals.hyperlinks += sheet.hyperlinks
  }
  return totals
}

const DRAWING_RE = /^xl\/drawings\/drawing\d+\.xml$/
const VML_RE = /^xl\/drawings\/[^/]+\.vml$/
const COMMENTS_RE = /^xl\/comments\d*\.xml$/
const THREADED_RE = /^xl\/threadedComments\/[^/]+\.xml$/
const PIVOT_DEF_RE = /^xl\/pivotCache\/pivotCacheDefinition\d+\.xml$/
const PIVOT_RECORDS_RE = /^xl\/pivotCache\/pivotCacheRecords\d+\.xml$/
const QUERY_TABLE_RE = /^xl\/queryTables\/queryTable\d+\.xml$/

export async function analyzeExcelWorkbook(file: File, options: AnalyzeOptions = {}): Promise<WorkbookAnalysis> {
  const started = performance.now()
  const { signal, onProgress } = options
  if (file.size < 22) throw new ExcelAnalyzerError('This file is empty.')
  const source = sourceFromBlob(file)
  const signature = await source.read(0, 4)
  if (signature[0] === 0xd0 && signature[1] === 0xcf && signature[2] === 0x11 && signature[3] === 0xe0) {
    throw new ExcelAnalyzerError(
      'This file is password-protected or saved in the old .xls format. Open it in Excel and save a copy as .xlsx without a password.',
    )
  }
  if (signature[0] !== 0x50 || signature[1] !== 0x4b) {
    throw new ExcelAnalyzerError('Only .xlsx and .xlsm workbooks are supported.')
  }

  let entries: ZipEntry[]
  try {
    entries = await readCentralDirectory(source)
  } catch (err: unknown) {
    if (err instanceof MasterSheetTrimmerError) throw new ExcelAnalyzerError(err.message)
    throw err
  }
  const byName = entryMap(entries)
  if (byName.has('xl/workbook.bin')) {
    throw new ExcelAnalyzerError(
      'Binary .xlsb workbooks cannot be analyzed yet. In Excel, use File › Save As › Excel Workbook (.xlsx) and analyze the copy.',
    )
  }
  const workbookEntry = byName.get('xl/workbook.xml')
  const workbookRelsEntry = byName.get('xl/_rels/workbook.xml.rels')
  if (!workbookEntry || !workbookRelsEntry) {
    throw new ExcelAnalyzerError('This file is not an Excel workbook.')
  }

  const workbookXml = await readText(source, workbookEntry)
  const relsXml = await readText(source, workbookRelsEntry)
  let sheetRecords: ReturnType<typeof parseSheets>
  try {
    sheetRecords = parseSheets(workbookXml)
  } catch (err: unknown) {
    if (err instanceof MasterSheetTrimmerError) throw new ExcelAnalyzerError(err.message)
    throw err
  }
  const worksheetPaths = parseWorksheetRels(relsXml)

  const scanEntries: ZipEntry[] = []
  const sheetJobs: { stats: SheetStats; entry: ZipEntry | null }[] = sheetRecords.map((record) => {
    const path = worksheetPaths.get(record.relId)
    const entry = path ? byName.get(path) || null : null
    const stats = emptySheet(record.index, record.name, record.state, !entry)
    if (entry) {
      stats.xmlBytes = entry.uncompSize
      stats.zipBytes = entry.compSize
      scanEntries.push(entry)
    }
    return { stats, entry }
  })
  const sheetByPath = new Map<string, string>()
  for (const record of sheetRecords) {
    const path = worksheetPaths.get(record.relId)
    if (path) sheetByPath.set(path, record.name)
  }

  const stylesEntry = byName.get('xl/styles.xml')
  const sstEntry = byName.get('xl/sharedStrings.xml')
  const drawingEntries = entries.filter((entry) => DRAWING_RE.test(entry.name))
  const vmlEntries = entries.filter((entry) => VML_RE.test(entry.name))
  const commentEntries = entries.filter((entry) => COMMENTS_RE.test(entry.name))
  const threadedEntries = entries.filter((entry) => THREADED_RE.test(entry.name))
  for (const entry of [stylesEntry, sstEntry, ...drawingEntries, ...vmlEntries, ...commentEntries, ...threadedEntries]) {
    if (entry) scanEntries.push(entry)
  }
  const meter = new ProgressMeter(
    scanEntries.reduce((sum, entry) => sum + entry.uncompSize, 0),
    onProgress,
  )

  for (const job of sheetJobs) {
    if (!job.entry) continue
    meter.step(`Reading tab ${job.stats.index + 1} of ${sheetJobs.length}: ${job.stats.name}`)
    const sheetStarted = performance.now()
    await streamXml(source, job.entry, new SheetScanner(job.stats), meter, signal)
    job.stats.readMs = performance.now() - sheetStarted
  }

  meter.step('Checking styles, shapes, links, and pivots')
  const styles = stylesCounter()
  if (stylesEntry) await streamXml(source, stylesEntry, styles, meter, signal)

  const sharedStrings = { count: 0, unique: 0, bytes: sstEntry?.uncompSize || 0 }
  if (sstEntry) {
    let counted = 0
    const handler: TagHandler = {
      capturing: false,
      text() {},
      tag(name, attrs, closing) {
        if (closing) return
        if (name === 'sst') {
          sharedStrings.count = Number(attr(attrs, 'count')) || 0
          sharedStrings.unique = Number(attr(attrs, 'uniqueCount')) || 0
        } else if (name === 'si') {
          counted += 1
        }
      },
    }
    await streamXml(source, sstEntry, handler, meter, signal)
    if (!sharedStrings.unique) sharedStrings.unique = counted
    if (!sharedStrings.count) sharedStrings.count = sharedStrings.unique
  }

  const objects: WorkbookAnalysis['objects'] = {
    anchors: 0,
    pictures: 0,
    charts: entries.filter((entry) => /^xl\/charts\/chart\d+\.xml$/.test(entry.name)).length,
    legacyShapes: 0,
    comments: 0,
    threadedComments: 0,
    activeX: entries.filter((entry) => /^xl\/activeX\/activeX\d+\.xml$/.test(entry.name)).length,
    formControls: entries.filter((entry) => /^xl\/ctrlProps\/[^/]+\.xml$/.test(entry.name)).length,
    slicers: entries.filter((entry) => /^xl\/slicers\/[^/]+\.xml$/.test(entry.name)).length,
  }
  for (const entry of drawingEntries) {
    const counter = tagCounter(['twoCellAnchor', 'oneCellAnchor', 'absoluteAnchor', 'pic'])
    await streamXml(source, entry, counter, meter, signal)
    objects.anchors +=
      (counter.counts.twoCellAnchor || 0) + (counter.counts.oneCellAnchor || 0) + (counter.counts.absoluteAnchor || 0)
    objects.pictures += counter.counts.pic || 0
  }
  for (const entry of vmlEntries) {
    const counter = tagCounter(['shape'])
    await streamXml(source, entry, counter, meter, signal)
    objects.legacyShapes += counter.counts.shape || 0
  }
  for (const entry of commentEntries) {
    const counter = tagCounter(['comment'])
    await streamXml(source, entry, counter, meter, signal)
    objects.comments += counter.counts.comment || 0
  }
  for (const entry of threadedEntries) {
    const counter = tagCounter(['threadedComment'])
    await streamXml(source, entry, counter, meter, signal)
    objects.threadedComments += counter.counts.threadedComment || 0
  }

  const mediaEntries = entries.filter((entry) => entry.name.startsWith('xl/media/'))
  const largestMedia = mediaEntries.reduce<ZipEntry | null>(
    (best, entry) => (!best || entry.uncompSize > best.uncompSize ? entry : best),
    null,
  )
  const media: WorkbookAnalysis['media'] = {
    count: mediaEntries.length,
    bytes: mediaEntries.reduce((sum, entry) => sum + entry.uncompSize, 0),
    largest: largestMedia
      ? {
          path: largestMedia.name,
          label: partLabel(largestMedia.name, sheetByPath),
          bytes: largestMedia.uncompSize,
          zipBytes: largestMedia.compSize,
        }
      : null,
  }

  const pivots: WorkbookAnalysis['pivots'] = {
    caches: 0,
    tables: entries.filter((entry) => /^xl\/pivotTables\/pivotTable\d+\.xml$/.test(entry.name)).length,
    recordBytes: entries
      .filter((entry) => PIVOT_RECORDS_RE.test(entry.name))
      .reduce((sum, entry) => sum + entry.uncompSize, 0),
    refreshOnLoad: 0,
  }
  for (const entry of entries.filter((item) => PIVOT_DEF_RE.test(item.name))) {
    pivots.caches += 1
    const handler: TagHandler = {
      capturing: false,
      text() {},
      tag(name, attrs, closing) {
        if (closing || name !== 'pivotCacheDefinition') return
        const refresh = attr(attrs, 'refreshOnLoad')
        if (refresh === '1' || refresh === 'true') pivots.refreshOnLoad += 1
        handler.stop = true
      },
    }
    await streamXml(source, entry, handler, meter, signal)
  }

  const connections: WorkbookAnalysis['connections'] = {
    total: 0,
    refreshOnLoad: 0,
    powerQuery: 0,
    dataModelBytes: byName.get('xl/model/item.data')?.uncompSize || 0,
  }
  const connectionsEntry = byName.get('xl/connections.xml')
  if (connectionsEntry) {
    const xml = await readText(source, connectionsEntry)
    for (const tag of xml.match(/<(?:[\w.-]+:)?connection\b[^>]*>/g) || []) {
      connections.total += 1
      const refresh = xmlAttr(tag, 'refreshOnLoad')
      if (refresh === '1' || refresh === 'true') connections.refreshOnLoad += 1
      const name = xmlAttr(tag, 'name') || ''
      const conn = xmlAttr(tag, 'connection') || ''
      if (/^Query - /.test(name) || /Provider=Microsoft\.Mashup/i.test(conn)) connections.powerQuery += 1
    }
  }
  for (const entry of entries.filter((item) => QUERY_TABLE_RE.test(item.name))) {
    const head = (await readText(source, entry)).match(/<(?:[\w.-]+:)?queryTable\b[^>]*>/)?.[0] || ''
    const refresh = xmlAttr(head, 'refreshOnLoad')
    if (refresh === '1' || refresh === 'true') connections.refreshOnLoad += 1
  }

  const externalLinks = await readExternalLinks(source, byName, relsXml)
  const sheets = sheetJobs.map((job) => job.stats)
  const largestParts: PackagePart[] = [...entries]
    .filter((entry) => !entry.name.endsWith('/'))
    .sort((x, y) => y.uncompSize - x.uncompSize)
    .slice(0, 8)
    .map((entry) => ({
      path: entry.name,
      label: partLabel(entry.name, sheetByPath),
      bytes: entry.uncompSize,
      zipBytes: entry.compSize,
    }))

  const base: Omit<WorkbookAnalysis, 'findings' | 'passed' | 'analyzeMs'> = {
    fileName: file.name,
    fileSize: file.size,
    macroEnabled: byName.has('xl/vbaProject.bin') || /\.xlsm$/i.test(file.name),
    unpackedBytes: entries.reduce((sum, entry) => sum + entry.uncompSize, 0),
    sheets,
    calc: parseCalc(workbookXml),
    names: parseNames(workbookXml),
    externalLinks,
    styles: styles.result,
    sharedStrings,
    objects,
    media,
    pivots,
    connections,
    vbaBytes: byName.get('xl/vbaProject.bin')?.uncompSize || 0,
    largestParts,
    totals: totalsFor(sheets),
  }
  const { findings, passed } = buildFindings(base)
  meter.step('Done')
  return { ...base, findings, passed, analyzeMs: performance.now() - started }
}

export type AnalysisVerdict = {
  level: 'slow' | 'some' | 'ok'
  headline: string
}

export function analysisVerdict(analysis: WorkbookAnalysis): AnalysisVerdict {
  const high = analysis.findings.filter((finding) => finding.severity === 'high').length
  const medium = analysis.findings.filter((finding) => finding.severity === 'medium').length
  if (high > 0) {
    return { level: 'slow', headline: `Likely slow: ${plural(high, 'major problem')}${medium ? ` and ${plural(medium, 'smaller one')}` : ''}` }
  }
  if (medium > 0) return { level: 'some', headline: `Some slowdowns: ${plural(medium, 'problem')} worth fixing` }
  return { level: 'ok', headline: 'No major performance problems found' }
}

const SEVERITY_LABEL: Record<FindingSeverity, string> = {
  high: 'Major',
  medium: 'Moderate',
  low: 'Minor',
  info: 'Note',
}

export function severityLabel(severity: FindingSeverity): string {
  return SEVERITY_LABEL[severity]
}

/** Plain-text version of the report for pasting into chat or email. */
export function analysisToText(analysis: WorkbookAnalysis): string {
  const verdict = analysisVerdict(analysis)
  const lines: string[] = [
    `Excel Performance Analysis: ${analysis.fileName}`,
    `${formatBytes(analysis.fileSize)} on disk, ${formatBytes(analysis.unpackedBytes)} unpacked · ${plural(analysis.sheets.length, 'tab')} · ` +
      `${plural(analysis.totals.formulas, 'formula')} · ${plural(analysis.totals.cells, 'cell')}`,
    verdict.headline,
    '',
  ]
  for (const finding of analysis.findings) {
    lines.push(`[${SEVERITY_LABEL[finding.severity]}] ${finding.title}`)
    lines.push(`  ${finding.detail}`)
    for (const where of finding.where) lines.push(`  - ${where}`)
    lines.push(`  Fix: ${finding.fix}`)
    lines.push('')
  }
  if (analysis.passed.length > 0) {
    lines.push('Checked and fine:')
    for (const item of analysis.passed) lines.push(`  - ${item}`)
  }
  return lines.join('\n')
}
