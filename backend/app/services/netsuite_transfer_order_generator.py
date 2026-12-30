"""Pack List and Manifest Generator — packing sheet → NetSuite Transfer Order workbook.

Input columns (header row, case-insensitive):
  UPC Code | Vendor | Opt/Plc | Needs Labels? | Employee |
  Qty  Per Box(Netsuite) | Total QTY(Manifest) | Pack Group # | Amazon Link

Rules:
  - Pack Group # is forward-filled down contiguous rows.
  - Opt/Plc is forward-filled when a later row leaves it blank.
  - Rows split by Vendor + Opt/Plc + Pack Group #.
  - Box count for a group is Total QTY(Manifest) / Qty Per Box(Netsuite).
    Every SKU in the group must share that same box count.
  - Each box becomes one transfer order. QTY on the order is Qty Per Box.
  - Duplicate UPCs within a group keep first-seen order; Qty Per Box and
    Total QTY are summed before the box count is computed.
  - OPT orders alternate yellow / white fill. PLC orders use the sample's
    unfilled Arial 8 item rows and fill-down formulas after the first line.
  - Order # / MEMO:
      ``{Vendor} {Opt/Plc} {Pack Group} [{box} OF {boxes} ]{M.D.YY}[ {Needs Labels?}]``
    The ``N OF M`` segment is included only when the group has more than one box.
  - Output filename: ``NETSUITE TRANSFER ORDER OUTPUT.xlsx``
  - Tabs: ``TRANSFER ORDER IMPORT``, ``Sheet1``
"""
from __future__ import annotations

import io
import re
from dataclasses import dataclass
from datetime import date, datetime
from pathlib import Path
from typing import BinaryIO, Sequence

from openpyxl import load_workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.workbook.workbook import Workbook
from openpyxl.worksheet.worksheet import Worksheet

from app.services.pack_list_manifest_generator import (
    format_manifest_date,
    normalize_opt_plc,
)

BACKEND_ROOT = Path(__file__).resolve().parents[2]
TEMPLATE_PATH = BACKEND_ROOT / "assets" / "netsuite_transfer_order_template.xlsx"

IMPORT_SHEET_NAME = "TRANSFER ORDER IMPORT"
LOOKUP_SHEET_NAME = "Sheet1"
OUTPUT_FILENAME = "NETSUITE TRANSFER ORDER OUTPUT.xlsx"

FROM_LOCATION = "FULFILLMENT CENTER"
TO_LOCATION = "AMAZON FBA"
DEPARTMENT = "Amazon FBA"

REQUIRED_HEADERS = {
    "upc": {"upc code", "upc", "item", "sku"},
    "vendor": {"vendor"},
    "opt_plc": {"opt/plc", "opt plc", "optplc", "opt / plc"},
    "employee": {"employee"},
    "qty_per_box": {
        "qty per box(netsuite)",
        "qty  per box(netsuite)",
        "qty per box (netsuite)",
        "qty per box",
        "qty  per box",
        "units per box",
    },
    "total_qty": {
        "total qty(manifest)",
        "total qty (manifest)",
        "total qty",
        "total quantity",
    },
    "pack_group": {"pack group #", "pack group", "pack group number", "pg", "packgroup"},
}

OPTIONAL_HEADERS = {
    "needs_labels": {"needs labels?", "needs labels"},
    "amazon_link": {"amazon link", "amazon shipment status"},
}

_MAX_UPLOAD_BYTES = 15 * 1024 * 1024
_THIN = Side(style="thin", color="FFD0D0D0")
_BORDER = Border(left=_THIN, right=_THIN, top=_THIN, bottom=_THIN)
_NO_BORDER = Border()
_YELLOW = PatternFill(fill_type="solid", fgColor="FFFFFF00")
_WHITE = PatternFill(fill_type="solid", fgColor="FFFFFFFF")
_NO_FILL = PatternFill()
_OPT_FONT = Font(name="Calibri", size=11)
_PLC_FONT = Font(name="Calibri", size=11)
_PLC_ITEM_FONT = Font(name="Arial", size=8)
_ALIGN_VCENTER = Alignment(vertical="center")
_ALIGN_CENTER = Alignment(horizontal="center", vertical="center")
_ALIGN_NONE = Alignment()
_DATE_FORMAT = "mm/dd/yyyy"


