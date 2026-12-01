"""OBZ Tool #2 — stamp Carton Numbers onto Amazon LTL box label PDFs.

Upload:
  * a ``Carton Numbers.xlsx`` workbook (one sheet per shipment; ``Carton#:`` + SSCC
    + Box Number), and
  * an Amazon LTL box-label PDF (one page per box, tags like ``FBA… - B3``).

Output: the same PDF with ``Carton#: <SSCC>`` drawn near the bottom of each page,
matched by box number (Excel Box Number N → page tagged BN).

Batch mode (``stamp_carton_numbers_batch``) takes any mix of workbooks, PDFs, and
``.zip`` archives of them. Each PDF is matched to the workbook tab named after its
shipment id and stamped exactly as above; several PDFs come back as one ``.zip``.
"""
from __future__ import annotations

import io
import re
import zipfile
from dataclasses import dataclass
from pathlib import PurePosixPath, PureWindowsPath

from openpyxl import load_workbook

from app.services.fba_carton_numbers import CARTON_LABEL, HEADER_BOX, HEADER_ORIGINAL

MAX_EXCEL_BYTES = 15 * 1024 * 1024
MAX_PDF_BYTES = 25 * 1024 * 1024
MAX_PAGES = 600

MAX_BATCH_FILES = 100
MAX_ARCHIVE_BYTES = 100 * 1024 * 1024
MAX_ARCHIVE_ENTRIES = 1000
MAX_EXPANDED_BYTES = 300 * 1024 * 1024
MAX_BATCH_PDFS = 200

_EXCEL_SUFFIXES = (".xls", ".xlsx", ".xlsm")
_PDF_SUFFIX = ".pdf"
_ZIP_SUFFIX = ".zip"

_STAMP_FONT = "helv"
_STAMP_SIZE = 13.0
# Baseline near the bottom of a 4.25×6 in (306×432 pt) LTL label.
_STAMP_BASELINE_FROM_BOTTOM = 68.0

_BOX_TAG_RE = re.compile(r"^(?:P(\d+)|(FBA[0-9A-Z]{9})) - B(\d+)$")
_BOX_ID_RE = re.compile(r"^(FBA[0-9A-Z]{9})U(\d{6})$")
_SSCC_RE = re.compile(r"^\d{8,}$")
_FILENAME_SHIPMENT_RE = re.compile(r"(FBA[0-9A-Z]{9})", re.IGNORECASE)


class FbaBoxContentsObz2StampCartonsError(Exception):
    """Raised for user-correctable input problems."""


@dataclass(frozen=True)
class CartonSheet:
    shipment_id: str
    boxes: dict[int, str]  # box_number -> SSCC


@dataclass(frozen=True)
class LabelPage:
    page_index: int  # 0-based
    box_number: int
    shipment_id: str | None


@dataclass(frozen=True)
class StampCartonsResult:
    pdf_bytes: bytes
    filename: str
    shipment_id: str
    box_count: int
    stamped_count: int


@dataclass(frozen=True)
class StampedLabelFile:
    source_name: str
    filename: str
    shipment_id: str
    box_count: int
    stamped_count: int


@dataclass(frozen=True)
class StampCartonsBatchResult:
    file_bytes: bytes
    filename: str
    media_type: str
    files: tuple[StampedLabelFile, ...]
    unmatched_sheets: tuple[str, ...]

    @property
    def box_count(self) -> int:
        return sum(item.box_count for item in self.files)

    @property
    def stamped_count(self) -> int:
        return sum(item.stamped_count for item in self.files)


def stamped_filename(pdf_name: str) -> str:
    stem = PurePosixPath((pdf_name or "labels").replace("\\", "/")).stem or "labels"
    stem = re.sub(r'[\\/:*?"<>|\r\n]+', "_", stem).strip() or "labels"
    stem = re.sub(r"(?i)[-_]?stamped$", "", stem).strip("_- ") or "labels"
    return f"{stem}-stamped.pdf"


def _cell_text(value: object) -> str:
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value).strip()


