"""FBA Box Contents OBZ Tool #2 — Oboz Shipment Pack List by Carton → Box Contents workbook.

Input (Oboz ``Shipment Pack List by Carton`` .xlsx / .xls):
  - A summary block with ``Cartons`` and ``Qty`` totals
  - One ``Carton  N`` row per carton carrying ``Weight: 30.00 LB`` and the
    carton size ``PIN: 24x20x16`` (length x width x height)
  - A header row ``PO`` / ``UPC/GTIN`` / ``Qty`` followed by that carton's item lines

Output (named ``{PO} Box Contents.xlsx``):
  - ``Box Contents``: Box Number (number), UPC (text), Qty (number), a bold
    ``Total`` row, and an Excel PivotTable at H1 (Sum of Qty, UPC down, Box Number across)
  - ``Dimension`` (active tab): Box Number, Weight, Length, Width, Height per carton
"""
from __future__ import annotations

import io
import math
import re
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Sequence

from openpyxl import Workbook
from openpyxl.pivot.cache import (
    CacheDefinition,
    CacheField,
    CacheSource,
    SharedItems,
    WorksheetSource,
)
from openpyxl.pivot.fields import Index, Number, Text
from openpyxl.pivot.record import Record, RecordList
from openpyxl.pivot.table import (
    DataField,
    FieldItem,
    Location,
    PivotField,
    PivotTableStyle,
    RowColField,
    RowColItem,
    TableDefinition,
)
from openpyxl.styles import Alignment, Color, Font, PatternFill
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.dimensions import ColumnDimension
from openpyxl.worksheet.page import PageMargins
from openpyxl.worksheet.worksheet import Worksheet

from app.services.fba_box_contents_obz import (
    FbaBoxContentsObzError,
    _as_int,
    _as_qty,
    _cell_text,
    _read_sheet_rows,
)

BOX_CONTENTS_SHEET = "Box Contents"
DIMENSION_SHEET = "Dimension"
DEFAULT_OUTPUT_FILENAME = "Box Contents.xlsx"
PIVOT_START_COL = 8  # column H
PIVOT_NAME = "PivotTable3"
_LINE_START_ROW = 2
_UPC_LENGTH = 12
_DEFAULT_COLUMN_WIDTH = 8.88671875

_FONT = Font(name="Calibri", size=11)
_FONT_BOLD = Font(name="Calibri", size=11, bold=True, family=2)
_THEME_FONT_BOLD = Font(
    name="Calibri", size=11, bold=True, color=Color(theme=1), family=2, scheme="minor"
)
_CENTER = Alignment(horizontal="center")
_LEFT = Alignment(horizontal="left")
YELLOW_FILL = PatternFill(
    fill_type="solid", fgColor=Color(rgb="FFFFFF00"), bgColor=Color(indexed=64)
)
_LOG_START_COL = 4  # column D

_CARTON_RE = re.compile(r"^carton\s*#?\s*(\d+)$")
_WEIGHT_RE = re.compile(r"weight\s*:?\s*(\d+(?:\.\d+)?)", re.IGNORECASE)
_SIZE_RE = re.compile(
    r"(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)", re.IGNORECASE
)


class FbaBoxContentsObz2Error(ValueError):
    """Raised for user-correctable input problems."""


@dataclass(frozen=True)
class ContentRow:
    upc: str
    box_number: int
    qty: int | float


@dataclass(frozen=True)
class CartonDimension:
    box_number: int
    weight: int | float
    length: int | float
    width: int | float
    height: int | float


@dataclass(frozen=True)
class ParsedPackList:
    shipment_id: str
    rows: tuple[ContentRow, ...]
    cartons: tuple[CartonDimension, ...]


@dataclass(frozen=True)
class FbaBoxContentsObz2Result:
    file_bytes: bytes
    filename: str
    row_count: int
    box_count: int
    upc_count: int
    total_qty: int | float
    shipment_id: str


def sanitize_download_filename(shipment_id: str | None) -> str:
    """Return ``{PO} Box Contents.xlsx``."""
    cleaned = (shipment_id or "").replace('"', "").replace("\r", "").replace("\n", "").strip()
    cleaned = re.sub(r'[<>:"/\\|?*]', "", cleaned).strip(" .")
    if not cleaned:
        return DEFAULT_OUTPUT_FILENAME
    return f"{cleaned} Box Contents.xlsx"


def _normalize_label(value: object) -> str:
    return re.sub(r"\s+", " ", _cell_text(value)).strip().lower()


