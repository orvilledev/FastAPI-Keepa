"""OBZ Tool #2 — Oboz Shipment Pack List by Carton → Carton Numbers workbook.

Input: any number of Oboz ``Shipment Pack List by Carton`` files (``.xls`` /
``.xlsx`` / ``.xlsm``), loose or inside ``.zip`` archives. Each carton block has a
``Carton  N`` cell and an ``SSCC: 00008196181768730940`` cell on the same row.

Output (``Carton Numbers.xlsx``): one sheet per shipment, named after the PO
(the FBA shipment id found on the item lines), laid out as::

    Original Carton | (blank)               | Box Number
    Carton#:        | 00008196181768730940  | 1
    Carton#:        | 00008196181768730971  | 2

The SSCC is the carton barcode and is kept as text (``@``) so all 20 digits and
leading zeros survive. The Box Number is the carton number from the pack list.
"""
from __future__ import annotations

import io
import re
from dataclasses import dataclass

from openpyxl import Workbook
from openpyxl.styles import Color, Font
from openpyxl.worksheet.dimensions import ColumnDimension
from openpyxl.worksheet.page import PageMargins

from app.services.fba_box_contents_obz import (
    FbaBoxContentsObzError,
    _cell_text,
    _normalize_label,
    _read_sheet_rows,
)
from app.services.fba_box_contents_obz2 import (
    FbaBoxContentsObz2Error,
    _carton_number,
    _summary_totals,
)
from app.services.fba_carton_numbers import (
    CARTON_LABEL,
    HEADER_BOX,
    HEADER_ORIGINAL,
    OUTPUT_FILENAME,
    FbaCartonNumbersError,
    ShipmentCartons,
    expand_uploads,
    sheet_title,
)

_SSCC_RE = re.compile(r"sscc\s*:?\s*(\d+)", re.IGNORECASE)
_SSCC_LABEL_RE = re.compile(r"^sscc\s*:?\s*$", re.IGNORECASE)
_DIGITS_RE = re.compile(r"\d+")
_HEADER_FONT = Font(
    name="Calibri", size=11, bold=True, color=Color(theme=1), family=2, scheme="minor"
)
_TEXT_FORMAT = "@"
_ORIGINAL_COLUMN_WIDTH = 13.6640625
_SSCC_COLUMN_WIDTH = 21.33203125
_DEFAULT_ROW_HEIGHT = 14.4


class FbaBoxContentsObz2CartonNumbersError(FbaCartonNumbersError):
    """Raised for user-correctable input problems."""


@dataclass(frozen=True)
class PackListCartons:
    shipment_id: str
    source_name: str
    box_numbers: tuple[int, ...]
    sscc_ids: tuple[str, ...]


@dataclass(frozen=True)
class Obz2CartonNumbersResult:
    file_bytes: bytes
    filename: str
    shipments: tuple[ShipmentCartons, ...]
    skipped_count: int

    @property
    def shipment_count(self) -> int:
        return len(self.shipments)

    @property
    def box_count(self) -> int:
        return sum(len(shipment.carton_ids) for shipment in self.shipments)


def _is_lock_file(name: str) -> bool:
    leaf = re.split(r"[\\/]+", name or "")[-1]
    return leaf.startswith("~$")


def _row_sscc(row: tuple[object, ...], label: str, box_number: int) -> str:
    for index, value in enumerate(row):
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            continue
        text = _cell_text(value)
        match = _SSCC_RE.search(text)
        if match:
            return match.group(1)
        if _SSCC_LABEL_RE.match(text):
            for later in row[index + 1:]:
                if isinstance(later, (int, float)) and not isinstance(later, bool):
                    raise FbaBoxContentsObz2CartonNumbersError(
                        f'"{label}" carton {box_number}: the SSCC is stored as a number, '
                        "so its leading zeros and digits can be lost. Export the file again "
                        "with the SSCC as text."
                    )
                digits = _cell_text(later)
                if digits and _DIGITS_RE.fullmatch(digits):
                    return digits
    raise FbaBoxContentsObz2CartonNumbersError(
        f'"{label}" carton {box_number} has no SSCC (for example "SSCC: 00008196181768730940").'
    )


def _find_shipment_id(sheet_rows: list[tuple[object, ...]], fallback: str) -> str:
    """The PO on the item lines, under the ``PO`` / ``UPC/GTIN`` header row."""
    po_col: int | None = None
    for row in sheet_rows:
        if _carton_number(row) is not None:
            continue
        labels = {i: _normalize_label(v) for i, v in enumerate(row) if _normalize_label(v)}
        if "upc/gtin" in labels.values() and "po" in labels.values():
            po_col = next(i for i, label in labels.items() if label == "po")
            continue
        if po_col is not None and po_col < len(row):
            text = _cell_text(row[po_col])
            if text:
                return text
    return fallback