def parse_carton_numbers_workbook(name: str, raw: bytes) -> list[CartonSheet]:
    """Read every sheet of a Carton Numbers workbook into box→SSCC maps."""
    label = (name or "Carton Numbers.xlsx").strip() or "Carton Numbers.xlsx"
    if not raw:
        raise FbaBoxContentsObz2StampCartonsError(f'"{label}" is empty.')
    if len(raw) > MAX_EXCEL_BYTES:
        raise FbaBoxContentsObz2StampCartonsError(
            f'"{label}" is too large (max {MAX_EXCEL_BYTES // (1024 * 1024)} MB).'
        )
    lower = label.lower()
    if not (lower.endswith(".xlsx") or lower.endswith(".xlsm")):
        raise FbaBoxContentsObz2StampCartonsError(
            f'"{label}" must be a Carton Numbers .xlsx workbook.'
        )

    try:
        workbook = load_workbook(io.BytesIO(raw), read_only=True, data_only=True)
    except Exception as exc:  # noqa: BLE001 — corrupt / not xlsx
        raise FbaBoxContentsObz2StampCartonsError(
            f'"{label}" is not a valid Excel workbook.'
        ) from exc

    sheets: list[CartonSheet] = []
    try:
        for sheet in workbook.worksheets:
            boxes: dict[int, str] = {}
            for row in sheet.iter_rows(values_only=True):
                if row is None:
                    continue
                values = list(row)
                first = _cell_text(values[0] if values else None)
                first_lower = first.lower().rstrip()

                # Skip the standard header row.
                if first_lower in {HEADER_ORIGINAL.lower(), HEADER_BOX.lower(), "box number"}:
                    continue
                if first_lower in {"carton#:", "carton#", "carton:"}:
                    sscc = _cell_text(values[1] if len(values) > 1 else None)
                    box_raw = values[2] if len(values) > 2 else None
                elif first_lower.startswith("carton#"):
                    # "Carton#: 0000…" jammed into column A.
                    sscc = re.sub(r"^carton#\s*:?\s*", "", first, flags=re.IGNORECASE).strip()
                    box_raw = values[2] if len(values) > 2 else (values[1] if len(values) > 1 else None)
                else:
                    continue

                if not sscc or not _SSCC_RE.fullmatch(sscc):
                    raise FbaBoxContentsObz2StampCartonsError(
                        f'"{label}" sheet "{sheet.title}" has a Carton#: row without a valid SSCC.'
                    )
                try:
                    box_number = int(float(_cell_text(box_raw)))
                except (TypeError, ValueError) as exc:
                    raise FbaBoxContentsObz2StampCartonsError(
                        f'"{label}" sheet "{sheet.title}" has a Carton#: row without a Box Number.'
                    ) from exc
                if box_number < 1:
                    raise FbaBoxContentsObz2StampCartonsError(
                        f'"{label}" sheet "{sheet.title}" has an invalid Box Number {box_number}.'
                    )
                if box_number in boxes:
                    raise FbaBoxContentsObz2StampCartonsError(
                        f'"{label}" sheet "{sheet.title}" has duplicate Box Number {box_number}.'
                    )
                boxes[box_number] = sscc

            if not boxes:
                continue
            sheets.append(CartonSheet(shipment_id=sheet.title.strip(), boxes=boxes))
    finally:
        workbook.close()

    if not sheets:
        raise FbaBoxContentsObz2StampCartonsError(
            f'"{label}" has no Carton#: rows. Upload the Carton Numbers workbook '
            f'(columns "{HEADER_ORIGINAL}" / SSCC / "{HEADER_BOX}").'
        )
    return sheets


def _page_lines(page) -> list[str]:
    text = page.get_text("text") or ""
    return [line.strip() for line in text.splitlines() if line.strip()]


