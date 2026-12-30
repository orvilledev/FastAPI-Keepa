"""Parse GRS Catalog workbooks.

The GRS upload file is accepted as-is. Only these columns are extracted:
  A External ID
  C UPC Code
  D Vendor
  K Name (GRS header: Display Name/Code)
  R Price (GRS header: MSRP)

Style, color, and size (E, F, J) are also kept for the Grade & Resell SKUs label.
They are optional: a workbook without them still imports.

The downloadable template is the same GRS workbook used for upload.
"""
from __future__ import annotations

import io
import logging
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

from openpyxl import Workbook, load_workbook

from app.services.gr_label_details import extract_label_details

logger = logging.getLogger(__name__)

HEADERS = ("External ID", "UPC Code", "Vendor", "Name", "Price")
TEMPLATE_FILENAME = "GRS_Catalog_Template.xlsx"
EXPORT_FILENAME = "GRS_Catalog.xlsx"
EXPORT_HEADERS = ("External ID", "UPC Code", "Vendor", "Style", "Color", "Size", "Name", "Price")
TEMPLATE_PATH = (
    Path(__file__).resolve().parent.parent / "static" / "catalog_templates" / TEMPLATE_FILENAME
)

# 0-based indexes for the GRS workbook columns the user specified.
_POS_EXTERNAL_ID = 0  # A
_POS_UPC = 2  # C
_POS_VENDOR = 3  # D
_POS_NAME = 10  # K
_POS_PRICE = 17  # R

_EXTERNAL_ID_HEADERS = frozenset({"external id", "external_id"})
_UPC_HEADERS = frozenset({"upc code", "upc"})
_VENDOR_HEADERS = frozenset({"vendor"})
# Column K in the GRS file is "Display Name/Code"; the template uses "Name".
_NAME_HEADERS = frozenset({"name", "display name/code", "display name"})
# Column R in the GRS file is "MSRP"; the template uses "Price".
# Do not match "Purchase Price" or "Price (Req)…" from the same workbook.
_PRICE_HEADERS = frozenset({"price", "msrp"})

# Optional label details, always found by header.
_DETAIL_HEADERS = {
    "style": frozenset({"netsuite style name", "style"}),
    "color": frozenset({"free form color", "color"}),
    "size": frozenset({"matrix size", "size"}),
    "display_name": frozenset({"display name/code", "display name"}),
}


def _cell_str(raw: Any) -> str:
    if raw is None:
        return ""
    if isinstance(raw, bool):
        return "TRUE" if raw else "FALSE"
    if isinstance(raw, int):
        return str(raw)
    if isinstance(raw, float):
        if raw.is_integer():
            return str(int(raw))
        return format(raw, ".15g").strip()
    text = str(raw).strip()
    if text.startswith("="):
        return ""
    return text


def _norm_header(raw: Any) -> str:
    return " ".join(_cell_str(raw).replace("\xa0", " ").split()).strip().lower()


def _parse_price(raw: Any) -> Decimal | None:
    if raw is None or raw == "":
        return None
    if isinstance(raw, bool):
        return None
    if isinstance(raw, (int, float)):
        try:
            return Decimal(str(raw))
        except (InvalidOperation, ValueError):
            return None
    text = _cell_str(raw).replace(",", "").replace("$", "").strip()
    if not text:
        return None
    try:
        return Decimal(text)
    except (InvalidOperation, ValueError):
        return None


def _row_value(row: Sequence[Any], idx: int) -> Any:
    if idx < 0 or idx >= len(row):
        return None
    return row[idx]


def _find_header_index(normalized: Sequence[str], aliases: frozenset[str]) -> Optional[int]:
    for idx, name in enumerate(normalized):
        if name in aliases:
            return idx
    return None


def _looks_like_grs_layout(normalized: Sequence[str]) -> bool:
    if len(normalized) <= _POS_PRICE:
        return False
    return (
        normalized[_POS_EXTERNAL_ID] in _EXTERNAL_ID_HEADERS
        and normalized[_POS_UPC] in _UPC_HEADERS
        and normalized[_POS_VENDOR] in _VENDOR_HEADERS
    )


def _map_headers(header_row: Sequence[Any]) -> Dict[str, int]:
    normalized = [_norm_header(cell) for cell in header_row]
    mapping: Dict[str, int] = {}

    external_idx = _find_header_index(normalized, _EXTERNAL_ID_HEADERS)
    upc_idx = _find_header_index(normalized, _UPC_HEADERS)
    vendor_idx = _find_header_index(normalized, _VENDOR_HEADERS)
    name_idx = _find_header_index(normalized, _NAME_HEADERS)
    price_idx = _find_header_index(normalized, _PRICE_HEADERS)

    if _looks_like_grs_layout(normalized):
        # Same GRS workbook: always take the columns the user specified.
        mapping["external_id"] = _POS_EXTERNAL_ID
        mapping["upc_code"] = _POS_UPC
        mapping["vendor"] = _POS_VENDOR
        mapping["name"] = _POS_NAME
        mapping["price"] = _POS_PRICE
        return mapping

    if external_idx is not None:
        mapping["external_id"] = external_idx
    if upc_idx is not None:
        mapping["upc_code"] = upc_idx
    if vendor_idx is not None:
        mapping["vendor"] = vendor_idx
    if name_idx is not None:
        mapping["name"] = name_idx
    if price_idx is not None:
        mapping["price"] = price_idx

    missing = [HEADERS[i] for i, key in enumerate(
        ("external_id", "upc_code", "vendor", "name", "price")
    ) if key not in mapping]
    if missing:
        raise ValueError(
            "Spreadsheet must include External ID, UPC Code, Vendor, Name, and Price. "
            "Upload the GRS workbook (columns A, C, D, K, R) or the GRS Catalog template. "
            f"Missing: {', '.join(missing)}."
        )
    return mapping


