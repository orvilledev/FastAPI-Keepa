"""Pack List and Manifest Generator — packing sheet → Amazon STA zip.

Input columns (header row, case-insensitive):
  UPC Code | Vendor | Opt/Plc | Needs Labels? | Employee |
  Qty  Per Box(Netsuite) | Total QTY(Manifest) | Pack Group # | Amazon Link

Rules:
  - Pack Group # is forward-filled down contiguous rows.
  - Opt/Plc is forward-filled when a later row leaves it blank.
  - Rows split by Vendor + Opt/Plc + Pack Group #.
  - Duplicate Merchant SKUs within a group keep first-seen order and summed qty.
  - Merchant SKU is the UPC Code value as entered (including a -FNSKU suffix).
  - Quantity is Total QTY(Manifest).
  - One STA workbook is emitted per group.
  - Filename: ``{Vendor} {Opt/Plc} {Pack Group} {M.D.YY}.xlsx``
  - Zip name: ``AMZ MANIFEST OUTPUT.zip``
  - OPT groups use Calibri 11 centered text SKUs; PLC groups use Arial 8,
    matching the sample workbooks.
"""
from __future__ import annotations

import io
import re
import zipfile
from dataclasses import dataclass
from datetime import date, datetime
from pathlib import Path
from typing import BinaryIO, Sequence

from openpyxl import load_workbook
from openpyxl.styles import Alignment, Font, numbers
from openpyxl.workbook.workbook import Workbook
from openpyxl.worksheet.worksheet import Worksheet

BACKEND_ROOT = Path(__file__).resolve().parents[2]
TEMPLATE_PATH = BACKEND_ROOT / "assets" / "amazon_sta_manifest_template.xlsx"

# Amazon STA sheet tabs use an en-dash (U+2013), not a hyphen.
TEMPLATE_SHEET_NAME = "Create workflow \u2013 template"
ZIP_FILENAME = "AMZ MANIFEST OUTPUT.zip"

REQUIRED_HEADERS = {
    "upc": {"upc code", "upc", "merchant sku", "sku", "fnsku"},
    "vendor": {"vendor"},
    "opt_plc": {"opt/plc", "opt plc", "optplc", "opt / plc"},
    "total_qty": {
        "total qty(manifest)",
        "total qty (manifest)",
        "total qty",
        "total quantity",
        "quantity",
        "qty",
    },
    "pack_group": {"pack group #", "pack group", "pack group number", "pg", "packgroup"},
}

OPTIONAL_HEADERS = {
    "needs_labels": {"needs labels?", "needs labels"},
    "employee": {"employee"},
    "qty_per_box": {
        "qty per box(netsuite)",
        "qty  per box(netsuite)",
        "qty per box (netsuite)",
        "qty per box",
        "qty  per box",
        "units per box",
    },
    "amazon_link": {"amazon link"},
}

_MAX_UPLOAD_BYTES = 15 * 1024 * 1024
_OPT_SKU_FONT = Font(name="Calibri", size=11)
_OPT_SKU_ALIGN = Alignment(horizontal="center", vertical="center")
_OPT_QTY_FONT = Font(name="Calibri", size=11)
_OPT_QTY_ALIGN = Alignment(horizontal="center", vertical="center")
_PLC_FONT = Font(name="Arial", size=8)
_INVALID_FILENAME = re.compile(r'[<>:"/\\|?*]')


class PackListManifestGeneratorError(ValueError):
    """Raised for user-correctable input problems."""


@dataclass(frozen=True)
class PackListRow:
    upc: str
    vendor: str
    opt_plc: str
    total_qty: int
    pack_group: int | None


@dataclass(frozen=True)
class PackListGroup:
    vendor: str
    opt_plc: str
    pack_group: int
    items: list[tuple[str, int]]


@dataclass(frozen=True)
class PackListManifestBuildResult:
    zip_bytes: bytes
    zip_filename: str
    file_count: int
    filenames: list[str]
    primary_vendor: str
    sku_count: int
    total_units: int


def _normalize_header(value: object) -> str:
    text = str(value or "").strip().lower()
    text = re.sub(r"\s+", " ", text)
    return text


def _find_column_map(headers: Sequence[object]) -> dict[str, int]:
    normalized = [_normalize_header(h) for h in headers]
    col_map: dict[str, int] = {}

    for key, aliases in {**REQUIRED_HEADERS, **OPTIONAL_HEADERS}.items():
        for idx, header in enumerate(normalized):
            if header in aliases:
                col_map[key] = idx
                break

    missing = [k for k in ("upc", "vendor", "opt_plc", "total_qty", "pack_group") if k not in col_map]
    if missing:
        pretty = {
            "upc": "UPC Code",
            "vendor": "Vendor",
            "opt_plc": "Opt/Plc",
            "total_qty": "Total QTY(Manifest)",
            "pack_group": "Pack Group #",
        }
        labels = ", ".join(pretty[m] for m in missing)
        raise PackListManifestGeneratorError(
            f"Missing required column(s): {labels}. "
            "Expected headers like UPC Code, Vendor, Opt/Plc, Total QTY(Manifest), Pack Group #."
        )
    return col_map


