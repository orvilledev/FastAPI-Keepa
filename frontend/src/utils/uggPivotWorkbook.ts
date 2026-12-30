import JSZip from 'jszip'
import XLSX from 'xlsx-js-style'

/**
 * UGG Pivot: FBAINV REPORTS workbook → FNSKU pivot sheets.
 *
 * The upload contains many dated tabs. Only the FBA AGE / FBA INV sheets are
 * used; the date suffix changes with the report (for example
 * "FBA AGE 12.28.26" and "FBA INV 12.28.26").
 *
 * Output matches the Excel pivot the BC team saves by hand:
 *   - One sheet per AGE / INV source tab, named "{source} PIVOT"
 *   - AGE sheet first, then INV sheet
 *   - Row Labels = fnsku (A–Z), then "(blank)", then "Grand Total"
 *   - Value columns = Sum of the age / AFN quantity fields
 */

const AGE_COLS = [
  'inv-age-0-to-90-days',
  'inv-age-91-to-180-days',
  'inv-age-181-to-270-days',
  'inv-age-271-to-365-days',
  'inv-age-366-to-455-days',
  'inv-age-456-plus-days',
] as const

/** Output order matches the reference pivot (onhand before fc-transfer). */
const INV_COLS = [
  'afn-fulfillable-quantity',
  'afn-unsellable-quantity',
  'afn-reserved-quantity',
  'afn-total-quantity',
  'afn-inbound-working-quantity',
  'afn-inbound-shipped-quantity',
  'afn-inbound-receiving-quantity',
  'afn-researching-quantity',
  'afn-reserved-future-supply',
  'afn-future-supply-buyable',
  'afn-onhand-buyable-quantity',
  'afn-fc-transfer-quantity',
] as const

type SheetKind = 'age' | 'inv'

type WorkbookSheetRef = {
  name: string
  path: string
}

type SourceTable = {
  name: string
  headers: Map<string, number>
  rows: unknown[][]
}

export type UggPivotResult = {
  blob: Blob
  filename: string
  sheets: Array<{ name: string; rowCount: number; kind: SheetKind }>
}

export class UggPivotError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UggPivotError'
  }
}

function outputFilename(inputName: string): string {
  const base = inputName.replace(/\.(xlsx|xlsm|xls)$/i, '')
  if (/\bPIVOT\b/i.test(base)) return `${base}.xlsx`
  return `${base} PIVOT.xlsx`
}

function decodeXmlEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, entity: string) => {
    if (entity[0] === '#') {
      const code =
        entity[1] === 'x' || entity[1] === 'X'
          ? Number.parseInt(entity.slice(2), 16)
          : Number.parseInt(entity.slice(1), 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : full
    }
    switch (entity) {
      case 'amp':
        return '&'
      case 'lt':
        return '<'
      case 'gt':
        return '>'
      case 'quot':
        return '"'
      case 'apos':
        return "'"
      default:
        return full
    }
  })
}

function zipPath(target: string): string {
  const cleaned = target.replace(/\\/g, '/').replace(/^\//, '')
  if (cleaned.startsWith('xl/')) return cleaned
  return `xl/${cleaned}`
}

function attr(tag: string, name: string): string | null {
  const match = tag.match(new RegExp(`\\b${name}="([^"]*)"`, 'i'))
  return match ? decodeXmlEntities(match[1]) : null
}

function colIndexFromRef(ref: string): number {
  const letters = ref.match(/^[A-Z]+/i)?.[0]
  if (!letters) return -1
  let n = 0
  for (const ch of letters.toUpperCase()) {
    n = n * 26 + (ch.charCodeAt(0) - 64)
  }
  return n - 1
}

function parseSharedStrings(xml: string): string[] {
  const strings: string[] = []
  const siRe = /<si\b[^>]*\/>|<si\b[^>]*>([\s\S]*?)<\/si>/g
  let match: RegExpExecArray | null
  while ((match = siRe.exec(xml))) {
    const inner = match[1] || ''
    const withoutPhonetic = inner.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '')
    const parts: string[] = []
    const tRe = /<t\b[^>]*\/>|<t\b[^>]*>([\s\S]*?)<\/t>/g
    let tMatch: RegExpExecArray | null
    while ((tMatch = tRe.exec(withoutPhonetic))) {
      parts.push(decodeXmlEntities(tMatch[1] || ''))
    }
    strings.push(parts.join(''))
  }
  return strings
}