def _map_detail_headers(header_row: Sequence[Any]) -> Dict[str, int]:
    normalized = [_norm_header(cell) for cell in header_row]
    found = {
        key: _find_header_index(normalized, aliases)
        for key, aliases in _DETAIL_HEADERS.items()
    }
    return {key: idx for key, idx in found.items() if idx is not None}


def _select_sheet(wb) -> Any:
    for sheet_name in wb.sheetnames:
        sheet = wb[sheet_name]
        rows_iter = sheet.iter_rows(values_only=True)
        try:
            header_row = next(rows_iter)
        except StopIteration:
            continue
        normalized = [_norm_header(cell) for cell in (header_row or ())]
        if "external id" in normalized or "external_id" in normalized:
            return sheet
        if _looks_like_grs_layout(normalized):
            return sheet
    if not wb.sheetnames:
        raise ValueError("Workbook has no sheets.")
    return wb[wb.sheetnames[0]]


def parse_gr_catalog_spreadsheet(
    filename: str,
    content: bytes,
) -> Tuple[List[Dict[str, Any]], int]:
    lower = (filename or "").lower()
    if not lower.endswith((".xlsx", ".xlsm", ".xls")):
        raise ValueError(
            "Upload an .xlsx file. Use the GRS workbook or the GRS Catalog template."
        )

    # data_only so GRS formula cells resolve; not read_only so sheets can be scanned.
    wb = load_workbook(io.BytesIO(content), data_only=True)
    try:
        sheet = _select_sheet(wb)
        rows_iter = sheet.iter_rows(values_only=True)
        try:
            header_row = next(rows_iter)
        except StopIteration:
            return [], 0

        mapping = _map_headers(header_row or ())
        detail_mapping = _map_detail_headers(header_row or ())
        valid: List[Dict[str, Any]] = []
        invalid = 0
        for row in rows_iter:
            if row is None:
                continue
            external_id = _cell_str(_row_value(row, mapping["external_id"]))
            upc_code = _cell_str(_row_value(row, mapping["upc_code"]))
            vendor = _cell_str(_row_value(row, mapping["vendor"]))
            name = _cell_str(_row_value(row, mapping["name"]))
            raw_price = _row_value(row, mapping["price"])
            if not external_id and not upc_code and (raw_price is None or raw_price == ""):
                continue
            price = _parse_price(raw_price)
            if not external_id or not upc_code or price is None:
                invalid += 1
                continue
            valid.append(
                {
                    "external_id": external_id,
                    "upc_code": upc_code,
                    "vendor": vendor,
                    "name": name,
                    "price": price,
                    **extract_label_details(
                        name=name,
                        **{
                            key: _cell_str(_row_value(row, idx))
                            for key, idx in detail_mapping.items()
                        },
                    ),
                }
            )
        return valid, invalid
    finally:
        wb.close()


def dedupe_by_external_id(rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Keep the last row for each External ID."""
    by_id: Dict[str, Dict[str, Any]] = {}
    for row in rows:
        key = (row.get("external_id") or "").strip()
        if not key:
            continue
        by_id[key] = row
    return list(by_id.values())


def build_gr_catalog_template() -> bytes:
    """Return the GRS workbook bytes used as the upload template."""
    if not TEMPLATE_PATH.is_file():
        raise FileNotFoundError(f"GRS Catalog template is missing: {TEMPLATE_PATH}")
    return TEMPLATE_PATH.read_bytes()


def build_gr_catalog_export(rows: List[Dict[str, Any]]) -> bytes:
    """Workbook of every saved catalog row. UPC and External ID stay text."""
    wb = Workbook()
    ws = wb.active
    ws.title = "GRS Catalog"
    ws.append(list(EXPORT_HEADERS))
    for row in rows:
        price = row.get("price")
        try:
            price_value: Any = float(price) if price is not None and price != "" else ""
        except (TypeError, ValueError):
            price_value = str(price)
        ws.append(
            [
                str(row.get("external_id") or ""),
                str(row.get("upc_code") or ""),
                str(row.get("vendor") or ""),
                str(row.get("style") or ""),
                str(row.get("color") or ""),
                str(row.get("size") or ""),
                str(row.get("name") or ""),
                price_value,
            ]
        )
        ws.cell(ws.max_row, 1).number_format = "@"
        ws.cell(ws.max_row, 2).number_format = "@"
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
