import XLSX from 'xlsx-js-style'

/**
 * UGG Pivot: FBA AGE + FBA INV workbook → FNSKU pivot sheets.
 *
 * Mirrors the Excel pivot the BC team saves by hand:
 *   - One sheet per AGE / INV source tab, named "{source} PIVOT"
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

function cellAt(sheet: XLSX.WorkSheet, row: number, col: number): XLSX.CellObject | undefined {
  return sheet[XLSX.utils.encode_cell({ r: row, c: col })] as XLSX.CellObject | undefined
}

function readRaw(cell: XLSX.CellObject | undefined): unknown {
  if (!cell || cell.t === 'z' || cell.t === 'e' || cell.v === undefined || cell.v === null) {
    return null
  }
  return cell.v
}

function headerMap(sheet: XLSX.WorkSheet): Map<string, number> {
  const map = new Map<string, number>()
  if (!sheet['!ref']) return map
  const range = XLSX.utils.decode_range(sheet['!ref'])
  for (let c = range.s.c; c <= range.e.c; c++) {
    const v = readRaw(cellAt(sheet, range.s.r, c))
    if (v === null || v === '') continue
    const key = String(v).trim()
    if (key && !map.has(key)) map.set(key, c)
  }
  return map
}

function classifySheet(headers: Map<string, number>): SheetKind | null {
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

function pivotRows(
  sheet: XLSX.WorkSheet,
  headers: Map<string, number>,
  valueCols: readonly string[],
): (string | number | null)[][] {
  const fnCol = headers.get('fnsku')
  if (fnCol === undefined) {
    throw new UggPivotError('A required sheet is missing the fnsku column.')
  }
  const valueIndexes = valueCols.map((col) => {
    const idx = headers.get(col)
    if (idx === undefined) {
      throw new UggPivotError(`A required sheet is missing the ${col} column.`)
    }
    return idx
  })

  if (!sheet['!ref']) {
    throw new UggPivotError('A required sheet is empty.')
  }
  const range = XLSX.utils.decode_range(sheet['!ref'])
  const sums = new Map<string, number[]>()
  const blankSums = Array.from({ length: valueCols.length }, () => 0)
  let blankRows = 0

  for (let r = range.s.r + 1; r <= range.e.r; r++) {
    const rawFn = readRaw(cellAt(sheet, r, fnCol))
    let key: string | null
    if (rawFn === null || rawFn === '') {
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
      const n = toNumber(readRaw(cellAt(sheet, r, valueIndexes[i])))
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

export async function buildUggPivotWorkbook(file: File): Promise<UggPivotResult> {
  const data = await file.arrayBuffer()
  const wb = XLSX.read(data, { type: 'array', cellDates: false, cellNF: false, cellStyles: false })

  const out = XLSX.utils.book_new()
  const sheets: UggPivotResult['sheets'] = []

  for (const name of wb.SheetNames) {
    const sheet = wb.Sheets[name]
    if (!sheet) continue
    const headers = headerMap(sheet)
    const kind = classifySheet(headers)
    if (!kind) continue

    const valueCols = kind === 'age' ? AGE_COLS : INV_COLS
    const rows = pivotRows(sheet, headers, valueCols)
    const outSheet = XLSX.utils.aoa_to_sheet(rows)
    const outName = `${name} PIVOT`.slice(0, 31)
    XLSX.utils.book_append_sheet(out, outSheet, outName)
    sheets.push({ name: outName, rowCount: rows.length - 1, kind })
  }

  if (sheets.length === 0) {
    throw new UggPivotError(
      'No FBA AGE or FBA INV sheets were found. Upload the FBA INV & AGE workbook.',
    )
  }

  const outData = XLSX.write(out, { bookType: 'xlsx', type: 'array', compression: true })
  const blob = new Blob([outData], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })

  return {
    blob,
    filename: outputFilename(file.name),
    sheets,
  }
}
