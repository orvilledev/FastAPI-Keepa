/**
 * Copy selected worksheets out of an .xlsx/.xlsm package without rewriting them.
 * Kept sheet XML, styles, shared strings, drawings, and hidden rows/columns stay
 * byte-for-byte. Only the workbook index (which tabs exist) is edited.
 */

export class MasterSheetTrimmerError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MasterSheetTrimmerError'
  }
}

export type MasterSheetTabState = 'visible' | 'hidden' | 'veryHidden'

export type MasterSheetTab = {
  index: number
  name: string
  state: MasterSheetTabState
  /** Compressed size of this worksheet part, used for the size estimate. */
  zipBytes: number
}

export type MasterSheetListing = {
  tabs: MasterSheetTab[]
  /** Compressed size of workbook parts that stay even when a tab is left out. */
  sharedBytes: number
}

export type TrimmedWorkbook = {
  parts: BlobPart[]
  byteSize: number
}

export type ByteSource = {
  readonly size: number
  read(start: number, end: number): Promise<Uint8Array>
  slice(start: number, end: number): Blob
}

export type ZipEntry = {
  name: string
  nameBytes: Uint8Array
  versionMade: number
  versionNeeded: number
  flags: number
  method: number
  time: number
  date: number
  crc: number
  compSize: number
  uncompSize: number
  localOffset: number
  internalAttr: number
  externalAttr: number
  extraRest: Uint8Array
  comment: Uint8Array
}

const ZIP64_MAGIC_32 = 0xffffffff
const ZIP64_MAGIC_16 = 0xffff
const CALC_CHAIN_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/calcChain'
const WORKSHEET_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet'

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    table[n] = c >>> 0
  }
  return table
})()