class NetsuiteTransferOrderError(ValueError):
    """Raised for user-correctable input problems."""


@dataclass(frozen=True)
class TransferOrderRow:
    upc: str
    vendor: str
    opt_plc: str
    needs_labels: str
    employee: str
    qty_per_box: int
    total_qty: int
    pack_group: int | None
    amazon_link: str
    excel_row: int


@dataclass(frozen=True)
class TransferOrderItem:
    upc: str
    qty_per_box: int
    total_qty: int
    amazon_link: str


@dataclass(frozen=True)
class TransferOrderGroup:
    vendor: str
    opt_plc: str
    pack_group: int
    needs_labels: str
    employee: str
    box_count: int
    items: list[TransferOrderItem]


@dataclass(frozen=True)
class TransferOrderBuildResult:
    workbook_bytes: bytes
    filename: str
    order_count: int
    row_count: int
    sku_count: int
    primary_vendor: str


def _normalize_header(value: object) -> str:
    text = str(value or "").strip().lower()
    return re.sub(r"\s+", " ", text)


def _find_column_map(headers: Sequence[object]) -> dict[str, int]:
    normalized = [_normalize_header(h) for h in headers]
    col_map: dict[str, int] = {}
    for key, aliases in {**REQUIRED_HEADERS, **OPTIONAL_HEADERS}.items():
        for idx, header in enumerate(normalized):
            if header in aliases:
                col_map[key] = idx
                break

    missing = [k for k in REQUIRED_HEADERS if k not in col_map]
    if missing:
        pretty = {
            "upc": "UPC Code",
            "vendor": "Vendor",
            "opt_plc": "Opt/Plc",
            "employee": "Employee",
            "qty_per_box": "Qty Per Box(Netsuite)",
            "total_qty": "Total QTY(Manifest)",
            "pack_group": "Pack Group #",
        }
        labels = ", ".join(pretty[m] for m in missing)
        raise NetsuiteTransferOrderError(
            f"Missing required column(s): {labels}. "
            "Expected headers like UPC Code, Vendor, Opt/Plc, Employee, "
            "Qty Per Box(Netsuite), Total QTY(Manifest), Pack Group #."
        )
    return col_map


def _cell(values: Sequence[object], index: int | None) -> object:
    if index is None or index >= len(values):
        return None
    return values[index]


def _upc_text(upc_raw: object) -> str:
    if isinstance(upc_raw, float) and upc_raw.is_integer():
        return str(int(upc_raw))
    if isinstance(upc_raw, int):
        return str(upc_raw)
    return str(upc_raw).strip()


def _parse_positive_int(value: object, row_number: int, label: str) -> int:
    if value is None or value == "":
        raise NetsuiteTransferOrderError(f"Row {row_number}: {label} is required.")
    if isinstance(value, bool):
        raise NetsuiteTransferOrderError(f"Row {row_number}: {label} must be a whole number.")
    if isinstance(value, int):
        qty = value
    elif isinstance(value, float):
        if not value.is_integer():
            raise NetsuiteTransferOrderError(f"Row {row_number}: {label} must be a whole number.")
        qty = int(value)
    else:
        text = str(value).strip().replace(",", "")
        if not re.fullmatch(r"-?\d+", text):
            raise NetsuiteTransferOrderError(f"Row {row_number}: {label} must be a whole number.")
        qty = int(text)
    if qty < 1:
        raise NetsuiteTransferOrderError(f"Row {row_number}: {label} must be 1 or greater.")
    return qty


def _parse_pack_group(value: object, row_number: int) -> int | None:
    if value is None or value == "":
        return None
    return _parse_positive_int(value, row_number, "Pack Group #")


def _collapse_ws(value: object) -> str:
    return re.sub(r"\s+", " ", str(value or "").strip())