def parse_label_pages(name: str, raw: bytes) -> tuple[object, list[LabelPage]]:
    """Open the PDF and return ``(doc, pages)``. Caller must ``doc.close()``."""
    import fitz  # PyMuPDF

    label = (name or "labels.pdf").strip() or "labels.pdf"
    if not raw:
        raise FbaBoxContentsObz2StampCartonsError(f'"{label}" is empty.')
    if len(raw) > MAX_PDF_BYTES:
        raise FbaBoxContentsObz2StampCartonsError(
            f'"{label}" is too large (max {MAX_PDF_BYTES // (1024 * 1024)} MB).'
        )
    if not label.lower().endswith(".pdf"):
        raise FbaBoxContentsObz2StampCartonsError(f'"{label}" must be a .pdf box label file.')
    if raw.lstrip()[:5] != b"%PDF-":
        raise FbaBoxContentsObz2StampCartonsError(f'"{label}" is not a PDF file.')

    try:
        doc = fitz.open(stream=raw, filetype="pdf")
    except Exception as exc:  # noqa: BLE001
        raise FbaBoxContentsObz2StampCartonsError(f'"{label}" could not be opened as a PDF.') from exc

    if doc.page_count == 0:
        doc.close()
        raise FbaBoxContentsObz2StampCartonsError(f'"{label}" has no pages.')
    if doc.page_count > MAX_PAGES:
        count = doc.page_count
        doc.close()
        raise FbaBoxContentsObz2StampCartonsError(
            f'"{label}" has {count} pages; the limit is {MAX_PAGES}.'
        )

    pages: list[LabelPage] = []
    try:
        for index in range(doc.page_count):
            page = doc[index]
            lines = _page_lines(page)
            if any(line.lower().startswith("carton#") for line in lines):
                doc.close()
                raise FbaBoxContentsObz2StampCartonsError(
                    f'"{label}" page {index + 1} already has a Carton#: stamp. '
                    "Upload the original Amazon box labels PDF."
                )

            box_number: int | None = None
            shipment_id: str | None = None
            for line in lines:
                tag = _BOX_TAG_RE.match(line)
                if tag:
                    box_number = int(tag.group(3))
                    if tag.group(2):
                        shipment_id = tag.group(2)
                    continue
                box_id = _BOX_ID_RE.match(line)
                if box_id and shipment_id is None:
                    shipment_id = box_id.group(1)

            if box_number is None:
                doc.close()
                raise FbaBoxContentsObz2StampCartonsError(
                    f'"{label}" page {index + 1} has no box tag '
                    '(expected something like "FBA19X3R71TS - B1").'
                )
            pages.append(
                LabelPage(page_index=index, box_number=box_number, shipment_id=shipment_id)
            )
    except FbaBoxContentsObz2StampCartonsError:
        raise
    except Exception:
        doc.close()
        raise

    return doc, pages


def _pick_sheet(
    sheets: list[CartonSheet],
    pages: list[LabelPage],
    pdf_name: str,
) -> CartonSheet:
    page_shipments = {page.shipment_id for page in pages if page.shipment_id}
    file_match = _FILENAME_SHIPMENT_RE.search(_base_name(pdf_name or ""))
    file_shipment = file_match.group(1).upper() if file_match else None

    if file_shipment and page_shipments and file_shipment not in {s.upper() for s in page_shipments}:
        expected = ", ".join(sorted(page_shipments))
        raise FbaBoxContentsObz2StampCartonsError(
            f'"{pdf_name}" is named for {file_shipment}, but its labels are for {expected}. '
            "Check that the right PDF was uploaded."
        )
    if len({s.upper() for s in page_shipments}) > 1:
        raise FbaBoxContentsObz2StampCartonsError(
            f'"{pdf_name}" has labels from more than one shipment. '
            "Split it into one PDF per shipment."
        )

    if len(sheets) == 1:
        sheet = sheets[0]
        if page_shipments and sheet.shipment_id.upper() not in {s.upper() for s in page_shipments}:
            # Soft check: sheet name often is the FBA id; warn via hard error only when clearly wrong.
            if sheet.shipment_id.upper().startswith("FBA") and page_shipments:
                expected = ", ".join(sorted(page_shipments))
                raise FbaBoxContentsObz2StampCartonsError(
                    f'Carton Numbers sheet "{sheet.shipment_id}" does not match the '
                    f"shipment id on the labels ({expected})."
                )
        return sheet

    # Multiple sheets — require an exact shipment match from the PDF.
    candidates = list(page_shipments)
    if file_shipment and file_shipment not in {c.upper() for c in candidates}:
        candidates.append(file_shipment)
    if not candidates:
        raise FbaBoxContentsObz2StampCartonsError(
            f'The Carton Numbers workbook has multiple sheets, but "{pdf_name}" has no '
            "shipment id to pick one. Name the PDF with its FBA shipment id."
        )

    target = next(iter(page_shipments)).upper() if page_shipments else file_shipment
    for sheet in sheets:
        if sheet.shipment_id.upper() == target:
            return sheet
    available = ", ".join(sheet.shipment_id for sheet in sheets)
    raise FbaBoxContentsObz2StampCartonsError(
        f'No Carton Numbers sheet named "{target}". Available sheets: {available}.'
    )