def _number(text: str) -> int | float:
    value = float(text)
    if value.is_integer() and abs(value) < 2**53:
        return int(value)
    return value


def normalize_upc(value: object) -> str:
    """UPC/GTIN as Excel text. A zero-padded GTIN-13/14 is trimmed to its 12-digit UPC."""
    if isinstance(value, bool) or value is None:
        return ""
    if isinstance(value, int):
        if value < 0:
            return ""
        text = str(value)
    elif isinstance(value, float):
        if not math.isfinite(value) or value < 0 or not value.is_integer() or abs(value) >= 2**53:
            return ""
        text = str(int(value))
    else:
        text = str(value).strip()
    if not text or text.lower() == "upc/gtin":
        return ""
    if re.fullmatch(r"\d+", text):
        while len(text) > _UPC_LENGTH and text.startswith("0"):
            text = text[1:]
    return text


def _carton_number(row: Sequence[object]) -> int | None:
    """``Carton  3`` in one cell, or ``Carton`` followed by the number in a later cell."""
    for index, value in enumerate(row):
        label = _normalize_label(value)
        match = _CARTON_RE.match(label)
        if match:
            return int(match.group(1))
        if label == "carton":
            for later in row[index + 1:]:
                number = _as_int(later)
                if number is not None:
                    return number
            raise FbaBoxContentsObz2Error("A Carton row is missing its carton number.")
    return None


def _carton_dimension(row: Sequence[object], box_number: int) -> CartonDimension:
    weight: int | float | None = None
    size: tuple[int | float, int | float, int | float] | None = None
    for value in row:
        text = _cell_text(value)
        if not text:
            continue
        if weight is None:
            match = _WEIGHT_RE.search(text)
            if match:
                weight = _number(match.group(1))
                continue
        if size is None:
            match = _SIZE_RE.search(text)
            if match:
                size = (
                    _number(match.group(1)),
                    _number(match.group(2)),
                    _number(match.group(3)),
                )
    if weight is None:
        raise FbaBoxContentsObz2Error(
            f'Carton {box_number} is missing its weight (for example "Weight: 30.00 LB").'
        )
    if size is None:
        raise FbaBoxContentsObz2Error(
            f'Carton {box_number} is missing its size (for example "PIN: 24x20x16").'
        )
    return CartonDimension(box_number, weight, *size)


def _column_index(labels: dict[int, str], name: str) -> int | None:
    for index, label in labels.items():
        if label == name:
            return index
    return None


def _summary_totals(sheet_rows: list[tuple[object, ...]]) -> tuple[int | None, int | float | None]:
    """``Cartons`` / ``Qty`` from the summary block above the first carton."""
    for row_index, row in enumerate(sheet_rows):
        if _carton_number(row) is not None:
            break
        labels = {i: _normalize_label(v) for i, v in enumerate(row) if _normalize_label(v)}
        cartons_col = _column_index(labels, "cartons")
        qty_col = _column_index(labels, "qty")
        if cartons_col is None or qty_col is None:
            continue
        for below in sheet_rows[row_index + 1:]:
            if not any(cell not in (None, "") for cell in below):
                continue
            cartons = _as_int(below[cartons_col]) if cartons_col < len(below) else None
            qty = _as_qty(below[qty_col]) if qty_col < len(below) else None
            return cartons, qty
    return None, None