def _parse_qty(value: object, row_number: int) -> int:
    if value is None or value == "":
        raise PackListManifestGeneratorError(f"Row {row_number}: Total QTY(Manifest) is required.")
    if isinstance(value, bool):
        raise PackListManifestGeneratorError(f"Row {row_number}: Total QTY(Manifest) must be a whole number.")
    if isinstance(value, int):
        qty = value
    elif isinstance(value, float):
        if not value.is_integer():
            raise PackListManifestGeneratorError(
                f"Row {row_number}: Total QTY(Manifest) must be a whole number."
            )
        qty = int(value)
    else:
        text = str(value).strip().replace(",", "")
        if not re.fullmatch(r"-?\d+", text):
            raise PackListManifestGeneratorError(
                f"Row {row_number}: Total QTY(Manifest) must be a whole number."
            )
        qty = int(text)
    if qty < 1:
        raise PackListManifestGeneratorError(f"Row {row_number}: Total QTY(Manifest) must be 1 or greater.")
    return qty


def _parse_pack_group(value: object, row_number: int) -> int | None:
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        raise PackListManifestGeneratorError(f"Row {row_number}: Pack Group # must be a whole number.")
    if isinstance(value, int):
        pg = value
    elif isinstance(value, float):
        if not value.is_integer():
            raise PackListManifestGeneratorError(f"Row {row_number}: Pack Group # must be a whole number.")
        pg = int(value)
    else:
        text = str(value).strip()
        if not re.fullmatch(r"-?\d+", text):
            raise PackListManifestGeneratorError(f"Row {row_number}: Pack Group # must be a whole number.")
        pg = int(text)
    if pg < 1:
        raise PackListManifestGeneratorError(f"Row {row_number}: Pack Group # must be 1 or greater.")
    return pg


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


def normalize_opt_plc(value: object) -> str:
    return str(value or "").strip().upper()


def sanitize_filename_part(value: str) -> str:
    text = _INVALID_FILENAME.sub("", (value or "").strip())
    text = re.sub(r"\s+", " ", text).strip(" .")
    return text or "MANIFEST"


def format_manifest_date(when: date | datetime | None = None) -> str:
    """Return M.D.YY with no zero-padding (matches sample: 12.22.26)."""
    d = when.date() if isinstance(when, datetime) else (when or date.today())
    return f"{d.month}.{d.day}.{d.year % 100}"


def workbook_filename(vendor: str, opt_plc: str, pack_group: int, date_stamp: str) -> str:
    return (
        f"{sanitize_filename_part(vendor)} {sanitize_filename_part(opt_plc)} "
        f"{pack_group} {date_stamp}.xlsx"
    )


def parse_pack_list_rows(file_obj: BinaryIO | bytes) -> list[PackListRow]:
    raw = file_obj if isinstance(file_obj, (bytes, bytearray)) else file_obj.read()
    if not raw:
        raise PackListManifestGeneratorError("Uploaded file is empty.")
    if len(raw) > _MAX_UPLOAD_BYTES:
        raise PackListManifestGeneratorError("File is too large (max 15 MB).")

    try:
        wb = load_workbook(io.BytesIO(raw), data_only=True, read_only=True)
    except Exception as exc:  # noqa: BLE001 - surface as user error
        raise PackListManifestGeneratorError(
            "Could not read the Excel file. Upload a valid .xlsx workbook."
        ) from exc

    try:
        ws = wb.active
        rows_iter = ws.iter_rows(values_only=True)
        try:
            header_row = next(rows_iter)
        except StopIteration as exc:
            raise PackListManifestGeneratorError("The workbook has no header row.") from exc

        col_map = _find_column_map(header_row)
        parsed: list[PackListRow] = []
        last_opt_plc = ""
        for offset, values in enumerate(rows_iter, start=2):
            if values is None:
                continue
            upc_raw = _cell(values, col_map["upc"])
            vendor_raw = _cell(values, col_map["vendor"])
            opt_raw = _cell(values, col_map["opt_plc"])
            qty_raw = _cell(values, col_map["total_qty"])
            pg_raw = _cell(values, col_map["pack_group"])

            empty_upc = upc_raw is None or str(upc_raw).strip() == ""
            empty_vendor = vendor_raw is None or str(vendor_raw).strip() == ""
            empty_qty = qty_raw is None or qty_raw == ""
            empty_opt = opt_raw is None or str(opt_raw).strip() == ""
            empty_pg = pg_raw is None or str(pg_raw).strip() == ""
            if empty_upc and empty_vendor and empty_qty and empty_opt and empty_pg:
                continue
            if empty_upc:
                raise PackListManifestGeneratorError(f"Row {offset}: UPC Code is required.")

            vendor = str(vendor_raw or "").strip()
            if not vendor:
                raise PackListManifestGeneratorError(f"Row {offset}: Vendor is required.")

            opt_plc = normalize_opt_plc(opt_raw) or last_opt_plc
            if not opt_plc:
                raise PackListManifestGeneratorError(f"Row {offset}: Opt/Plc is required.")
            last_opt_plc = opt_plc

            parsed.append(
                PackListRow(
                    upc=_upc_text(upc_raw),
                    vendor=vendor,
                    opt_plc=opt_plc,
                    total_qty=_parse_qty(qty_raw, offset),
                    pack_group=_parse_pack_group(pg_raw, offset),
                )
            )
    finally:
        wb.close()

    if not parsed:
        raise PackListManifestGeneratorError("No data rows found in the workbook.")
    return parsed