def parse_transfer_order_rows(file_obj: BinaryIO | bytes) -> list[TransferOrderRow]:
    raw = file_obj if isinstance(file_obj, (bytes, bytearray)) else file_obj.read()
    if not raw:
        raise NetsuiteTransferOrderError("Uploaded file is empty.")
    if len(raw) > _MAX_UPLOAD_BYTES:
        raise NetsuiteTransferOrderError("File is too large (max 15 MB).")

    try:
        wb = load_workbook(io.BytesIO(raw), data_only=True, read_only=True)
    except Exception as exc:  # noqa: BLE001 - surface as user error
        raise NetsuiteTransferOrderError(
            "Could not read the Excel file. Upload a valid .xlsx workbook."
        ) from exc

    try:
        ws = wb.active
        rows_iter = ws.iter_rows(values_only=True)
        try:
            header_row = next(rows_iter)
        except StopIteration as exc:
            raise NetsuiteTransferOrderError("The workbook has no header row.") from exc

        col_map = _find_column_map(header_row)
        parsed: list[TransferOrderRow] = []
        last_opt_plc = ""
        last_labels = ""
        last_employee = ""
        last_link = ""
        for offset, values in enumerate(rows_iter, start=2):
            if values is None:
                continue
            upc_raw = _cell(values, col_map["upc"])
            vendor_raw = _cell(values, col_map["vendor"])
            opt_raw = _cell(values, col_map["opt_plc"])
            labels_raw = _cell(values, col_map.get("needs_labels"))
            emp_raw = _cell(values, col_map["employee"])
            qpb_raw = _cell(values, col_map["qty_per_box"])
            qty_raw = _cell(values, col_map["total_qty"])
            pg_raw = _cell(values, col_map["pack_group"])
            link_raw = _cell(values, col_map.get("amazon_link"))

            empty_upc = upc_raw is None or str(upc_raw).strip() == ""
            empty_vendor = vendor_raw is None or str(vendor_raw).strip() == ""
            empty_qty = qty_raw is None or qty_raw == ""
            empty_qpb = qpb_raw is None or qpb_raw == ""
            empty_opt = opt_raw is None or str(opt_raw).strip() == ""
            empty_pg = pg_raw is None or str(pg_raw).strip() == ""
            empty_emp = emp_raw is None or str(emp_raw).strip() == ""
            if empty_upc and empty_vendor and empty_qty and empty_qpb and empty_opt and empty_pg and empty_emp:
                continue
            if empty_upc:
                raise NetsuiteTransferOrderError(f"Row {offset}: UPC Code is required.")

            vendor = str(vendor_raw or "").strip()
            if not vendor:
                raise NetsuiteTransferOrderError(f"Row {offset}: Vendor is required.")

            opt_plc = normalize_opt_plc(opt_raw) or last_opt_plc
            if not opt_plc:
                raise NetsuiteTransferOrderError(f"Row {offset}: Opt/Plc is required.")
            last_opt_plc = opt_plc

            labels = _collapse_ws(labels_raw) or last_labels
            last_labels = labels
            employee = _collapse_ws(emp_raw) or last_employee
            if not employee:
                raise NetsuiteTransferOrderError(f"Row {offset}: Employee is required.")
            last_employee = employee
            link = str(link_raw or "").strip() or last_link
            last_link = link

            parsed.append(
                TransferOrderRow(
                    upc=_upc_text(upc_raw),
                    vendor=vendor,
                    opt_plc=opt_plc,
                    needs_labels=labels,
                    employee=employee,
                    qty_per_box=_parse_positive_int(qpb_raw, offset, "Qty Per Box(Netsuite)"),
                    total_qty=_parse_positive_int(qty_raw, offset, "Total QTY(Manifest)"),
                    pack_group=_parse_pack_group(pg_raw, offset),
                    amazon_link=link,
                    excel_row=offset,
                )
            )
    finally:
        wb.close()

    if not parsed:
        raise NetsuiteTransferOrderError("No data rows found in the workbook.")
    return parsed