def parse_pack_list(content: bytes) -> ParsedPackList:
    """Read carton blocks from an Oboz Shipment Pack List by Carton."""
    try:
        sheet_rows = _read_sheet_rows(content)
    except FbaBoxContentsObzError as exc:
        raise FbaBoxContentsObz2Error(str(exc)) from exc
    if not any(any(cell is not None and cell != "" for cell in row) for row in sheet_rows):
        raise FbaBoxContentsObz2Error("The pack list has no rows.")

    upc_col: int | None = None
    qty_col: int | None = None
    po_col: int | None = None
    current_box: int | None = None
    shipment_id = ""
    rows: list[ContentRow] = []
    cartons: dict[int, CartonDimension] = {}

    for row in sheet_rows:
        box_number = _carton_number(row)
        if box_number is not None:
            if box_number < 1:
                raise FbaBoxContentsObz2Error("A Carton row has an invalid carton number.")
            if box_number not in cartons:
                cartons[box_number] = _carton_dimension(row, box_number)
            current_box = box_number
            continue

        labels = {i: _normalize_label(v) for i, v in enumerate(row) if _normalize_label(v)}
        if "upc/gtin" in labels.values() and "qty" in labels.values():
            upc_col = _column_index(labels, "upc/gtin")
            qty_col = _column_index(labels, "qty")
            po_col = _column_index(labels, "po")
            continue

        if current_box is None or upc_col is None or qty_col is None:
            continue
        if upc_col >= len(row):
            continue

        upc = normalize_upc(row[upc_col])
        if not upc:
            continue
        qty = _as_qty(row[qty_col] if qty_col < len(row) else None)
        if qty is None:
            raise FbaBoxContentsObz2Error(
                f"Item {upc} in carton {current_box} is missing a numeric Qty."
            )
        if qty < 0:
            raise FbaBoxContentsObz2Error(f"Item {upc} in carton {current_box} has a negative Qty.")
        if not shipment_id and po_col is not None and po_col < len(row):
            shipment_id = _cell_text(row[po_col])
        rows.append(ContentRow(upc=upc, box_number=current_box, qty=qty))

    if not cartons:
        raise FbaBoxContentsObz2Error(
            "No Carton rows were found. Upload an Oboz Shipment Pack List by Carton."
        )
    if not rows:
        raise FbaBoxContentsObz2Error("No item rows with a UPC/GTIN were found under any carton.")

    filled = {row.box_number for row in rows}
    empty = [box for box in cartons if box not in filled]
    if empty:
        raise FbaBoxContentsObz2Error(
            f"Carton {', '.join(str(box) for box in empty)} has no item lines."
        )

    expected_cartons, expected_qty = _summary_totals(sheet_rows)
    total_qty = sum(row.qty for row in rows)
    if expected_cartons is not None and expected_cartons != len(cartons):
        raise FbaBoxContentsObz2Error(
            f"The pack list says {expected_cartons} cartons but {len(cartons)} were found."
        )
    if expected_qty is not None and expected_qty != total_qty:
        raise FbaBoxContentsObz2Error(
            f"The pack list says Qty {expected_qty} but the carton lines add up to {total_qty}."
        )

    return ParsedPackList(
        shipment_id=shipment_id, rows=tuple(rows), cartons=tuple(cartons.values())
    )


def _put(
    sheet: Worksheet,
    row: int,
    column: int,
    value: str | int | float,
    *,
    font: Font | None = None,
    alignment: Alignment | None = None,
    fill: PatternFill | None = None,
    pivot_button: bool = False,
) -> None:
    if isinstance(value, bool):
        raise TypeError("Cell values must be text or numbers.")
    cell = sheet.cell(row=row, column=column)
    if isinstance(value, float) and value.is_integer() and abs(value) < 2**53:
        value = int(value)
    cell.value = value
    if isinstance(value, str):
        cell.data_type = "s"
    if font is not None:
        cell.font = font
    if alignment is not None:
        cell.alignment = alignment
    if fill is not None:
        cell.fill = fill
    if pivot_button:
        cell.pivotButton = True


def _set_column(
    sheet: Worksheet,
    first: int,
    last: int,
    *,
    width: float | None = None,
    best_fit: bool = False,
    font: Font | None = None,
    alignment: Alignment | None = None,
) -> None:
    letter = get_column_letter(first)
    dimension = ColumnDimension(
        sheet,
        index=letter,
        width=_DEFAULT_COLUMN_WIDTH if width is None else width,
        bestFit=best_fit,
        min=first,
        max=last,
    )
    if font is not None:
        dimension.font = font
    if alignment is not None:
        dimension.alignment = alignment
    sheet.column_dimensions[letter] = dimension


def _fit_width(values: Sequence[object], minimum: float, *, padding: float = 1.109375) -> float:
    longest = max((len(_cell_text(value)) for value in values), default=0)
    return max(minimum, longest + padding)


def _first_seen(values: Sequence[object]) -> list:
    seen: dict[object, None] = {}
    for value in values:
        seen.setdefault(value, None)
    return list(seen)


def _excel_serial_now() -> float:
    elapsed = datetime.now(timezone.utc).replace(tzinfo=None) - datetime(1899, 12, 30)
    return elapsed.total_seconds() / 86400


def _number_items(values: Sequence[int | float]) -> dict:
    return {
        "containsSemiMixedTypes": False,
        "containsString": False,
        "containsNumber": True,
        "containsInteger": all(isinstance(value, int) for value in values),
        "minValue": min(values),
        "maxValue": max(values),
    }