function cellText(inner: string): string | null {
  const tMatch = inner.match(/<t\b[^>]*>([\s\S]*?)<\/t>/)
  if (tMatch) return decodeXmlEntities(tMatch[1] || '')
  return null
}

function cellValue(attrs: string, inner: string, sharedStrings: string[]): unknown {
  const type = attr(attrs, 't')
  if (type === 's') {
    const vMatch = inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/)
    if (!vMatch) return null
    const idx = Number.parseInt(vMatch[1], 10)
    if (!Number.isFinite(idx) || idx < 0 || idx >= sharedStrings.length) return null
    return sharedStrings[idx]
  }
  if (type === 'inlineStr') {
    return cellText(inner)
  }
  if (type === 'str') {
    const vMatch = inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/)
    return vMatch ? decodeXmlEntities(vMatch[1] || '') : cellText(inner)
  }
  if (type === 'b' || type === 'e' || type === 'z') return null
  const vMatch = inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/)
  if (!vMatch) return null
  const raw = vMatch[1]
  if (raw === '') return null
  const n = Number(raw)
  return Number.isFinite(n) ? n : raw
}

function parseWorksheet(xml: string, sharedStrings: string[]): { headers: Map<string, number>; rows: unknown[][] } {
  const sheetDataMatch = xml.match(/<sheetData\b[^>]*>([\s\S]*?)<\/sheetData>/)
  if (!sheetDataMatch) {
    throw new UggPivotError('A required sheet is empty.')
  }

  const parsedRows: unknown[][] = []
  const rowRe = /<row\b[^>]*\/>|<row\b[^>]*>([\s\S]*?)<\/row>/g
  let rowMatch: RegExpExecArray | null
  while ((rowMatch = rowRe.exec(sheetDataMatch[1]))) {
    const rowInner = rowMatch[1]
    if (!rowInner) {
      parsedRows.push([])
      continue
    }
    const values: unknown[] = []
    const cellRe = /<c\b([^>]*)\/>|<c\b([^>]*)>([\s\S]*?)<\/c>/g
    let cellMatch: RegExpExecArray | null
    while ((cellMatch = cellRe.exec(rowInner))) {
      const attrs = cellMatch[1] || cellMatch[2] || ''
      const inner = cellMatch[3] || ''
      const ref = attr(`<c ${attrs}>`, 'r')
      const col = ref ? colIndexFromRef(ref) : values.length
      if (col < 0) continue
      while (values.length < col) values.push(null)
      values[col] = cellMatch[1] !== undefined ? null : cellValue(attrs, inner, sharedStrings)
    }
    parsedRows.push(values)
  }

  if (parsedRows.length === 0) {
    throw new UggPivotError('A required sheet is empty.')
  }

  const headers = new Map<string, number>()
  const headerRow = parsedRows[0]
  for (let c = 0; c < headerRow.length; c++) {
    const v = headerRow[c]
    if (v === null || v === undefined || v === '') continue
    const key = String(v).trim()
    if (key && !headers.has(key)) headers.set(key, c)
  }

  return { headers, rows: parsedRows.slice(1) }
}

function classifySheetName(name: string): SheetKind | null {
  const trimmed = name.trim()
  if (/^FBA\s+AGE\b/i.test(trimmed)) return 'age'
  if (/^FBA\s+INV\b/i.test(trimmed)) return 'inv'
  return null
}

function classifySheetHeaders(headers: Map<string, number>): SheetKind | null {
  if (AGE_COLS.every((col) => headers.has(col))) return 'age'
  if (INV_COLS.every((col) => headers.has(col))) return 'inv'
  return null
}

function toNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'boolean') return null
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return null
    const n = Number(trimmed)
    return Number.isFinite(n) ? n : null
  }
  return null
}

function asExcelNumber(n: number): number {
  return Number.isInteger(n) ? n : n
}