def parse_pack_list_cartons(content: bytes, source_name: str) -> PackListCartons:
    """Read one pack list: its shipment id and every carton's number and SSCC, in order."""
    try:
        sheet_rows = _read_sheet_rows(content)
        found: list[tuple[int, str]] = []
        for row in sheet_rows:
            box_number = _carton_number(row)
            if box_number is None:
                continue
            if box_number < 1:
                raise FbaBoxContentsObz2CartonNumbersError(
                    f'"{source_name}" has a Carton row with an invalid carton number.'
                )
            found.append((box_number, _row_sscc(row, source_name, box_number)))
    except (FbaBoxContentsObzError, FbaBoxContentsObz2Error) as exc:
        raise FbaBoxContentsObz2CartonNumbersError(f'"{source_name}": {exc}') from exc

    if not found:
        raise FbaBoxContentsObz2CartonNumbersError(
            f'"{source_name}" has no "Carton N" rows. Upload the Oboz Shipment Pack List by Carton.'
        )
    seen: set[int] = set()
    for box_number, _ in found:
        if box_number in seen:
            raise FbaBoxContentsObz2CartonNumbersError(
                f'"{source_name}" lists Carton {box_number} more than once.'
            )
        seen.add(box_number)

    expected_cartons, _ = _summary_totals(sheet_rows)
    if expected_cartons is not None and expected_cartons != len(found):
        raise FbaBoxContentsObz2CartonNumbersError(
            f'"{source_name}": the pack list says {expected_cartons} cartons '
            f"but {len(found)} were found."
        )

    stem = re.sub(
        r"\.(xls|xlsx|xlsm)$", "", re.split(r"[\\/]+", source_name.split(" > ")[-1])[-1], flags=re.I
    )
    return PackListCartons(
        shipment_id=_find_shipment_id(sheet_rows, stem),
        source_name=source_name,
        box_numbers=tuple(box for box, _ in found),
        sscc_ids=tuple(sscc for _, sscc in found),
    )


def _column(sheet, index: int, letter: str, width: float, *, text: bool) -> None:
    dimension = ColumnDimension(sheet, index=letter, width=width, bestFit=True, min=index, max=index)
    if text:
        dimension.number_format = _TEXT_FORMAT
    sheet.column_dimensions[letter] = dimension


def build_carton_numbers_workbook(shipments: list[PackListCartons]) -> bytes:
    workbook = Workbook()
    workbook.remove(workbook.active)

    seen: dict[str, PackListCartons] = {}
    for shipment in shipments:
        title = sheet_title(shipment.shipment_id)
        key = title.lower()
        if key in seen:
            raise FbaBoxContentsObz2CartonNumbersError(
                f'Shipment {title} is in both "{seen[key].source_name}" and '
                f'"{shipment.source_name}". Upload each shipment once.'
            )
        seen[key] = shipment

        sheet = workbook.create_sheet(title)
        sheet.sheet_format.defaultRowHeight = _DEFAULT_ROW_HEIGHT
        sheet.page_margins = PageMargins(
            left=0.7, right=0.7, top=0.75, bottom=0.75, header=0.3, footer=0.3
        )
        header_original = sheet.cell(row=1, column=1, value=HEADER_ORIGINAL)
        header_original.font = _HEADER_FONT
        blank_header = sheet.cell(row=1, column=2)
        blank_header.font = _HEADER_FONT
        blank_header.number_format = _TEXT_FORMAT
        header_box = sheet.cell(row=1, column=3, value=HEADER_BOX)
        header_box.font = _HEADER_FONT

        for offset, (box_number, sscc) in enumerate(zip(shipment.box_numbers, shipment.sscc_ids)):
            row = offset + 2
            sheet.cell(row=row, column=1, value=CARTON_LABEL)
            carton = sheet.cell(row=row, column=2, value=sscc)
            carton.data_type = "s"
            carton.number_format = _TEXT_FORMAT
            sheet.cell(row=row, column=3, value=box_number)

        _column(sheet, 1, "A", _ORIGINAL_COLUMN_WIDTH, text=False)
        _column(sheet, 2, "B", _SSCC_COLUMN_WIDTH, text=True)

    first = workbook.worksheets[0]
    for sheet in workbook.worksheets:
        sheet.sheet_view.tabSelected = sheet is first
    workbook.active = 0
    output = io.BytesIO()
    workbook.save(output)
    return output.getvalue()


def generate_obz2_carton_numbers(uploads: list[tuple[str, bytes]]) -> Obz2CartonNumbersResult:
    lock_files = [item for item in uploads if _is_lock_file(item[0])]
    real_uploads = [item for item in uploads if not _is_lock_file(item[0])]
    workbooks, skipped = expand_uploads(real_uploads)
    shipments = [parse_pack_list_cartons(content, name) for name, content in workbooks]
    file_bytes = build_carton_numbers_workbook(shipments)
    return Obz2CartonNumbersResult(
        file_bytes=file_bytes,
        filename=OUTPUT_FILENAME,
        shipments=tuple(
            ShipmentCartons(
                shipment_id=item.shipment_id,
                source_name=item.source_name,
                carton_ids=item.sscc_ids,
            )
            for item in shipments
        ),
        skipped_count=skipped + len(lock_files),
    )
