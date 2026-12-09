"""Bin Counter — cycle-count bins from an Inventory-by-Item-and-Bin export."""
from __future__ import annotations

import io
import logging
import re
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Dict, Iterable, List, Mapping, Optional, Sequence, Tuple
from zoneinfo import ZoneInfo

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.worksheet import Worksheet

logger = logging.getLogger(__name__)

# Exact NetSuite Inventory Adjustment import headers (Item has a leading NBSP).
ADJUSTMENT_HEADERS: Tuple[str, ...] = (
    "Received by Employee (Req)",
    "Department (Req)",
    "Memo (Req)",
    "Date (Req)",
    "\xa0Item (Req)",
    "Adjust Qty. By (Req)",
    "Est. Unit Cost",
    "bin",
    "Location (Req)",
    "Inv. Adjustment External ID",
)

DIFFERENCES_HEADERS: Tuple[str, ...] = (
    "Bin Number",
    "Item",
    "UPC Code",
    "Expected Qty",
    "Counted Qty",
    "Difference",
    "Status",
    "Location",
    "Pick Zone",
)

_REQUIRED_ALIASES = {
    "item": ("item", "item name", "item #", "item number", "sku"),
    "upc": ("upc code", "upc", "upc/ean", "barcode"),
    "bin": ("bin number", "bin #", "bin", "bin#"),
    "qty": ("quantity on hand", "qty on hand", "on hand", "qty", "quantity"),
}

_OPTIONAL_ALIASES = {
    "pick_zone": ("pick zone", "zone"),
    "location": ("location", "loc"),
    "qty_available": ("quantity available", "qty available", "available"),
}


class BinCounterError(ValueError):
    """Raised when a Bin Counter workbook or count payload cannot be processed."""


@dataclass
class InventoryLine:
    item: str
    upc: str
    bin_number: str
    pick_zone: str = ""
    location: str = ""
    qty_on_hand: int = 0
    qty_available: int = 0


@dataclass
class CountLine:
    item: str
    upc: str
    bin_number: str
    location: str = ""
    pick_zone: str = ""
    expected_qty: int = 0
    counted_qty: int = 0


@dataclass
class AdjustmentMeta:
    employee: str = ""
    department: str = "Admin"
    memo: str = ""
    external_id: str = ""
    default_location: str = "FULFILLMENT CENTER"


@dataclass
class ParseResult:
    lines: List[InventoryLine]
    bins: List[str]
    source_filename: str
    line_count: int = 0
    bin_count: int = 0

    def to_dict(self) -> Dict[str, Any]:
        return {
            "source_filename": self.source_filename,
            "line_count": self.line_count,
            "bin_count": self.bin_count,
            "bins": self.bins,
            "lines": [
                {
                    "item": line.item,
                    "upc": line.upc,
                    "bin_number": line.bin_number,
                    "pick_zone": line.pick_zone,
                    "location": line.location,
                    "qty_on_hand": line.qty_on_hand,
                    "qty_available": line.qty_available,
                }
                for line in self.lines
            ],
        }


@dataclass
class ReportResult:
    file_bytes: bytes
    filename: str
    difference_count: int = 0
    overage_count: int = 0
    shortage_count: int = 0
    adjustment_row_count: int = 0
    bins_counted: int = 0


def _norm_header(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).replace("\xa0", " ").replace("\u200b", "")
    return re.sub(r"\s+", " ", text).strip().lower()