function pivotRows(table: SourceTable, valueCols: readonly string[]): (string | number | null)[][] {
  const fnCol = table.headers.get('fnsku')
  if (fnCol === undefined) {
    throw new UggPivotError(`Sheet "${table.name}" is missing the fnsku column.`)
  }
  const valueIndexes = valueCols.map((col) => {
    const idx = table.headers.get(col)
    if (idx === undefined) {
      throw new UggPivotError(`Sheet "${table.name}" is missing the ${col} column.`)
    }
    return idx
  })

  const sums = new Map<string, number[]>()
  const blankSums = Array.from({ length: valueCols.length }, () => 0)
  let blankRows = 0

  for (const row of table.rows) {
    const rawFn = fnCol < row.length ? row[fnCol] : null
    let key: string | null
    if (rawFn === null || rawFn === undefined || rawFn === '') {
      key = null
      blankRows += 1
    } else {
      const text = String(rawFn).trim()
      if (!text) {
        key = null
        blankRows += 1
      } else {
        key = text
        if (!sums.has(key)) sums.set(key, Array.from({ length: valueCols.length }, () => 0))
      }
    }

    for (let i = 0; i < valueIndexes.length; i++) {
      const idx = valueIndexes[i]
      const n = toNumber(idx < row.length ? row[idx] : null)
      if (n === null) continue
      if (key === null) blankSums[i] += n
      else {
        const bucket = sums.get(key)
        if (bucket) bucket[i] += n
      }
    }
  }

  const keys = Array.from(sums.keys()).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const rows: (string | number | null)[][] = [
    ['Row Labels', ...valueCols.map((col) => `Sum of ${col}`)],
  ]
  const totals = Array.from({ length: valueCols.length }, () => 0)

  for (const key of keys) {
    const vals = sums.get(key) || totals
    for (let i = 0; i < vals.length; i++) totals[i] += vals[i]
    rows.push([key, ...vals.map(asExcelNumber)])
  }

  if (blankRows > 0) {
    for (let i = 0; i < blankSums.length; i++) totals[i] += blankSums[i]
    rows.push(['(blank)', ...blankSums.map(asExcelNumber)])
  } else {
    rows.push(['(blank)', ...valueCols.map(() => null)])
  }

  rows.push(['Grand Total', ...totals.map(asExcelNumber)])
  return rows
}