def _stamp_page(page, sscc: str) -> None:
    text = f"{CARTON_LABEL} {sscc}"
    try:
        import fitz  # PyMuPDF

        width = fitz.get_text_length(text, fontname=_STAMP_FONT, fontsize=_STAMP_SIZE)
    except Exception:  # noqa: BLE001 — fall back to a rough estimate
        width = len(text) * _STAMP_SIZE * 0.5
    x = max(12.0, (page.rect.width - width) / 2.0)
    y = page.rect.height - _STAMP_BASELINE_FROM_BOTTOM
    result = page.insert_text(
        (x, y),
        text,
        fontname=_STAMP_FONT,
        fontsize=_STAMP_SIZE,
        color=(0, 0, 0),
    )
    if result < 0:
        raise FbaBoxContentsObz2StampCartonsError(
            "Could not write the Carton#: stamp onto a label page."
        )


def _stamp_pdf(
    sheets: list[CartonSheet],
    pdf_name: str,
    pdf_raw: bytes,
) -> tuple[bytes, CartonSheet, int]:
    """Stamp one PDF from the matching sheet. Returns ``(pdf_bytes, sheet, page_count)``."""
    doc, pages = parse_label_pages(pdf_name, pdf_raw)
    try:
        sheet = _pick_sheet(sheets, pages, pdf_name)

        found_boxes = [page.box_number for page in pages]
        duplicates = sorted({n for n in found_boxes if found_boxes.count(n) > 1})
        if duplicates:
            raise FbaBoxContentsObz2StampCartonsError(
                f'"{pdf_name}" has duplicate box tags: '
                + ", ".join(f"B{n}" for n in duplicates)
                + "."
            )

        missing_in_excel = sorted(n for n in found_boxes if n not in sheet.boxes)
        if missing_in_excel:
            raise FbaBoxContentsObz2StampCartonsError(
                f'Carton Numbers sheet "{sheet.shipment_id}" is missing box '
                + ", ".join(str(n) for n in missing_in_excel)
                + f' ("{pdf_name}" has {len(pages)} page{"s" if len(pages) != 1 else ""}).'
            )

        extra_in_excel = sorted(n for n in sheet.boxes if n not in set(found_boxes))
        if extra_in_excel:
            raise FbaBoxContentsObz2StampCartonsError(
                f'Carton Numbers sheet "{sheet.shipment_id}" has box '
                + ", ".join(str(n) for n in extra_in_excel)
                + " that "
                + ("is" if len(extra_in_excel) == 1 else "are")
                + f' not on "{pdf_name}".'
            )

        for page_info in pages:
            _stamp_page(doc[page_info.page_index], sheet.boxes[page_info.box_number])

        output = doc.tobytes(deflate=True, garbage=3)
    finally:
        doc.close()

    return output, sheet, len(pages)


def stamp_carton_numbers_on_labels(
    carton_name: str,
    carton_raw: bytes,
    pdf_name: str,
    pdf_raw: bytes,
) -> StampCartonsResult:
    """Match Excel box numbers to PDF B tags and stamp each page with its SSCC."""
    sheets = parse_carton_numbers_workbook(carton_name, carton_raw)
    output, sheet, page_count = _stamp_pdf(sheets, pdf_name, pdf_raw)
    return StampCartonsResult(
        pdf_bytes=output,
        filename=stamped_filename(pdf_name),
        shipment_id=sheet.shipment_id,
        box_count=page_count,
        stamped_count=page_count,
    )


# --- Batch: many PDFs + Carton Numbers workbook(s), loose or zipped -------------


def _base_name(name: str) -> str:
    cleaned = (name or "").replace("\x00", "")
    return PureWindowsPath(PurePosixPath(cleaned).name).name


def _is_junk_entry(path: str) -> bool:
    parts = [part for part in re.split(r"[\\/]+", path) if part]
    if not parts:
        return True
    if any(part == "__MACOSX" for part in parts):
        return True
    leaf = parts[-1]
    return leaf.startswith(".") or leaf.startswith("~$")


@dataclass(frozen=True)
class _UploadItem:
    label: str  # shown in messages, e.g. "Shipments.zip > FBA…-box labels.pdf"
    name: str  # bare file name used for matching and output naming
    raw: bytes


def _kind(name: str) -> str | None:
    lower = name.lower()
    if lower.endswith(_EXCEL_SUFFIXES):
        return "excel"
    if lower.endswith(_PDF_SUFFIX):
        return "pdf"
    if lower.endswith(_ZIP_SUFFIX):
        return "zip"
    return None


