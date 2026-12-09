"""Parse Purchase Price Catalog workbooks (Item + Purchase Price)."""
from __future__ import annotations

import io
import logging
from decimal import Decimal, InvalidOperation
from typing import Any, Dict, List, Sequence, Tuple

from openpyxl import Workbook, load_workbook

logger = logging.getLogger(__name__)

HEADERS = ("Item", "Purchase Price")
REQUIRED_HEADER = "Item"
ITEM_ALIASES = ("item", "item name", "item #", "item number", "sku", "upc")
PRICE_ALIASES = ("purchase price", "price", "cost", "unit cost", "purchase_price")
TEMPLATE_FILENAME = "Purchase_Price_Catalog_Template.xlsx"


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
    # Excel sometimes stores UPCs as scientific notation strings after export.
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


def _map_headers(header_row: Sequence[Any]) -> Dict[str, int]:
    normalized = [_norm_header(cell) for cell in header_row]
    mapping: Dict[str, int] = {}

    for idx, name in enumerate(normalized):
        if not name:
            continue
        if "item" not in mapping and name in ITEM_ALIASES:
            mapping["item"] = idx
        if "price" not in mapping and name in PRICE_ALIASES:
            mapping["price"] = idx

    if "item" not in mapping:
        raise ValueError(
            'Spreadsheet must include an "Item" column. '
            "Expected headers: Item, Purchase Price."
        )
    if "price" not in mapping:
        raise ValueError(
            'Spreadsheet must include a "Purchase Price" column. '
            "Expected headers: Item, Purchase Price."
        )
    return mapping


def parse_purchase_price_spreadsheet(
    filename: str,
    content: bytes,
) -> Tuple[List[Dict[str, Any]], int]:
    lower = (filename or "").lower()
    if not lower.endswith((".xlsx", ".xlsm", ".xls")):
        raise ValueError("Upload an .xlsx file with Item and Purchase Price columns.")

    wb = load_workbook(io.BytesIO(content), read_only=True, data_only=True)
    try:
        if not wb.sheetnames:
            raise ValueError("Workbook has no sheets.")
        sheet = wb[wb.sheetnames[0]]
        rows_iter = sheet.iter_rows(values_only=True)
        try:
            header_row = next(rows_iter)
        except StopIteration:
            return [], 0

        mapping = _map_headers(header_row)
        valid: List[Dict[str, Any]] = []
        invalid = 0
        for row in rows_iter:
            if row is None:
                continue
            item_idx = mapping["item"]
            price_idx = mapping["price"]
            item = _cell_str(row[item_idx]) if item_idx < len(row) else ""
            raw_price = row[price_idx] if price_idx < len(row) else None
            if not item and (raw_price is None or raw_price == ""):
                continue
            price = _parse_price(raw_price)
            if not item or price is None:
                invalid += 1
                continue
            valid.append({"item": item, "purchase_price": price})
        return valid, invalid
    finally:
        wb.close()


def dedupe_by_item(rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Keep the last row for each Item (matches latest export wins)."""
    by_item: Dict[str, Dict[str, Any]] = {}
    for row in rows:
        key = (row.get("item") or "").strip()
        if not key:
            continue
        by_item[key] = row
    return list(by_item.values())


def build_purchase_price_template() -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "Purchase Price Catalog"
    ws.append(list(HEADERS))
    ws.append(["194655832083", 26])
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