def _forward_fill_pack_groups(rows: Sequence[TransferOrderRow]) -> list[tuple[TransferOrderRow, int]]:
    filled: list[tuple[TransferOrderRow, int]] = []
    current: int | None = None
    for row in rows:
        if row.pack_group is not None:
            current = row.pack_group
        if current is None:
            raise NetsuiteTransferOrderError(
                f"Row {row.excel_row}: Pack Group # is missing. Provide a Pack Group # on the first data row."
            )
        filled.append((row, current))
    return filled


def group_transfer_order_rows(rows: Sequence[TransferOrderRow]) -> list[TransferOrderGroup]:
    filled = _forward_fill_pack_groups(rows)
    order: list[tuple[str, str, int]] = []
    sku_order: dict[tuple[str, str, int], list[str]] = {}
    items: dict[tuple[str, str, int], dict[str, TransferOrderItem]] = {}
    meta: dict[tuple[str, str, int], tuple[str, str]] = {}

    for row, pg in filled:
        key = (row.vendor, row.opt_plc, pg)
        if key not in sku_order:
            order.append(key)
            sku_order[key] = []
            items[key] = {}
            meta[key] = (row.needs_labels, row.employee)
        existing = items[key].get(row.upc)
        if existing is None:
            sku_order[key].append(row.upc)
            items[key][row.upc] = TransferOrderItem(
                upc=row.upc,
                qty_per_box=row.qty_per_box,
                total_qty=row.total_qty,
                amazon_link=row.amazon_link,
            )
        else:
            items[key][row.upc] = TransferOrderItem(
                upc=row.upc,
                qty_per_box=existing.qty_per_box + row.qty_per_box,
                total_qty=existing.total_qty + row.total_qty,
                amazon_link=existing.amazon_link or row.amazon_link,
            )

    groups: list[TransferOrderGroup] = []
    for key in order:
        vendor, opt_plc, pg = key
        group_items = [items[key][upc] for upc in sku_order[key]]
        box_counts: set[int] = set()
        for item in group_items:
            if item.total_qty % item.qty_per_box != 0:
                raise NetsuiteTransferOrderError(
                    f"{vendor} {opt_plc} {pg}: UPC {item.upc} Total QTY(Manifest) "
                    f"({item.total_qty}) must divide evenly by Qty Per Box(Netsuite) ({item.qty_per_box})."
                )
            box_counts.add(item.total_qty // item.qty_per_box)
        if len(box_counts) != 1:
            raise NetsuiteTransferOrderError(
                f"{vendor} {opt_plc} {pg}: every SKU must have the same box count "
                "(Total QTY(Manifest) / Qty Per Box(Netsuite))."
            )
        labels, employee = meta[key]
        groups.append(
            TransferOrderGroup(
                vendor=vendor,
                opt_plc=opt_plc,
                pack_group=pg,
                needs_labels=labels,
                employee=employee,
                box_count=next(iter(box_counts)),
                items=group_items,
            )
        )
    return groups


def transfer_order_number(
    vendor: str,
    opt_plc: str,
    pack_group: int,
    box_index: int,
    box_count: int,
    date_stamp: str,
    needs_labels: str,
) -> str:
    parts = [vendor.strip(), opt_plc.strip(), str(pack_group)]
    if box_count > 1:
        parts.append(f"{box_index} OF {box_count}")
    parts.append(date_stamp)
    if needs_labels:
        parts.append(needs_labels)
    return " ".join(parts)


def _employee_lookup(ws: Worksheet) -> dict[str, str]:
    lookup: dict[str, str] = {}
    for row in range(1, (ws.max_row or 0) + 1):
        value = ws.cell(row, 1).value
        if not value:
            continue
        text = _collapse_ws(value)
        # Location rows occupy the top of Sheet1; employee names start after the blank row.
        if row >= 13:
            lookup[text.lower()] = str(value).strip()
    return lookup


def format_employee_name(raw: str, lookup: dict[str, str]) -> str:
    collapsed = _collapse_ws(raw)
    hit = lookup.get(collapsed.lower())
    if hit:
        return hit
    parts = collapsed.split(" ")
    if not parts:
        return collapsed
    formatted = [parts[0]]
    for part in parts[1:]:
        if not part:
            continue
        formatted.append(part[:1].upper() + part[1:].lower())
    return " ".join(formatted)


def _ensure_employee_on_lookup(ws: Worksheet, employee: str) -> None:
    target = employee.strip().lower()
    last_employee_row = 12
    for row in range(13, (ws.max_row or 12) + 1):
        value = ws.cell(row, 1).value
        if value and str(value).strip().lower() == target:
            return
        if value:
            last_employee_row = row
    ws.cell(last_employee_row + 1, 1, value=employee)


def _apply_opt_style(cell, fill: PatternFill, *, qty: bool = False, date: bool = False) -> None:
    cell.font = _OPT_FONT
    cell.fill = fill
    cell.alignment = _ALIGN_CENTER if qty else _ALIGN_VCENTER
    cell.border = _BORDER
    cell.number_format = _DATE_FORMAT if date else "General"


def _apply_plc_headerish(cell, *, date: bool = False) -> None:
    cell.font = _PLC_FONT
    cell.fill = _NO_FILL
    cell.alignment = _ALIGN_VCENTER
    cell.border = _BORDER
    cell.number_format = _DATE_FORMAT if date else "General"


def _apply_plc_plain(cell, *, item: bool = False) -> None:
    cell.font = _PLC_ITEM_FONT if item else _PLC_FONT
    cell.fill = _NO_FILL
    cell.alignment = _ALIGN_NONE
    cell.border = _NO_BORDER
    cell.number_format = "General"


def _write_opt_row(
    ws: Worksheet,
    row_idx: int,
    *,
    order_no: str,
    when: datetime,
    item: TransferOrderItem,
    employee: str,
    fill: PatternFill,
) -> None:
    values = {
        1: order_no,
        2: when,
        3: item.upc,
        4: int(item.qty_per_box),
        5: employee,
        6: FROM_LOCATION,
        7: TO_LOCATION,
        8: DEPARTMENT,
        9: order_no,
        10: None,
        11: None,
        12: item.amazon_link or None,
    }
    for col, value in values.items():
        cell = ws.cell(row=row_idx, column=col, value=value)
        _apply_opt_style(cell, fill, qty=(col == 4), date=(col == 2))


def _write_plc_row(
    ws: Worksheet,
    row_idx: int,
    *,
    order_no: str | None,
    when: datetime,
    item: TransferOrderItem,
    employee: str,
    first_in_order: bool,
) -> None:
    if first_in_order:
        ws.cell(row=row_idx, column=1, value=order_no)
        ws.cell(row=row_idx, column=9, value=order_no)
        _apply_plc_headerish(ws.cell(row=row_idx, column=1))
        _apply_plc_headerish(ws.cell(row=row_idx, column=9))
    else:
        ws.cell(row=row_idx, column=1, value=f"=A{row_idx - 1}")
        ws.cell(row=row_idx, column=9, value=f"=I{row_idx - 1}")
        _apply_plc_plain(ws.cell(row=row_idx, column=1))
        _apply_plc_plain(ws.cell(row=row_idx, column=9))

    date_cell = ws.cell(row=row_idx, column=2, value=when)
    _apply_plc_headerish(date_cell, date=True)

    item_cell = ws.cell(row=row_idx, column=3, value=item.upc)
    qty_cell = ws.cell(row=row_idx, column=4, value=int(item.qty_per_box))
    _apply_plc_plain(item_cell, item=True)
    _apply_plc_plain(qty_cell, item=True)

    for col, value in (
        (5, employee),
        (6, FROM_LOCATION),
        (7, TO_LOCATION),
        (8, DEPARTMENT),
    ):
        cell = ws.cell(row=row_idx, column=col, value=value)
        _apply_plc_headerish(cell)

    for col in (10, 11):
        cell = ws.cell(row=row_idx, column=col, value=None)
        _apply_plc_plain(cell)
    link_cell = ws.cell(row=row_idx, column=12, value=item.amazon_link or None)
    _apply_plc_plain(link_cell)


def _clear_import_rows(ws: Worksheet) -> None:
    if ws.max_row and ws.max_row > 1:
        ws.delete_rows(2, ws.max_row - 1)


def build_transfer_order_workbook(
    groups: Sequence[TransferOrderGroup],
    *,
    when: date | datetime | None = None,
    template_path: Path | None = None,
) -> tuple[bytes, int, int]:
    path = template_path or TEMPLATE_PATH
    if not path.exists():
        raise NetsuiteTransferOrderError("NetSuite Transfer Order template asset is missing on the server.")

    stamp_date = when.date() if isinstance(when, datetime) else (when or date.today())
    stamp_dt = datetime(stamp_date.year, stamp_date.month, stamp_date.day)
    date_stamp = format_manifest_date(stamp_date)

    wb: Workbook = load_workbook(path)
    try:
        if IMPORT_SHEET_NAME not in wb.sheetnames:
            raise NetsuiteTransferOrderError("Transfer Order template is missing the TRANSFER ORDER IMPORT sheet.")
        if LOOKUP_SHEET_NAME not in wb.sheetnames:
            raise NetsuiteTransferOrderError("Transfer Order template is missing the Sheet1 lookup sheet.")

        ws = wb[IMPORT_SHEET_NAME]
        lookup_ws = wb[LOOKUP_SHEET_NAME]
        lookup = _employee_lookup(lookup_ws)
        _clear_import_rows(ws)

        row_idx = 2
        order_count = 0
        opt_order_index = 0
        employees_seen: list[str] = []

        for group in groups:
            employee = format_employee_name(group.employee, lookup)
            if employee not in employees_seen:
                employees_seen.append(employee)
            use_plc = group.opt_plc.upper() == "PLC"
            for box in range(1, group.box_count + 1):
                order_count += 1
                order_no = transfer_order_number(
                    group.vendor,
                    group.opt_plc,
                    group.pack_group,
                    box,
                    group.box_count,
                    date_stamp,
                    group.needs_labels,
                )
                if not use_plc:
                    opt_order_index += 1
                    fill = _YELLOW if opt_order_index % 2 == 1 else _WHITE
                for item_offset, item in enumerate(group.items):
                    if use_plc:
                        _write_plc_row(
                            ws,
                            row_idx,
                            order_no=order_no,
                            when=stamp_dt,
                            item=item,
                            employee=employee,
                            first_in_order=(item_offset == 0),
                        )
                    else:
                        _write_opt_row(
                            ws,
                            row_idx,
                            order_no=order_no,
                            when=stamp_dt,
                            item=item,
                            employee=employee,
                            fill=fill,
                        )
                    row_idx += 1

        for employee in employees_seen:
            _ensure_employee_on_lookup(lookup_ws, employee)
            lookup[employee.lower()] = employee

        last_row = max(1, row_idx - 1)
        ws.auto_filter.ref = f"A1:L{last_row}"
        ws.freeze_panes = "A2"
        wb.active = ws

        buf = io.BytesIO()
        wb.save(buf)
        return buf.getvalue(), order_count, last_row - 1
    finally:
        wb.close()


def build_netsuite_transfer_order(
    file_obj: BinaryIO | bytes,
    *,
    when: date | datetime | None = None,
    template_path: Path | None = None,
) -> TransferOrderBuildResult:
    rows = parse_transfer_order_rows(file_obj)
    groups = group_transfer_order_rows(rows)
    workbook_bytes, order_count, row_count = build_transfer_order_workbook(
        groups, when=when, template_path=template_path
    )
    sku_count = sum(len(group.items) for group in groups)
    return TransferOrderBuildResult(
        workbook_bytes=workbook_bytes,
        filename=OUTPUT_FILENAME,
        order_count=order_count,
        row_count=row_count,
        sku_count=sku_count,
        primary_vendor=groups[0].vendor,
    )