def _add_pivot(sheet: Worksheet, rows: Sequence[ContentRow], last_line: int) -> None:
    """Sum of Qty by UPC (rows) and Box Number (columns), sourced from A1:C{last_line}."""
    cache_boxes = _first_seen([row.box_number for row in rows])
    cache_upcs = _first_seen([row.upc for row in rows])
    box_cache_index = {box: pos for pos, box in enumerate(cache_boxes)}
    upc_cache_index = {upc: pos for pos, upc in enumerate(cache_upcs)}
    sorted_boxes = sorted(cache_boxes)
    sorted_upcs = sorted(cache_upcs)
    qtys = [row.qty for row in rows]

    cache = CacheDefinition(
        refreshedBy="MSW Overwatch",
        refreshedDate=_excel_serial_now(),
        createdVersion=8,
        refreshedVersion=8,
        minRefreshableVersion=3,
        recordCount=len(rows),
        cacheSource=CacheSource(
            type="worksheet",
            worksheetSource=WorksheetSource(ref=f"A1:C{last_line}", sheet=BOX_CONTENTS_SHEET),
        ),
        cacheFields=[
            CacheField(
                name="Box Number",
                numFmtId=0,
                sharedItems=SharedItems(
                    _fields=[Number(v=box) for box in cache_boxes],
                    count=len(cache_boxes),
                    **_number_items(cache_boxes),
                ),
            ),
            CacheField(
                name="UPC",
                numFmtId=0,
                sharedItems=SharedItems(
                    _fields=[Text(v=upc) for upc in cache_upcs],
                    count=len(cache_upcs),
                ),
            ),
            CacheField(name="Qty", numFmtId=0, sharedItems=SharedItems(**_number_items(qtys))),
        ],
    )
    cache.records = RecordList(
        count=len(rows),
        r=[
            Record(
                _fields=[
                    Index(v=box_cache_index[row.box_number]),
                    Index(v=upc_cache_index[row.upc]),
                    Number(v=row.qty),
                ]
            )
            for row in rows
        ],
    )

    grand_total_col = PIVOT_START_COL + 1 + len(sorted_boxes)
    last_row = 2 + len(sorted_upcs) + 1
    pivot = TableDefinition(
        name=PIVOT_NAME,
        cacheId=1,
        applyNumberFormats=False,
        applyBorderFormats=False,
        applyFontFormats=False,
        applyPatternFormats=False,
        applyAlignmentFormats=False,
        applyWidthHeightFormats=True,
        dataCaption="Values",
        updatedVersion=8,
        minRefreshableVersion=3,
        useAutoFormatting=True,
        itemPrintTitles=True,
        createdVersion=8,
        indent=0,
        outline=True,
        outlineData=True,
        multipleFieldFilters=False,
        location=Location(
            ref=(
                f"{get_column_letter(PIVOT_START_COL)}1:"
                f"{get_column_letter(grand_total_col)}{last_row}"
            ),
            firstHeaderRow=1,
            firstDataRow=2,
            firstDataCol=1,
        ),
        pivotFields=[
            PivotField(
                axis="axisCol",
                showAll=False,
                items=[
                    *[FieldItem(x=box_cache_index[box]) for box in sorted_boxes],
                    FieldItem(t="default"),
                ],
            ),
            PivotField(
                axis="axisRow",
                showAll=False,
                items=[
                    *[FieldItem(x=upc_cache_index[upc]) for upc in sorted_upcs],
                    FieldItem(t="default"),
                ],
            ),
            PivotField(dataField=True, showAll=False),
        ],
        rowFields=[RowColField(x=1)],
        rowItems=[
            *[RowColItem(x=[Index(v=pos)]) for pos in range(len(sorted_upcs))],
            RowColItem(t="grand", x=[Index(v=0)]),
        ],
        colFields=[RowColField(x=0)],
        colItems=[
            *[RowColItem(x=[Index(v=pos)]) for pos in range(len(sorted_boxes))],
            RowColItem(t="grand", x=[Index(v=0)]),
        ],
        dataFields=[DataField(name="Sum of Qty", fld=2, baseField=0, baseItem=0)],
        pivotTableStyleInfo=PivotTableStyle(
            name="PivotStyleLight16",
            showRowHeaders=True,
            showColHeaders=True,
            showRowStripes=False,
            showColStripes=False,
            showLastColumn=True,
        ),
    )
    pivot.cache = cache
    sheet.add_pivot(pivot)

    # The rendered pivot body, exactly as Excel stores it alongside the definition.
    counts: dict[tuple[str, int], int | float] = {}
    for row in rows:
        key = (row.upc, row.box_number)
        counts[key] = counts.get(key, 0) + row.qty

    _put(sheet, 1, PIVOT_START_COL, "Sum of Qty", pivot_button=True)
    _put(sheet, 1, PIVOT_START_COL + 1, "Column Labels", pivot_button=True)
    _put(sheet, 2, PIVOT_START_COL, "Row Labels", pivot_button=True)
    for offset, box in enumerate(sorted_boxes):
        _put(sheet, 2, PIVOT_START_COL + 1 + offset, box)
    _put(sheet, 2, grand_total_col, "Grand Total")

    column_values: list[list[int | float]] = [[box] for box in sorted_boxes]
    column_totals: list[int | float] = [0] * len(sorted_boxes)
    grand_values: list[int | float] = []
    current_row = 3
    for upc in sorted_upcs:
        _put(sheet, current_row, PIVOT_START_COL, upc, alignment=_LEFT)
        row_total: int | float = 0
        for offset, box in enumerate(sorted_boxes):
            qty = counts.get((upc, box))
            if qty is None:
                continue
            _put(sheet, current_row, PIVOT_START_COL + 1 + offset, qty)
            column_values[offset].append(qty)
            column_totals[offset] += qty
            row_total += qty
        _put(sheet, current_row, grand_total_col, row_total)
        grand_values.append(row_total)
        current_row += 1

    _put(sheet, current_row, PIVOT_START_COL, "Grand Total", alignment=_LEFT)
    for offset, qty in enumerate(column_totals):
        _put(sheet, current_row, PIVOT_START_COL + 1 + offset, qty)
        column_values[offset].append(qty)
    grand_total = sum(column_totals)
    _put(sheet, current_row, grand_total_col, grand_total)
    grand_values.append(grand_total)

    _set_column(
        sheet,
        PIVOT_START_COL,
        PIVOT_START_COL,
        width=_fit_width(sorted_upcs, 13.109375),
        best_fit=True,
        font=_FONT,
    )
    for offset, values in enumerate(column_values):
        column = PIVOT_START_COL + 1 + offset
        # The first box column also holds the "Column Labels" header.
        width = _fit_width(values, 15.5546875, padding=1.109375) if offset == 0 else (
            _fit_width(values, 2.0, padding=1.0)
        )
        _set_column(sheet, column, column, width=width, best_fit=True, font=_FONT)
    _set_column(
        sheet,
        grand_total_col,
        grand_total_col,
        width=_fit_width(grand_values, 10.77734375),
        best_fit=True,
        font=_FONT,
    )
    _set_column(sheet, grand_total_col + 1, 16384, font=_FONT)