async function readZipText(zip: JSZip, path: string): Promise<string> {
  const entry = zip.file(path) || zip.file(path.replace(/^xl\//, ''))
  if (!entry) {
    throw new UggPivotError('The workbook is missing a required Excel part.')
  }
  return entry.async('string')
}

function parseWorkbookSheets(workbookXml: string, relsXml: string): WorkbookSheetRef[] {
  const rels = new Map<string, string>()
  const relRe = /<Relationship\b([^>]*)\/>/g
  let relMatch: RegExpExecArray | null
  while ((relMatch = relRe.exec(relsXml))) {
    const id = attr(`<Relationship ${relMatch[1]}>`, 'Id')
    const target = attr(`<Relationship ${relMatch[1]}>`, 'Target')
    if (id && target) rels.set(id, zipPath(target))
  }

  const sheets: WorkbookSheetRef[] = []
  const sheetRe = /<sheet\b([^>]*)\/>/g
  let sheetMatch: RegExpExecArray | null
  while ((sheetMatch = sheetRe.exec(workbookXml))) {
    const tag = `<sheet ${sheetMatch[1]}>`
    const name = attr(tag, 'name')
    const rid =
      attr(tag, 'r:id') ||
      attr(tag, 'id') ||
      sheetMatch[1].match(/\br:id="([^"]+)"/)?.[1] ||
      null
    if (!name || !rid) continue
    const path = rels.get(rid)
    if (!path) continue
    sheets.push({ name, path })
  }
  return sheets
}

function pickNamedSheets(sheets: WorkbookSheetRef[]): { age: WorkbookSheetRef | null; inv: WorkbookSheetRef | null } {
  const ageMatches = sheets.filter((sheet) => classifySheetName(sheet.name) === 'age')
  const invMatches = sheets.filter((sheet) => classifySheetName(sheet.name) === 'inv')
  if (ageMatches.length > 1) {
    throw new UggPivotError(
      `More than one FBA AGE sheet was found (${ageMatches.map((s) => s.name).join(', ')}).`,
    )
  }
  if (invMatches.length > 1) {
    throw new UggPivotError(
      `More than one FBA INV sheet was found (${invMatches.map((s) => s.name).join(', ')}).`,
    )
  }
  return {
    age: ageMatches[0] || null,
    inv: invMatches[0] || null,
  }
}

async function loadSourceTable(
  zip: JSZip,
  sheet: WorkbookSheetRef,
  sharedStrings: string[],
): Promise<SourceTable> {
  const xml = await readZipText(zip, sheet.path)
  const parsed = parseWorksheet(xml, sharedStrings)
  return { name: sheet.name, headers: parsed.headers, rows: parsed.rows }
}

async function resolveSourceSheets(
  zip: JSZip,
  sheets: WorkbookSheetRef[],
  sharedStrings: string[],
): Promise<{ age: SourceTable; inv: SourceTable }> {
  const named = pickNamedSheets(sheets)
  if (named.age && named.inv) {
    return {
      age: await loadSourceTable(zip, named.age, sharedStrings),
      inv: await loadSourceTable(zip, named.inv, sharedStrings),
    }
  }

  if (named.age || named.inv) {
    const missing = named.age ? 'FBA INV' : 'FBA AGE'
    throw new UggPivotError(
      `The workbook is missing the ${missing} sheet. Upload the FBAINV REPORTS workbook with dated FBA INV and FBA AGE sheets.`,
    )
  }

  // Older two-sheet FBA INV & AGE workbooks did not always use those tab names.
  if (sheets.length > 4) {
    throw new UggPivotError(
      'No FBA AGE or FBA INV sheets were found. Upload the FBAINV REPORTS workbook.',
    )
  }

  let age: SourceTable | null = null
  let inv: SourceTable | null = null
  for (const sheet of sheets) {
    const table = await loadSourceTable(zip, sheet, sharedStrings)
    const kind = classifySheetHeaders(table.headers)
    if (kind === 'age' && !age) age = table
    if (kind === 'inv' && !inv) inv = table
  }
  if (!age || !inv) {
    throw new UggPivotError(
      'No FBA AGE or FBA INV sheets were found. Upload the FBAINV REPORTS workbook.',
    )
  }
  return { age, inv }
}

export async function buildUggPivotFromBuffer(
  data: ArrayBuffer,
  inputName: string,
): Promise<UggPivotResult> {
  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(data)
  } catch {
    throw new UggPivotError('The uploaded file is not a valid .xlsx or .xlsm workbook.')
  }

  const workbookXml = await readZipText(zip, 'xl/workbook.xml')
  const relsXml = await readZipText(zip, 'xl/_rels/workbook.xml.rels')
  const sheets = parseWorkbookSheets(workbookXml, relsXml)
  if (sheets.length === 0) {
    throw new UggPivotError('The workbook has no sheets.')
  }

  const sstEntry = zip.file('xl/sharedStrings.xml')
  const sharedStrings = sstEntry ? parseSharedStrings(await sstEntry.async('string')) : []
  const sources = await resolveSourceSheets(zip, sheets, sharedStrings)

  const out = XLSX.utils.book_new()
  const resultSheets: UggPivotResult['sheets'] = []

  for (const source of [
    { table: sources.age, kind: 'age' as const, cols: AGE_COLS },
    { table: sources.inv, kind: 'inv' as const, cols: INV_COLS },
  ]) {
    const rows = pivotRows(source.table, source.cols)
    const outSheet = XLSX.utils.aoa_to_sheet(rows)
    const outName = `${source.table.name} PIVOT`.slice(0, 31)
    XLSX.utils.book_append_sheet(out, outSheet, outName)
    resultSheets.push({ name: outName, rowCount: rows.length - 1, kind: source.kind })
  }

  const outData = XLSX.write(out, { bookType: 'xlsx', type: 'array', compression: true })
  const blob = new Blob([outData], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })

  return {
    blob,
    filename: outputFilename(inputName),
    sheets: resultSheets,
  }
}

export async function buildUggPivotWorkbook(file: File): Promise<UggPivotResult> {
  return buildUggPivotFromBuffer(await file.arrayBuffer(), file.name)
}