def _expand_zip(
    archive_name: str,
    content: bytes,
    budget: list[int],
    workbooks: list[_UploadItem],
    pdfs: list[_UploadItem],
) -> int:
    """Append the archive's workbooks / PDFs. Returns how many other entries were skipped."""
    if len(content) > MAX_ARCHIVE_BYTES:
        raise FbaBoxContentsObz2StampCartonsError(
            f'"{archive_name}" is too large (max {MAX_ARCHIVE_BYTES // (1024 * 1024)} MB per zip).'
        )
    try:
        archive = zipfile.ZipFile(io.BytesIO(content))
    except zipfile.BadZipFile as exc:
        raise FbaBoxContentsObz2StampCartonsError(
            f'"{archive_name}" is not a valid zip file.'
        ) from exc

    skipped = 0
    with archive:
        infos = archive.infolist()
        if len(infos) > MAX_ARCHIVE_ENTRIES:
            raise FbaBoxContentsObz2StampCartonsError(
                f'"{archive_name}" has too many files (max {MAX_ARCHIVE_ENTRIES}).'
            )
        for info in infos:
            if info.is_dir() or _is_junk_entry(info.filename):
                continue
            leaf = _base_name(info.filename)
            label = f"{archive_name} > {leaf}"
            kind = _kind(leaf)
            if kind == "zip":
                raise FbaBoxContentsObz2StampCartonsError(
                    f'"{label}" is a zip inside a zip. Unzip it and upload the files instead.'
                )
            if kind is None:
                skipped += 1
                continue
            limit = MAX_EXCEL_BYTES if kind == "excel" else MAX_PDF_BYTES
            if info.flag_bits & 0x1:
                raise FbaBoxContentsObz2StampCartonsError(
                    f'"{label}" is password protected. Remove the password and upload it again.'
                )
            if info.file_size > limit:
                raise FbaBoxContentsObz2StampCartonsError(
                    f'"{label}" is too large (max {limit // (1024 * 1024)} MB).'
                )
            with archive.open(info) as handle:
                raw = handle.read(limit + 1)
            if len(raw) > limit:
                raise FbaBoxContentsObz2StampCartonsError(
                    f'"{label}" is too large (max {limit // (1024 * 1024)} MB).'
                )
            budget[0] -= len(raw)
            if budget[0] < 0:
                raise FbaBoxContentsObz2StampCartonsError(
                    "The uploaded zips expand to too much data. Upload fewer files."
                )
            if not raw:
                raise FbaBoxContentsObz2StampCartonsError(f'"{label}" is empty.')
            item = _UploadItem(label=label, name=leaf, raw=raw)
            (workbooks if kind == "excel" else pdfs).append(item)
    return skipped


def _collect_uploads(
    uploads: list[tuple[str, bytes]],
) -> tuple[list[_UploadItem], list[_UploadItem]]:
    if not uploads:
        raise FbaBoxContentsObz2StampCartonsError("No files were uploaded.")
    if len(uploads) > MAX_BATCH_FILES:
        raise FbaBoxContentsObz2StampCartonsError(
            f"Upload at most {MAX_BATCH_FILES} files at a time."
        )

    budget = [MAX_EXPANDED_BYTES]
    workbooks: list[_UploadItem] = []
    pdfs: list[_UploadItem] = []
    for raw_name, raw in uploads:
        name = _base_name(raw_name) or "upload"
        if _is_junk_entry(name):
            continue
        kind = _kind(name)
        if kind is None:
            raise FbaBoxContentsObz2StampCartonsError(
                f'"{name}" is not supported. Upload the Carton Numbers .xlsx, the box label '
                ".pdf files, or a .zip of them."
            )
        if not raw:
            raise FbaBoxContentsObz2StampCartonsError(f'"{name}" is empty.')
        if kind == "zip":
            _expand_zip(name, raw, budget, workbooks, pdfs)
            continue
        item = _UploadItem(label=name, name=name, raw=raw)
        (workbooks if kind == "excel" else pdfs).append(item)

    if not workbooks:
        raise FbaBoxContentsObz2StampCartonsError(
            "No Carton Numbers workbook was found. Include the Carton Numbers .xlsx."
        )
    if not pdfs:
        raise FbaBoxContentsObz2StampCartonsError(
            "No box label PDFs were found. Include the Amazon box labels .pdf files."
        )
    if len(pdfs) > MAX_BATCH_PDFS:
        raise FbaBoxContentsObz2StampCartonsError(
            f"Upload at most {MAX_BATCH_PDFS} box label PDFs at a time."
        )
    return workbooks, pdfs