def _cell_str(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    if isinstance(value, int):
        return str(value)
    return str(value).strip()


def _cell_int(value: Any) -> int:
    if value is None or value == "":
        return 0
    if isinstance(value, bool):
        raise BinCounterError("Quantity columns must be numeric.")
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        if not value.is_integer():
            raise BinCounterError(f"Quantity must be a whole number, got {value}.")
        return int(value)
    text = str(value).strip().replace(",", "")
    if not text:
        return 0
    try:
        number = float(text)
    except ValueError as exc:
        raise BinCounterError(f"Quantity must be numeric, got {value!r}.") from exc
    if not float(number).is_integer():
        raise BinCounterError(f"Quantity must be a whole number, got {value}.")
    return int(number)


def _map_headers(header_row: Sequence[Any]) -> Dict[str, int]:
    normalized = [_norm_header(cell) for cell in header_row]
    mapping: Dict[str, int] = {}

    for key, aliases in _REQUIRED_ALIASES.items():
        for idx, name in enumerate(normalized):
            if name in aliases:
                mapping[key] = idx
                break
        if key not in mapping:
            label = aliases[0]
            raise BinCounterError(
                f"Missing required column '{label}'. "
                "Expected an Inventory by Item and Bin export "
                "(Item, UPC Code, Bin Number, Quantity On Hand)."
            )

    for key, aliases in _OPTIONAL_ALIASES.items():
        for idx, name in enumerate(normalized):
            if name in aliases:
                mapping[key] = idx
                break

    return mapping


def parse_inventory_workbook(file_bytes: bytes, filename: str = "inventory.xlsx") -> ParseResult:
    """Parse an Inventory-by-Item-and-Bin Results workbook into structured lines."""
    if not file_bytes:
        raise BinCounterError("Uploaded file is empty.")

    try:
        wb = load_workbook(io.BytesIO(file_bytes), data_only=True, read_only=True)
    except Exception as exc:  # noqa: BLE001 — surface as user-facing parse error
        raise BinCounterError("Could not open the Excel file. Upload a valid .xlsx workbook.") from exc

    try:
        ws = wb.active
        rows = ws.iter_rows(values_only=True)
        try:
            header = next(rows)
        except StopIteration as exc:
            raise BinCounterError("Workbook has no rows.") from exc

        col = _map_headers(header)
        lines: List[InventoryLine] = []
        bins_seen: Dict[str, None] = {}

        for row_num, row in enumerate(rows, start=2):
            if row is None or all(cell is None or str(cell).strip() == "" for cell in row):
                continue

            def get(key: str) -> Any:
                idx = col.get(key)
                if idx is None or idx >= len(row):
                    return None
                return row[idx]

            item = _cell_str(get("item"))
            upc = _cell_str(get("upc"))
            bin_number = _cell_str(get("bin"))
            if not bin_number:
                raise BinCounterError(f"Row {row_num}: Bin Number is required.")
            if not item and not upc:
                raise BinCounterError(f"Row {row_num}: Item or UPC Code is required.")

            try:
                qty_on_hand = _cell_int(get("qty"))
                qty_available = _cell_int(get("qty_available")) if "qty_available" in col else qty_on_hand
            except BinCounterError as exc:
                raise BinCounterError(f"Row {row_num}: {exc}") from exc

            line = InventoryLine(
                item=item or upc,
                upc=upc,
                bin_number=bin_number,
                pick_zone=_cell_str(get("pick_zone")),
                location=_cell_str(get("location")),
                qty_on_hand=qty_on_hand,
                qty_available=qty_available,
            )
            lines.append(line)
            bins_seen.setdefault(bin_number, None)
    finally:
        wb.close()

    if not lines:
        raise BinCounterError("No inventory rows found in the workbook.")

    bins = list(bins_seen.keys())
    return ParseResult(
        lines=lines,
        bins=bins,
        source_filename=filename or "inventory.xlsx",
        line_count=len(lines),
        bin_count=len(bins),
    )


def _status_for(difference: int) -> str:
    if difference > 0:
        return "Overage"
    if difference < 0:
        return "Shortage"
    return "Match"


def _sheet_date_stamp(now: Optional[datetime] = None) -> str:
    dt = now or datetime.now(ZoneInfo("America/Chicago"))
    return f"{dt.month}.{dt.day}.{str(dt.year)[-2:]}"


def _auto_memo(now: Optional[datetime] = None) -> str:
    dt = now or datetime.now(ZoneInfo("America/Chicago"))
    return f"bin count {dt.month}.{dt.day}.{dt.year}"


def _style_header(ws: Worksheet, headers: Sequence[str], fill: PatternFill) -> None:
    bold = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
    for col_idx, header in enumerate(headers, start=1):
        cell = ws.cell(1, col_idx, header)
        cell.font = bold
        cell.fill = fill
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)