def _write_adjustment_log(
    sheet: Worksheet, shipment_id: str, adjustments: Sequence[ContentRow]
) -> None:
    """Yellow D:F log of every unit the manifest compare added (+) or removed (-)."""
    for column, header in enumerate((shipment_id, "Box #", "Qty"), start=_LOG_START_COL):
        _put(sheet, 1, column, header, font=_FONT_BOLD, fill=YELLOW_FILL)
    for offset, item in enumerate(adjustments):
        excel_row = 2 + offset
        _put(sheet, excel_row, _LOG_START_COL, item.upc, font=_FONT, fill=YELLOW_FILL)
        _put(sheet, excel_row, _LOG_START_COL + 1, item.box_number, font=_FONT, fill=YELLOW_FILL)
        _put(sheet, excel_row, _LOG_START_COL + 2, item.qty, font=_FONT, fill=YELLOW_FILL)


def _write_box_contents(
    sheet: Worksheet,
    rows: Sequence[ContentRow],
    *,
    highlighted: frozenset[int] = frozenset(),
    show_total: bool = True,
    shipment_id: str = "",
    adjustments: Sequence[ContentRow] = (),
) -> int | float:
    """``highlighted`` holds indexes into ``rows`` whose A:C cells are filled yellow."""
    sheet.sheet_format.defaultRowHeight = 14.4
    for column, header in enumerate(("Box Number", "UPC", "Qty"), start=1):
        _put(sheet, 1, column, header, font=_FONT_BOLD, alignment=_CENTER)

    total_qty: int | float = 0
    for offset, row in enumerate(rows):
        excel_row = _LINE_START_ROW + offset
        fill = YELLOW_FILL if offset in highlighted else None
        _put(sheet, excel_row, 1, row.box_number, font=_FONT, alignment=_CENTER, fill=fill)
        _put(sheet, excel_row, 2, row.upc, font=_FONT, alignment=_CENTER, fill=fill)
        _put(sheet, excel_row, 3, row.qty, font=_FONT, alignment=_CENTER, fill=fill)
        total_qty += row.qty

    last_line = _LINE_START_ROW + len(rows) - 1
    if show_total:
        total_row = last_line + 1
        _put(sheet, total_row, 2, "Total", font=_FONT_BOLD, alignment=_CENTER)
        _put(sheet, total_row, 3, total_qty, font=_FONT_BOLD, alignment=_CENTER)

    _set_column(sheet, 1, 1, width=16.44140625, best_fit=True, font=_FONT, alignment=_CENTER)
    _set_column(
        sheet,
        2,
        2,
        width=_fit_width([row.upc for row in rows], 26.44140625),
        best_fit=True,
        font=_FONT,
        alignment=_CENTER,
    )
    _set_column(sheet, 3, 3, font=_FONT, alignment=_CENTER)
    if adjustments:
        _write_adjustment_log(sheet, shipment_id, adjustments)
        log_values = [shipment_id, *(item.upc for item in adjustments)]
        _set_column(
            sheet,
            _LOG_START_COL,
            _LOG_START_COL,
            width=_fit_width(log_values, 13.44140625, padding=1.44140625),
            best_fit=True,
            font=_FONT,
        )
        _set_column(sheet, _LOG_START_COL + 1, PIVOT_START_COL - 1, font=_FONT)
    else:
        _set_column(sheet, 4, PIVOT_START_COL - 1, font=_FONT)
    _add_pivot(sheet, rows, last_line)
    return total_qty