def _merge_sheets(workbooks: list[_UploadItem]) -> list[CartonSheet]:
    sheets: list[CartonSheet] = []
    owner: dict[str, str] = {}
    for workbook in workbooks:
        for sheet in parse_carton_numbers_workbook(workbook.label, workbook.raw):
            key = sheet.shipment_id.upper()
            if key in owner:
                raise FbaBoxContentsObz2StampCartonsError(
                    f'Shipment "{sheet.shipment_id}" is in both "{owner[key]}" and '
                    f'"{workbook.label}". Upload only one Carton Numbers file per shipment.'
                )
            owner[key] = workbook.label
            sheets.append(sheet)
    return sheets


def _unique_name(name: str, used: set[str]) -> str:
    if name.lower() not in used:
        used.add(name.lower())
        return name
    stem = PurePosixPath(name).stem
    suffix = PurePosixPath(name).suffix
    counter = 2
    while True:
        candidate = f"{stem} ({counter}){suffix}"
        if candidate.lower() not in used:
            used.add(candidate.lower())
            return candidate
        counter += 1


def _batch_zip_filename(uploads: list[tuple[str, bytes]]) -> str:
    zips = [_base_name(name) for name, _ in uploads if _kind(_base_name(name)) == "zip"]
    if len(zips) == 1:
        stem = PurePosixPath(zips[0]).stem
        stem = re.sub(r'[\\/:*?"<>|\r\n]+', "_", stem).strip() or "box labels"
        stem = re.sub(r"(?i)[-_]?stamped$", "", stem).strip("_- ") or "box labels"
        return f"{stem}-stamped.zip"
    return "box labels-stamped.zip"


def stamp_carton_numbers_batch(
    uploads: list[tuple[str, bytes]],
) -> StampCartonsBatchResult:
    """Stamp every uploaded box label PDF from the Carton Numbers tab for its shipment.

    ``uploads`` may mix Carton Numbers workbooks, box label PDFs, and ``.zip`` archives
    of them. All PDFs must stamp cleanly or nothing is returned. One PDF comes back as
    a PDF; several come back as a ``.zip`` of stamped PDFs.
    """
    workbooks, pdfs = _collect_uploads(uploads)
    sheets = _merge_sheets(workbooks)

    stamped: list[tuple[StampedLabelFile, bytes]] = []
    sheet_source: dict[str, str] = {}
    used_names: set[str] = set()
    for pdf in pdfs:
        output, sheet, page_count = _stamp_pdf(sheets, pdf.name, pdf.raw)
        key = sheet.shipment_id.upper()
        if key in sheet_source:
            raise FbaBoxContentsObz2StampCartonsError(
                f'"{sheet_source[key]}" and "{pdf.label}" are both labels for '
                f'{sheet.shipment_id}. Upload each shipment\'s box labels only once.'
            )
        sheet_source[key] = pdf.label
        filename = _unique_name(stamped_filename(pdf.name), used_names)
        stamped.append(
            (
                StampedLabelFile(
                    source_name=pdf.label,
                    filename=filename,
                    shipment_id=sheet.shipment_id,
                    box_count=page_count,
                    stamped_count=page_count,
                ),
                output,
            )
        )

    unmatched = tuple(
        sheet.shipment_id for sheet in sheets if sheet.shipment_id.upper() not in sheet_source
    )
    files = tuple(item for item, _ in stamped)

    if len(stamped) == 1:
        item, output = stamped[0]
        return StampCartonsBatchResult(
            file_bytes=output,
            filename=item.filename,
            media_type="application/pdf",
            files=files,
            unmatched_sheets=unmatched,
        )

    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, mode="w", compression=zipfile.ZIP_DEFLATED) as archive:
        for item, output in stamped:
            archive.writestr(item.filename, output)
    return StampCartonsBatchResult(
        file_bytes=buffer.getvalue(),
        filename=_batch_zip_filename(uploads),
        media_type="application/zip",
        files=files,
        unmatched_sheets=unmatched,
    )