def _autosize(ws: Worksheet, headers: Sequence[str], max_width: float = 36.0) -> None:
    for col_idx, header in enumerate(headers, start=1):
        width = min(max(len(str(header)) + 2, 12), max_width)
        for row in ws.iter_rows(min_row=2, max_row=min(ws.max_row, 200), min_col=col_idx, max_col=col_idx):
            for cell in row:
                if cell.value is not None:
                    width = min(max(width, len(str(cell.value)) + 2), max_width)
        ws.column_dimensions[get_column_letter(col_idx)].width = width


def _normalize_count_lines(counts: Iterable[Dict[str, Any]]) -> List[CountLine]:
    lines: List[CountLine] = []
    for idx, raw in enumerate(counts, start=1):
        if not isinstance(raw, dict):
            raise BinCounterError(f"Count row {idx} must be an object.")
        item = _cell_str(raw.get("item"))
        upc = _cell_str(raw.get("upc"))
        bin_number = _cell_str(raw.get("bin_number") or raw.get("bin"))
        if not bin_number:
            raise BinCounterError(f"Count row {idx}: bin_number is required.")
        if not item and not upc:
            raise BinCounterError(f"Count row {idx}: item or upc is required.")
        try:
            expected = _cell_int(raw.get("expected_qty", 0))
            counted = _cell_int(raw.get("counted_qty", 0))
        except BinCounterError as exc:
            raise BinCounterError(f"Count row {idx}: {exc}") from exc
        lines.append(
            CountLine(
                item=item or upc,
                upc=upc,
                bin_number=bin_number,
                location=_cell_str(raw.get("location")),
                pick_zone=_cell_str(raw.get("pick_zone")),
                expected_qty=expected,
                counted_qty=counted,
            )
        )
    return lines


def _unit_cost_lookup_maps(
    unit_costs: Optional[Mapping[str, float]],
) -> Tuple[Dict[str, float], Dict[str, float]]:
    """Build exact + lowercase maps from Purchase Price Catalog Item → price."""
    exact: Dict[str, float] = {}
    lower: Dict[str, float] = {}
    if not unit_costs:
        return exact, lower
    for raw_key, raw_price in unit_costs.items():
        key = (raw_key or "").strip()
        if not key:
            continue
        try:
            price = float(raw_price)
        except (TypeError, ValueError):
            continue
        exact[key] = price
        lower.setdefault(key.lower(), price)
    return exact, lower


def resolve_est_unit_cost(
    item: str,
    upc: str = "",
    unit_costs: Optional[Mapping[str, float]] = None,
) -> Optional[float]:
    """Resolve Est. Unit Cost from Purchase Price Catalog.

    Lookup order (catalog Item column A → Purchase Price column B):
    1. Exact Item match
    2. Case-insensitive Item match
    3. Exact UPC match against catalog Item (common when catalog keys are barcodes)
    4. Case-insensitive UPC match
    """
    exact, lower = _unit_cost_lookup_maps(unit_costs)
    if not exact and not lower:
        return None

    for candidate in ((item or "").strip(), (upc or "").strip()):
        if not candidate:
            continue
        if candidate in exact:
            return exact[candidate]
        lowered = candidate.lower()
        if lowered in lower:
            return lower[lowered]
    return None