function crc32(data: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < data.length; i += 1) {
    c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function dv(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

function u16(bytes: Uint8Array, offset: number): number {
  return dv(bytes).getUint16(offset, true)
}

function u32(bytes: Uint8Array, offset: number): number {
  return dv(bytes).getUint32(offset, true)
}

function u64(bytes: Uint8Array, offset: number): number {
  const view = dv(bytes)
  const lo = view.getUint32(offset, true)
  const hi = view.getUint32(offset + 4, true)
  return hi * 0x100000000 + lo
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const size = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const out = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

export function sourceFromBlob(file: Blob): ByteSource {
  return {
    size: file.size,
    async read(start, end) {
      const length = Math.max(0, end - start)
      if (length === 0) return new Uint8Array(0)
      return new Uint8Array(await file.slice(start, end).arrayBuffer())
    },
    slice(start, end) {
      return file.slice(start, end)
    },
  }
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(copy).set(bytes)
  return copy
}

export function blobPartSize(part: BlobPart): number {
  if (typeof part === 'string') return part.length
  if (part instanceof Blob) return part.size
  if (part instanceof ArrayBuffer) return part.byteLength
  return part.byteLength
}

export function decodeXml(value: string): string {
  return value.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (all, ent: string) => {
    if (ent === 'amp') return '&'
    if (ent === 'lt') return '<'
    if (ent === 'gt') return '>'
    if (ent === 'quot') return '"'
    if (ent === 'apos') return "'"
    if (ent[0] === '#') {
      const code = ent[1] === 'x' || ent[1] === 'X'
        ? Number.parseInt(ent.slice(2), 16)
        : Number.parseInt(ent.slice(1), 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : all
    }
    return all
  })
}

function encodeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export function xmlAttr(element: string, name: string): string | null {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = element.match(new RegExp(`(?:^|\\s)${escaped}="([^"]*)"`))
  return match ? decodeXml(match[1]) : null
}

export function resolveZipPath(baseDir: string, target: string): string {
  if (target.startsWith('/')) return target.replace(/^\/+/, '')
  const parts = baseDir.split('/').filter(Boolean)
  for (const segment of target.split('/')) {
    if (segment === '..') parts.pop()
    else if (segment && segment !== '.') parts.push(segment)
  }
  return parts.join('/')
}

export function sheetRelsPath(sheetPath: string): string {
  return sheetPath.replace(/\/([^/]+)$/, '/_rels/$1.rels')
}

function applyZip64(
  extra: Uint8Array,
  uncomp: number,
  comp: number,
  offset: number,
  disk: number,
): { uncomp: number; comp: number; offset: number; disk: number; extraRest: Uint8Array } {
  const rest: Uint8Array[] = []
  let cursor = 0
  while (cursor + 4 <= extra.length) {
    const id = u16(extra, cursor)
    const size = u16(extra, cursor + 2)
    const end = cursor + 4 + size
    if (end > extra.length) break
    if (id === 0x0001) {
      let pos = cursor + 4
      if (uncomp === ZIP64_MAGIC_32 && pos + 8 <= end) {
        uncomp = u64(extra, pos)
        pos += 8
      }
      if (comp === ZIP64_MAGIC_32 && pos + 8 <= end) {
        comp = u64(extra, pos)
        pos += 8
      }
      if (offset === ZIP64_MAGIC_32 && pos + 8 <= end) {
        offset = u64(extra, pos)
        pos += 8
      }
      if (disk === ZIP64_MAGIC_16 && pos + 4 <= end) {
        disk = u32(extra, pos)
      }
    } else {
      rest.push(extra.slice(cursor, end))
    }
    cursor = end
  }
  return { uncomp, comp, offset, disk, extraRest: concatBytes(rest) }
}

function zip64Extra(uncomp: number, comp: number, offset: number): Uint8Array {
  const fields: number[] = []
  const widths: number[] = []
  if (uncomp >= ZIP64_MAGIC_32) {
    fields.push(uncomp)
    widths.push(8)
  }
  if (comp >= ZIP64_MAGIC_32) {
    fields.push(comp)
    widths.push(8)
  }
  if (offset >= ZIP64_MAGIC_32) {
    fields.push(offset)
    widths.push(8)
  }
  if (fields.length === 0) return new Uint8Array(0)
  const payload = widths.reduce((sum, width) => sum + width, 0)
  const out = new Uint8Array(4 + payload)
  const view = dv(out)
  view.setUint16(0, 0x0001, true)
  view.setUint16(2, payload, true)
  let pos = 4
  fields.forEach((value, index) => {
    if (widths[index] === 8) {
      const hi = Math.floor(value / 0x100000000)
      const lo = value % 0x100000000
      view.setUint32(pos, lo, true)
      view.setUint32(pos + 4, hi, true)
      pos += 8
    }
  })
  return out
}

async function findEocd(source: ByteSource): Promise<{ offset: number; bytes: Uint8Array; index: number }> {
  const tailLen = Math.min(source.size, 22 + 0xffff + 256)
  const tail = await source.read(source.size - tailLen, source.size)
  for (let index = tail.length - 22; index >= 0; index -= 1) {
    if (tail[index] !== 0x50 || tail[index + 1] !== 0x4b || tail[index + 2] !== 0x05 || tail[index + 3] !== 0x06) {
      continue
    }
    const commentLen = u16(tail, index + 20)
    if (index + 22 + commentLen === tail.length) {
      return { offset: source.size - tailLen + index, bytes: tail, index }
    }
  }
  throw new MasterSheetTrimmerError('This file is not a valid .xlsx or .xlsm workbook.')
}

export async function readCentralDirectory(source: ByteSource): Promise<ZipEntry[]> {
  const eocd = await findEocd(source)
  const eocdBytes = eocd.bytes
  const at = eocd.index
  let entryCount = u16(eocdBytes, at + 10)
  let cdSize = u32(eocdBytes, at + 12)
  let cdOffset = u32(eocdBytes, at + 16)
  if (cdOffset === ZIP64_MAGIC_32 || cdSize === ZIP64_MAGIC_32 || entryCount === ZIP64_MAGIC_16) {
    if (eocd.index < 20) {
      throw new MasterSheetTrimmerError('This workbook uses a Zip64 directory that could not be read.')
    }
    const locator = eocd.index - 20
    if (u32(eocdBytes, locator) !== 0x07064b50) {
      throw new MasterSheetTrimmerError('This workbook uses a Zip64 directory that could not be read.')
    }
    const zip64Offset = u64(eocdBytes, locator + 8)
    const zip64 = await source.read(zip64Offset, zip64Offset + 56)
    if (u32(zip64, 0) !== 0x06064b50) {
      throw new MasterSheetTrimmerError('This workbook uses a Zip64 directory that could not be read.')
    }
    entryCount = u64(zip64, 32)
    cdSize = u64(zip64, 40)
    cdOffset = u64(zip64, 48)
  }
  if (cdOffset < 0 || cdSize < 0 || cdOffset + cdSize > source.size) {
    throw new MasterSheetTrimmerError('This workbook could not be read.')
  }
  const cd = await source.read(cdOffset, cdOffset + cdSize)
  const entries: ZipEntry[] = []
  let cursor = 0
  while (cursor + 46 <= cd.length && entries.length < entryCount) {
    if (u32(cd, cursor) !== 0x02014b50) break
    const versionMade = u16(cd, cursor + 4)
    const versionNeeded = u16(cd, cursor + 6)
    const flags = u16(cd, cursor + 8)
    const method = u16(cd, cursor + 10)
    const time = u16(cd, cursor + 12)
    const date = u16(cd, cursor + 14)
    const crc = u32(cd, cursor + 16)
    const nameLen = u16(cd, cursor + 28)
    const extraLen = u16(cd, cursor + 30)
    const commentLen = u16(cd, cursor + 32)
    const internalAttr = u16(cd, cursor + 36)
    const externalAttr = u32(cd, cursor + 38)
    const nameStart = cursor + 46
    const extraStart = nameStart + nameLen
    const commentStart = extraStart + extraLen
    const next = commentStart + commentLen
    if (next > cd.length) break
    const nameBytes = cd.slice(nameStart, extraStart)
    const extra = cd.slice(extraStart, commentStart)
    const comment = cd.slice(commentStart, next)
    const sizes = applyZip64(
      extra,
      u32(cd, cursor + 24),
      u32(cd, cursor + 20),
      u32(cd, cursor + 42),
      u16(cd, cursor + 34),
    )
    entries.push({
      name: new TextDecoder('utf-8').decode(nameBytes),
      nameBytes,
      versionMade,
      versionNeeded,
      flags,
      method,
      time,
      date,
      crc,
      compSize: sizes.comp,
      uncompSize: sizes.uncomp,
      localOffset: sizes.offset,
      internalAttr,
      externalAttr,
      extraRest: sizes.extraRest,
      comment,
    })
    cursor = next
  }
  if (entries.length === 0) {
    throw new MasterSheetTrimmerError('This file is not a valid .xlsx or .xlsm workbook.')
  }
  return entries
}

async function localDataRange(source: ByteSource, entry: ZipEntry): Promise<{ start: number; end: number }> {
  const header = await source.read(entry.localOffset, entry.localOffset + 30)
  if (header.length < 30 || u32(header, 0) !== 0x04034b50) {
    throw new MasterSheetTrimmerError(`Could not read “${entry.name}” inside the workbook.`)
  }
  const flags = u16(header, 6)
  const nameLen = u16(header, 26)
  const extraLen = u16(header, 28)
  const extra = extraLen
    ? await source.read(entry.localOffset + 30 + nameLen, entry.localOffset + 30 + nameLen + extraLen)
    : new Uint8Array(0)
  const local = applyZip64(extra, u32(header, 22), u32(header, 18), 0, 0)
  if ((flags & 0x8) === 0) {
    if (local.comp !== entry.compSize || local.uncomp !== entry.uncompSize) {
      throw new MasterSheetTrimmerError(`Could not copy “${entry.name}” without changing it.`)
    }
  }
  const dataStart = entry.localOffset + 30 + nameLen + extraLen
  let descriptor = 0
  if ((flags & 0x8) !== 0) {
    const marker = await source.read(dataStart + entry.compSize, dataStart + entry.compSize + 4)
    const hasSignature = marker.length === 4 && u32(marker, 0) === 0x08074b50
    const zip64Sizes = entry.compSize >= ZIP64_MAGIC_32 || entry.uncompSize >= ZIP64_MAGIC_32
    descriptor = (hasSignature ? 4 : 0) + (zip64Sizes ? 20 : 12)
  }
  const end = dataStart + entry.compSize + descriptor
  if (end > source.size) {
    throw new MasterSheetTrimmerError(`Could not copy “${entry.name}” without changing it.`)
  }
  return { start: entry.localOffset, end }
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([toArrayBuffer(data)]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

async function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([toArrayBuffer(data)]).stream().pipeThrough(new CompressionStream('deflate-raw'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

async function readEntryBytes(source: ByteSource, entry: ZipEntry): Promise<Uint8Array> {
  const localHeader = await source.read(entry.localOffset, entry.localOffset + 30)
  if (localHeader.length < 30 || u32(localHeader, 0) !== 0x04034b50) {
    throw new MasterSheetTrimmerError(`Could not read “${entry.name}” inside the workbook.`)
  }
  const nameLen = u16(localHeader, 26)
  const extraLen = u16(localHeader, 28)
  const dataStart = entry.localOffset + 30 + nameLen + extraLen
  const compressed = await source.read(dataStart, dataStart + entry.compSize)
  if (entry.method === 0) return compressed
  if (entry.method === 8) return inflateRaw(compressed)
  throw new MasterSheetTrimmerError('This workbook uses a compression method that cannot be trimmed safely.')
}

async function readEntryText(source: ByteSource, entry: ZipEntry): Promise<string> {
  const bytes = await readEntryBytes(source, entry)
  return new TextDecoder('utf-8').decode(bytes)
}

export function entryMap(entries: ZipEntry[]): Map<string, ZipEntry> {
  const map = new Map<string, ZipEntry>()
  for (const entry of entries) {
    if (!map.has(entry.name)) map.set(entry.name, entry)
  }
  return map
}

export type SheetRecord = {
  index: number
  name: string
  state: MasterSheetTabState
  relId: string
  tag: string
}

export function parseSheets(workbookXml: string): SheetRecord[] {
  const block = workbookXml.match(/<sheets\b[^>]*>[\s\S]*?<\/sheets>/)
  if (!block) throw new MasterSheetTrimmerError('No worksheets were found in this file.')
  const tags = block[0].match(/<sheet\b[^>]*\/>|<sheet\b[^>]*>[\s\S]*?<\/sheet>/g) || []
  if (tags.length === 0) throw new MasterSheetTrimmerError('No worksheets were found in this file.')
  return tags.map((tag, index) => {
    const name = xmlAttr(tag, 'name')
    const relId = xmlAttr(tag, 'r:id') || xmlAttr(tag, 'id')
    const stateAttr = xmlAttr(tag, 'state')
    if (!name || !relId) {
      throw new MasterSheetTrimmerError('A worksheet in this file is missing its name.')
    }
    const state: MasterSheetTabState = stateAttr === 'hidden' || stateAttr === 'veryHidden'
      ? stateAttr
      : 'visible'
    return { index, name, state, relId, tag }
  })
}

export function parseWorksheetRels(relsXml: string): Map<string, string> {
  const map = new Map<string, string>()
  const elements = relsXml.match(/<Relationship\b[^>]*\/>|<Relationship\b[^>]*>[\s\S]*?<\/Relationship>/g) || []
  for (const element of elements) {
    const type = xmlAttr(element, 'Type') || ''
    if (type !== WORKSHEET_TYPE) continue
    const id = xmlAttr(element, 'Id')
    const target = xmlAttr(element, 'Target')
    if (id && target) map.set(id, resolveZipPath('xl', target))
  }
  return map
}

function remapIndex(oldIndex: number, kept: ReadonlySet<number>): number {
  if (!kept.has(oldIndex)) return 0
  let next = 0
  for (let index = 0; index < oldIndex; index += 1) {
    if (kept.has(index)) next += 1
  }
  return next
}

function editWorkbookXml(workbookXml: string, sheets: SheetRecord[], kept: ReadonlySet<number>): string {
  const keptTags = sheets.filter((sheet) => kept.has(sheet.index)).map((sheet) => sheet.tag)
  let xml = workbookXml.replace(/<sheets\b[^>]*>[\s\S]*?<\/sheets>/, (block) => {
    const open = block.match(/^<sheets\b[^>]*>/)?.[0] || '<sheets>'
    return `${open}${keptTags.join('')}</sheets>`
  })
  xml = xml.replace(/<bookViews\b[^>]*>[\s\S]*?<\/bookViews>/, (block) => block
    .replace(/\bactiveTab="(\d+)"/g, (_, value: string) => `activeTab="${remapIndex(Number(value), kept)}"`)
    .replace(/\bfirstSheet="(\d+)"/g, (_, value: string) => `firstSheet="${remapIndex(Number(value), kept)}"`))
  xml = xml.replace(/<definedNames\b[^>]*>[\s\S]*?<\/definedNames>/, (block) => {
    const open = block.match(/^<definedNames\b[^>]*>/)?.[0] || '<definedNames>'
    const names = block.match(/<definedName\b[^>]*\/>|<definedName\b[^>]*>[\s\S]*?<\/definedName>/g) || []
    const next = names.flatMap((element) => {
      const local = element.match(/\blocalSheetId="(\d+)"/)
      if (!local) return [element]
      const oldIndex = Number(local[1])
      if (!kept.has(oldIndex)) return []
      return [element.replace(/\blocalSheetId="\d+"/, `localSheetId="${remapIndex(oldIndex, kept)}"`)]
    })
    return next.length === 0 ? '' : `${open}${next.join('')}</definedNames>`
  })
  return xml
}

function relationshipElements(xml: string): string[] {
  return xml.match(/<Relationship\b[^>]*\/>|<Relationship\b[^>]*>[\s\S]*?<\/Relationship>/g) || []
}

function internalTargets(xml: string, baseDir: string): string[] {
  const targets: string[] = []
  for (const element of relationshipElements(xml)) {
    if ((xmlAttr(element, 'TargetMode') || '') === 'External') continue
    const target = xmlAttr(element, 'Target')
    if (target) targets.push(resolveZipPath(baseDir, target))
  }
  return targets
}

function editWorkbookRels(xml: string, dropIds: ReadonlySet<string>, dropPaths: ReadonlySet<string>): string {
  return xml.replace(/<Relationship\b[^>]*\/>|<Relationship\b[^>]*>[\s\S]*?<\/Relationship>/g, (element) => {
    const id = xmlAttr(element, 'Id')
    const type = xmlAttr(element, 'Type') || ''
    const target = xmlAttr(element, 'Target')
    if (id && dropIds.has(id)) return ''
    if (type === CALC_CHAIN_TYPE) return ''
    if (target && dropPaths.has(resolveZipPath('xl', target))) return ''
    return element
  })
}

function editContentTypes(xml: string, dropPaths: ReadonlySet<string>): string {
  const dropped = new Set([...dropPaths].map((path) => `/${path.replace(/^\/+/, '')}`))
  return xml.replace(/<Override\b[^>]*\/>|<Override\b[^>]*>[\s\S]*?<\/Override>/g, (element) => {
    const part = xmlAttr(element, 'PartName')
    return part && dropped.has(part) ? '' : element
  })
}

function editAppXml(xml: string, sheetNames: string[]): string {
  const headingMatch = xml.match(/<HeadingPairs\b[^>]*>[\s\S]*?<\/HeadingPairs>/)
  const titlesMatch = xml.match(/<TitlesOfParts\b[^>]*>[\s\S]*?<\/TitlesOfParts>/)
  if (!headingMatch || !titlesMatch) return xml
  const pairs: { label: string; count: number }[] = []
  const pairRe = /<vt:lpstr>([\s\S]*?)<\/vt:lpstr><\/vt:variant><vt:variant><vt:i4>(\d+)<\/vt:i4>/g
  for (const match of headingMatch[0].matchAll(pairRe)) {
    pairs.push({ label: decodeXml(match[1]), count: Number(match[2]) })
  }
  const titleElements = titlesMatch[0].match(/<vt:lpstr>[\s\S]*?<\/vt:lpstr>/g) || []
  const expected = pairs.reduce((sum, pair) => sum + pair.count, 0)
  if (pairs.length === 0 || titleElements.length !== expected) return xml
  const rebuilt: string[] = []
  let cursor = 0
  let replaced = false
  for (const pair of pairs) {
    const slice = titleElements.slice(cursor, cursor + pair.count)
    cursor += pair.count
    if (pair.label === 'Worksheets') {
      rebuilt.push(...sheetNames.map((name) => `<vt:lpstr>${encodeXml(name)}</vt:lpstr>`))
      replaced = true
    } else {
      rebuilt.push(...slice)
    }
  }
  if (!replaced) return xml
  const titles = `<TitlesOfParts><vt:vector size="${rebuilt.length}" baseType="lpstr">${rebuilt.join('')}</vt:vector></TitlesOfParts>`
  const heading = headingMatch[0].replace(
    /(<vt:lpstr>Worksheets<\/vt:lpstr><\/vt:variant><vt:variant><vt:i4>)\d+(<\/vt:i4>)/,
    `$1${sheetNames.length}$2`,
  )
  return xml.replace(headingMatch[0], heading).replace(titlesMatch[0], titles)
}

function dosStamp(date: Date): { time: number; date: number } {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2)
  const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
  return { time, date: day }
}

async function storedEntry(name: string, text: string): Promise<{ headerAndData: Uint8Array; entry: ZipEntry }> {
  const data = new TextEncoder().encode(text)
  const compressed = await deflateRaw(data)
  const nameBytes = new TextEncoder().encode(name)
  const stamp = dosStamp(new Date())
  const crc = crc32(data)
  const header = new Uint8Array(30 + nameBytes.length)
  const view = dv(header)
  view.setUint32(0, 0x04034b50, true)
  view.setUint16(4, 20, true)
  view.setUint16(6, 0, true)
  view.setUint16(8, 8, true)
  view.setUint16(10, stamp.time, true)
  view.setUint16(12, stamp.date, true)
  view.setUint32(14, crc, true)
  view.setUint32(18, compressed.length, true)
  view.setUint32(22, data.length, true)
  view.setUint16(26, nameBytes.length, true)
  view.setUint16(28, 0, true)
  header.set(nameBytes, 30)
  return {
    headerAndData: concatBytes([header, compressed]),
    entry: {
      name,
      nameBytes,
      versionMade: 20,
      versionNeeded: 20,
      flags: 0,
      method: 8,
      time: stamp.time,
      date: stamp.date,
      crc,
      compSize: compressed.length,
      uncompSize: data.length,
      localOffset: 0,
      internalAttr: 0,
      externalAttr: 0,
      extraRest: new Uint8Array(0),
      comment: new Uint8Array(0),
    },
  }
}

function centralDirectoryRecord(entry: ZipEntry, offset: number): Uint8Array {
  const zip64 = zip64Extra(entry.uncompSize, entry.compSize, offset)
  const extra = zip64.length > 0 ? concatBytes([zip64, entry.extraRest]) : entry.extraRest
  const needs64 = zip64.length > 0
  const out = new Uint8Array(46 + entry.nameBytes.length + extra.length + entry.comment.length)
  const view = dv(out)
  view.setUint32(0, 0x02014b50, true)
  view.setUint16(4, entry.versionMade, true)
  view.setUint16(6, needs64 ? Math.max(entry.versionNeeded, 45) : entry.versionNeeded, true)
  view.setUint16(8, entry.flags, true)
  view.setUint16(10, entry.method, true)
  view.setUint16(12, entry.time, true)
  view.setUint16(14, entry.date, true)
  view.setUint32(16, entry.crc, true)
  view.setUint32(20, entry.compSize >= ZIP64_MAGIC_32 ? ZIP64_MAGIC_32 : entry.compSize, true)
  view.setUint32(24, entry.uncompSize >= ZIP64_MAGIC_32 ? ZIP64_MAGIC_32 : entry.uncompSize, true)
  view.setUint16(28, entry.nameBytes.length, true)
  view.setUint16(30, extra.length, true)
  view.setUint16(32, entry.comment.length, true)
  view.setUint16(34, 0, true)
  view.setUint16(36, entry.internalAttr, true)
  view.setUint32(38, entry.externalAttr, true)
  view.setUint32(42, offset >= ZIP64_MAGIC_32 ? ZIP64_MAGIC_32 : offset, true)
  out.set(entry.nameBytes, 46)
  out.set(extra, 46 + entry.nameBytes.length)
  out.set(entry.comment, 46 + entry.nameBytes.length + extra.length)
  return out
}

function endOfDirectory(cdOffset: number, cdSize: number, count: number, forceZip64: boolean): Uint8Array {
  const zip64 = forceZip64 || cdOffset >= ZIP64_MAGIC_32 || cdSize >= ZIP64_MAGIC_32 || count >= ZIP64_MAGIC_16
  if (!zip64) {
    const out = new Uint8Array(22)
    const view = dv(out)
    view.setUint32(0, 0x06054b50, true)
    view.setUint16(8, count, true)
    view.setUint16(10, count, true)
    view.setUint32(12, cdSize, true)
    view.setUint32(16, cdOffset, true)
    return out
  }
  const out = new Uint8Array(56 + 20 + 22)
  const view = dv(out)
  view.setUint32(0, 0x06064b50, true)
  const recordSize = 44
  view.setUint32(4, recordSize, true)
  view.setUint32(8, 0, true)
  view.setUint16(12, 45, true)
  view.setUint16(14, 45, true)
  view.setUint32(24, count, true)
  view.setUint32(28, 0, true)
  view.setUint32(32, count, true)
  view.setUint32(36, 0, true)
  const write64 = (offset: number, value: number) => {
    view.setUint32(offset, value % 0x100000000, true)
    view.setUint32(offset + 4, Math.floor(value / 0x100000000), true)
  }
  write64(40, cdSize)
  write64(48, cdOffset)
  view.setUint32(56, 0x07064b50, true)
  write64(64, cdOffset + cdSize)
  view.setUint32(72, 1, true)
  view.setUint32(76, 0x06054b50, true)
  view.setUint16(84, ZIP64_MAGIC_16, true)
  view.setUint16(86, ZIP64_MAGIC_16, true)
  view.setUint32(88, ZIP64_MAGIC_32, true)
  view.setUint32(92, ZIP64_MAGIC_32, true)
  return out
}

async function requireText(source: ByteSource, entries: Map<string, ZipEntry>, name: string): Promise<string> {
  const entry = entries.get(name)
  if (!entry) throw new MasterSheetTrimmerError('This workbook is missing its sheet index.')
  return readEntryText(source, entry)
}

export async function listMasterSheetTabs(file: Blob): Promise<MasterSheetListing> {
  if (file.size < 22) throw new MasterSheetTrimmerError('This file is empty.')
  const source = sourceFromBlob(file)
  const signature = await source.read(0, 4)
  if (signature[0] !== 0x50 || signature[1] !== 0x4b) {
    throw new MasterSheetTrimmerError('Only .xlsx and .xlsm workbooks are supported.')
  }
  const entries = await readCentralDirectory(source)
  const byName = entryMap(entries)
  const workbookXml = await requireText(source, byName, 'xl/workbook.xml')
  const relsXml = await requireText(source, byName, 'xl/_rels/workbook.xml.rels')
  const sheets = parseSheets(workbookXml)
  const rels = parseWorksheetRels(relsXml)
  let sharedBytes = 0
  const sheetPaths = new Set<string>()
  for (const sheet of sheets) {
    const path = rels.get(sheet.relId)
    if (path) sheetPaths.add(path)
    const relsPath = path ? sheetRelsPath(path) : ''
    if (relsPath && byName.has(relsPath)) sheetPaths.add(relsPath)
  }
  const sheetBytes = new Map<string, number>()
  for (const entry of entries) {
    if (sheetPaths.has(entry.name)) {
      sheetBytes.set(entry.name, (sheetBytes.get(entry.name) || 0) + entry.compSize)
    } else if (entry.name !== 'xl/calcChain.xml') {
      sharedBytes += entry.compSize
    }
  }
  const tabs = sheets.map((sheet) => {
    const path = rels.get(sheet.relId) || ''
    const relsPath = path ? sheetRelsPath(path) : ''
    const zipBytes = (sheetBytes.get(path) || 0) + (sheetBytes.get(relsPath) || 0)
    return { index: sheet.index, name: sheet.name, state: sheet.state, zipBytes }
  })
  return { tabs, sharedBytes }
}

export async function trimMasterSheetWorkbook(
  file: Blob,
  selectedIndexes: readonly number[],
): Promise<TrimmedWorkbook> {
  const source = sourceFromBlob(file)
  const entries = await readCentralDirectory(source)
  const byName = entryMap(entries)
  const workbookXml = await requireText(source, byName, 'xl/workbook.xml')
  const relsXml = await requireText(source, byName, 'xl/_rels/workbook.xml.rels')
  const contentTypes = await requireText(source, byName, '[Content_Types].xml')
  const sheets = parseSheets(workbookXml)
  const selected = [...new Set(selectedIndexes)].sort((a, b) => a - b)
  if (selected.length === 0) {
    throw new MasterSheetTrimmerError('Select at least one tab.')
  }
  if (selected.some((index) => index < 0 || index >= sheets.length)) {
    throw new MasterSheetTrimmerError('One of the selected tabs is no longer in this file.')
  }
  if (selected.length === sheets.length) {
    const whole = file.slice(0, file.size, file.type)
    return { parts: [whole], byteSize: whole.size }
  }

  const kept = new Set(selected)
  const rels = parseWorksheetRels(relsXml)
  const dropIds = new Set<string>()
  const dropPaths = new Set<string>()
  const removedSheetPaths: string[] = []
  const keptSheetPaths: string[] = []
  for (const sheet of sheets) {
    const path = rels.get(sheet.relId)
    if (!path) throw new MasterSheetTrimmerError(`Could not find the worksheet for “${sheet.name}”.`)
    if (kept.has(sheet.index)) {
      keptSheetPaths.push(path)
    } else {
      dropIds.add(sheet.relId)
      dropPaths.add(path)
      dropPaths.add(sheetRelsPath(path))
      removedSheetPaths.push(path)
    }
  }
  const calc = [...relationshipElements(relsXml)].find((element) => xmlAttr(element, 'Type') === CALC_CHAIN_TYPE)
  const calcTarget = calc ? xmlAttr(calc, 'Target') : null
  if (calcTarget) dropPaths.add(resolveZipPath('xl', calcTarget))

  const keptTargets = new Set<string>()
  const removedTargets = new Set<string>()
  for (const path of keptSheetPaths) {
    const relsEntry = byName.get(sheetRelsPath(path))
    if (!relsEntry) continue
    for (const target of internalTargets(await readEntryText(source, relsEntry), 'xl/worksheets')) {
      keptTargets.add(target)
    }
  }
  for (const path of removedSheetPaths) {
    const relsEntry = byName.get(sheetRelsPath(path))
    if (!relsEntry) continue
    for (const target of internalTargets(await readEntryText(source, relsEntry), 'xl/worksheets')) {
      removedTargets.add(target)
    }
  }
  const workbookTargets = new Set(internalTargets(relsXml, 'xl'))
  for (const target of removedTargets) {
    if (!keptTargets.has(target) && !workbookTargets.has(target)) dropPaths.add(target)
  }

  const nextWorkbook = editWorkbookXml(workbookXml, sheets, kept)
  const nextRels = editWorkbookRels(relsXml, dropIds, dropPaths)
  const nextTypes = editContentTypes(contentTypes, dropPaths)
  const keptNames = sheets.filter((sheet) => kept.has(sheet.index)).map((sheet) => sheet.name)
  const appEntry = byName.get('docProps/app.xml')
  const nextApp = appEntry ? editAppXml(await readEntryText(source, appEntry), keptNames) : null

  const replacements = new Map<string, { headerAndData: Uint8Array; entry: ZipEntry }>()
  replacements.set('xl/workbook.xml', await storedEntry('xl/workbook.xml', nextWorkbook))
  replacements.set('xl/_rels/workbook.xml.rels', await storedEntry('xl/_rels/workbook.xml.rels', nextRels))
  replacements.set('[Content_Types].xml', await storedEntry('[Content_Types].xml', nextTypes))
  if (nextApp != null) replacements.set('docProps/app.xml', await storedEntry('docProps/app.xml', nextApp))

  const parts: BlobPart[] = []
  const written: { entry: ZipEntry; offset: number }[] = []
  let offset = 0
  let forceZip64 = false
  for (const entry of entries) {
    if (dropPaths.has(entry.name)) continue
    const replacement = replacements.get(entry.name)
    if (replacement) {
      if (offset >= ZIP64_MAGIC_32 || replacement.entry.uncompSize >= ZIP64_MAGIC_32) forceZip64 = true
      parts.push(toArrayBuffer(replacement.headerAndData))
      written.push({ entry: replacement.entry, offset })
      offset += replacement.headerAndData.length
      continue
    }
    const range = await localDataRange(source, entry)
    if (
      offset >= ZIP64_MAGIC_32
      || entry.uncompSize >= ZIP64_MAGIC_32
      || entry.compSize >= ZIP64_MAGIC_32
    ) {
      forceZip64 = true
    }
    parts.push(source.slice(range.start, range.end))
    written.push({ entry, offset })
    offset += range.end - range.start
  }

  const cdParts = written.map((item) => centralDirectoryRecord(item.entry, item.offset))
  const cd = concatBytes(cdParts)
  const eocd = endOfDirectory(offset, cd.length, written.length, forceZip64)
  parts.push(toArrayBuffer(cd), toArrayBuffer(eocd))
  const byteSize = offset + cd.length + eocd.length
  return { parts, byteSize }
}