def _write_dimension(sheet: Worksheet, cartons: Sequence[CartonDimension]) -> None:
    sheet.sheet_format.defaultRowHeight = 14.4
    headers = ("Box Number", "Weight", "Length", "Width", "Height")
    for column, header in enumerate(headers, start=1):
        _put(sheet, 1, column, header, font=_THEME_FONT_BOLD, alignment=_CENTER)
    for offset, carton in enumerate(cartons):
        values = (carton.box_number, carton.weight, carton.length, carton.width, carton.height)
        for column, value in enumerate(values, start=1):
            _put(sheet, 2 + offset, column, value, alignment=_CENTER)

    _set_column(sheet, 1, 1, width=12.6640625, best_fit=True, alignment=_CENTER)
    _set_column(sheet, 2, 2, width=12.6640625, alignment=_CENTER)
    _set_column(sheet, 3, 5, alignment=_CENTER)


def build_output_workbook(
    parsed: ParsedPackList,
    *,
    highlighted: frozenset[int] = frozenset(),
    show_total: bool = True,
    adjustments: Sequence[ContentRow] = (),
    open_on_box_contents: bool = False,
) -> bytes:
    workbook = Workbook()
    contents = workbook.active
    contents.title = BOX_CONTENTS_SHEET
    _write_box_contents(
        contents,
        parsed.rows,
        highlighted=highlighted,
        show_total=show_total,
        shipment_id=parsed.shipment_id,
        adjustments=adjustments,
    )
    dimension = workbook.create_sheet(DIMENSION_SHEET)
    _write_dimension(dimension, parsed.cartons)

    for sheet in (contents, dimension):
        sheet.page_margins = PageMargins(
            left=0.7, right=0.7, top=0.75, bottom=0.75, header=0.3, footer=0.3
        )
    contents.sheet_view.tabSelected = open_on_box_contents
    dimension.sheet_view.tabSelected = not open_on_box_contents
    workbook.active = 0 if open_on_box_contents else 1
    output = io.BytesIO()
    workbook.save(output)
    return output.getvalue()


def generate_fba_box_contents_obz2(
    content: bytes,
    filename: str | None = None,
) -> FbaBoxContentsObz2Result:
    _ = filename
    parsed = parse_pack_list(content)
    file_bytes = build_output_workbook(parsed)
    total_qty: int | float = 0
    for row in parsed.rows:
        total_qty += row.qty
    return FbaBoxContentsObz2Result(
        file_bytes=file_bytes,
        filename=sanitize_download_filename(parsed.shipment_id),
        row_count=len(parsed.rows),
        box_count=len(parsed.cartons),
        upc_count=len({row.upc for row in parsed.rows}),
        total_qty=total_qty,
        shipment_id=parsed.shipment_id,
    )