def build_bin_counter_report(
    counts: Sequence[Dict[str, Any]],
    meta: Optional[AdjustmentMeta] = None,
    *,
    now: Optional[datetime] = None,
    unit_costs: Optional[Mapping[str, float]] = None,
) -> ReportResult:
    """Build Differences + Adjustment workbook from completed bin counts.

    When unit_costs is provided (Purchase Price Catalog Item → price), the
    Adjustment sheet Est. Unit Cost column is filled from that lookup.
    """
    meta = meta or AdjustmentMeta()
    lines = _normalize_count_lines(counts)
    if not lines:
        raise BinCounterError("No count rows provided.")

    stamp = _sheet_date_stamp(now)
    memo = (meta.memo or "").strip() or _auto_memo(now)
    external_id = (meta.external_id or "").strip() or memo
    employee = (meta.employee or "").strip()
    department = (meta.department or "").strip() or "Admin"
    default_location = (meta.default_location or "").strip() or "FULFILLMENT CENTER"

    differences = [line for line in lines if line.counted_qty != line.expected_qty]
    overages = [line for line in differences if line.counted_qty > line.expected_qty]
    shortages = [line for line in differences if line.counted_qty < line.expected_qty]
    bins_counted = len({line.bin_number for line in lines})

    wb = Workbook()

    # --- Differences sheet ---
    ws_diff = wb.active
    ws_diff.title = "Differences"
    header_fill = PatternFill("solid", fgColor="404040")
    _style_header(ws_diff, DIFFERENCES_HEADERS, header_fill)

    over_fill = PatternFill("solid", fgColor="DCFCE7")
    short_fill = PatternFill("solid", fgColor="FEE2E2")

    for row_idx, line in enumerate(differences, start=2):
        diff = line.counted_qty - line.expected_qty
        status = _status_for(diff)
        values = [
            line.bin_number,
            line.item,
            line.upc,
            line.expected_qty,
            line.counted_qty,
            diff,
            status,
            line.location or default_location,
            line.pick_zone,
        ]
        fill = over_fill if diff > 0 else short_fill
        for col_idx, value in enumerate(values, start=1):
            cell = ws_diff.cell(row_idx, col_idx, value)
            cell.fill = fill
            if col_idx in (4, 5, 6):
                cell.alignment = Alignment(horizontal="center")

    if not differences:
        ws_diff.cell(2, 1, "No overages or shortages — all counted bins matched.")

    _autosize(ws_diff, DIFFERENCES_HEADERS)
    ws_diff.freeze_panes = "A2"
    ws_diff.auto_filter.ref = f"A1:{get_column_letter(len(DIFFERENCES_HEADERS))}{max(ws_diff.max_row, 1)}"

    # --- Adjustment sheet (NetSuite import format) ---
    ws_adj = wb.create_sheet("Adjustment")
    adj_fill = PatternFill("solid", fgColor="1F4E79")
    _style_header(ws_adj, ADJUSTMENT_HEADERS, adj_fill)

    adj_row = 2
    for line in differences:
        adjust_by = line.counted_qty - line.expected_qty
        if adjust_by == 0:
            continue
        location = line.location or default_location
        est_unit_cost = resolve_est_unit_cost(line.item, line.upc, unit_costs)
        row_values = [
            employee,
            department,
            memo,
            "=TODAY()",
            line.item,
            adjust_by,
            est_unit_cost,
            line.bin_number,
            location,
            external_id,
        ]
        for col_idx, value in enumerate(row_values, start=1):
            cell = ws_adj.cell(adj_row, col_idx, value)
            if col_idx == 6:
                cell.alignment = Alignment(horizontal="center")
        adj_row += 1

    adjustment_row_count = adj_row - 2
    _autosize(ws_adj, ADJUSTMENT_HEADERS)
    ws_adj.freeze_panes = "A2"
    if adjustment_row_count:
        ws_adj.auto_filter.ref = (
            f"A1:{get_column_letter(len(ADJUSTMENT_HEADERS))}{adjustment_row_count + 1}"
        )

    buffer = io.BytesIO()
    wb.save(buffer)
    filename = f"Bin Counter Report {stamp}.xlsx"
    return ReportResult(
        file_bytes=buffer.getvalue(),
        filename=filename,
        difference_count=len(differences),
        overage_count=len(overages),
        shortage_count=len(shortages),
        adjustment_row_count=adjustment_row_count,
        bins_counted=bins_counted,
    )


def parse_adjustment_meta(payload: Optional[Dict[str, Any]]) -> AdjustmentMeta:
    payload = payload or {}
    return AdjustmentMeta(
        employee=_cell_str(payload.get("employee")),
        department=_cell_str(payload.get("department")) or "Admin",
        memo=_cell_str(payload.get("memo")),
        external_id=_cell_str(payload.get("external_id")),
        default_location=_cell_str(payload.get("default_location") or payload.get("location"))
        or "FULFILLMENT CENTER",
    )