def forward_fill_pack_groups(rows: Sequence[PackListRow]) -> list[tuple[PackListRow, int]]:
    filled: list[tuple[PackListRow, int]] = []
    current: int | None = None
    for idx, row in enumerate(rows, start=2):
        if row.pack_group is not None:
            current = row.pack_group
        if current is None:
            raise PackListManifestGeneratorError(
                f"Row {idx}: Pack Group # is missing. Provide a Pack Group # on the first data row."
            )
        filled.append((row, current))
    return filled


def group_pack_list_rows(rows: Sequence[PackListRow]) -> list[PackListGroup]:
    filled = forward_fill_pack_groups(rows)
    order: list[tuple[str, str, int]] = []
    sku_order: dict[tuple[str, str, int], list[str]] = {}
    qty: dict[tuple[str, str, int], dict[str, int]] = {}

    for row, pg in filled:
        key = (row.vendor, row.opt_plc, pg)
        if key not in sku_order:
            order.append(key)
            sku_order[key] = []
            qty[key] = {}
        if row.upc not in qty[key]:
            sku_order[key].append(row.upc)
            qty[key][row.upc] = 0
        qty[key][row.upc] += row.total_qty

    return [
        PackListGroup(
            vendor=vendor,
            opt_plc=opt_plc,
            pack_group=pg,
            items=[(upc, qty[(vendor, opt_plc, pg)][upc]) for upc in sku_order[(vendor, opt_plc, pg)]],
        )
        for vendor, opt_plc, pg in order
    ]


def _template_sheet(wb: Workbook) -> Worksheet:
    if TEMPLATE_SHEET_NAME in wb.sheetnames:
        return wb[TEMPLATE_SHEET_NAME]
    for name in wb.sheetnames:
        if "template" in name.lower():
            return wb[name]
    raise PackListManifestGeneratorError(
        "Amazon STA template is missing the Create workflow template sheet."
    )


def _write_sku_rows(ws: Worksheet, items: Sequence[tuple[str, int]], opt_plc: str) -> None:
    start_row = 9
    use_plc_style = opt_plc.upper() == "PLC"
    for offset, (sku, quantity) in enumerate(items):
        row_idx = start_row + offset
        sku_cell = ws.cell(row=row_idx, column=1, value=sku)
        qty_cell = ws.cell(row=row_idx, column=2, value=int(quantity))
        if use_plc_style:
            sku_cell.font = _PLC_FONT
            sku_cell.number_format = "General"
            qty_cell.font = _PLC_FONT
            qty_cell.number_format = "General"
        else:
            sku_cell.font = _OPT_SKU_FONT
            sku_cell.alignment = _OPT_SKU_ALIGN
            sku_cell.number_format = numbers.FORMAT_TEXT
            qty_cell.font = _OPT_QTY_FONT
            qty_cell.alignment = _OPT_QTY_ALIGN
            qty_cell.number_format = "General"


def build_group_workbook(
    items: Sequence[tuple[str, int]],
    opt_plc: str,
    template_path: Path | None = None,
) -> bytes:
    path = template_path or TEMPLATE_PATH
    if not path.exists():
        raise PackListManifestGeneratorError("Manifest template asset is missing on the server.")

    wb = load_workbook(path)
    try:
        ws = _template_sheet(wb)
        _write_sku_rows(ws, items, opt_plc)
        buf = io.BytesIO()
        wb.save(buf)
        return buf.getvalue()
    finally:
        wb.close()


def build_pack_list_manifest_zip(
    file_obj: BinaryIO | bytes,
    *,
    when: date | datetime | None = None,
    template_path: Path | None = None,
) -> PackListManifestBuildResult:
    rows = parse_pack_list_rows(file_obj)
    groups = group_pack_list_rows(rows)
    date_stamp = format_manifest_date(when)
    primary_vendor = groups[0].vendor

    zip_buf = io.BytesIO()
    sku_count = 0
    total_units = 0
    filenames: list[str] = []

    with zipfile.ZipFile(zip_buf, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
        for group in groups:
            workbook_bytes = build_group_workbook(
                group.items, group.opt_plc, template_path=template_path
            )
            filename = workbook_filename(group.vendor, group.opt_plc, group.pack_group, date_stamp)
            zf.writestr(filename, workbook_bytes)
            filenames.append(filename)
            sku_count += len(group.items)
            total_units += sum(q for _, q in group.items)

    return PackListManifestBuildResult(
        zip_bytes=zip_buf.getvalue(),
        zip_filename=ZIP_FILENAME,
        file_count=len(groups),
        filenames=filenames,
        primary_vendor=primary_vendor,
        sku_count=sku_count,
        total_units=total_units,
    )
