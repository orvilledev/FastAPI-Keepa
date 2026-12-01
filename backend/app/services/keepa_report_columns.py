"""Locate Import Mode fields in an uploaded Keepa report by header name.

Import Mode reads fixed columns A/C/F/H/L/U. When an upload carries the Keepa
header row with those headers in other positions, each field is read from the
column its header actually sits in. Files without a recognizable header row, or
whose headers already sit in the expected positions, keep the fixed layout.
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from typing import Dict, Iterable, Optional, Sequence

# Keepa report header for each parsed Import Mode field.
KEEPA_REPORT_HEADERS: Dict[str, str] = {
    "upc": "Imported by Code",
    "product_title": "Title",
    "uploaded_seller": "Buy Box: Buy Box Seller",
    "uploaded_price": "Buy Box: Current",
    "asin": "ASIN",
    "amazon_link": "URL: Amazon",
}

# 0-based positions of the fixed layout: A, C, F, H, L, U.
CANONICAL_COLUMN_POSITIONS: Dict[str, int] = {
    "upc": 0,
    "product_title": 2,
    "uploaded_seller": 5,
    "uploaded_price": 7,
    "asin": 11,
    "amazon_link": 20,
}

# Accepted header spellings per field, most specific first.
_HEADER_ALIASES: Dict[str, tuple[str, ...]] = {
    "upc": ("Imported by Code", "UPC"),
    "product_title": ("Title",),
    "uploaded_seller": ("Buy Box: Buy Box Seller",),
    "uploaded_price": ("Buy Box: Current",),
    "asin": ("ASIN",),
    "amazon_link": ("URL: Amazon",),
}

REQUIRED_FIELDS: tuple[str, ...] = ("upc", "uploaded_price")

# Keepa puts the header in row 1; allow a few preamble rows above it.
HEADER_SCAN_ROWS = 10


def normalize_header(value: object) -> str:
    """Compare headers ignoring case, spacing, punctuation and emoji (e.g. ``Buy Box 🚚: Current``)."""
    if value is None:
        return ""
    if isinstance(value, float) and math.isnan(value):
        return ""
    return re.sub(r"[^a-z0-9]", "", str(value).lower())


def column_letter(index: int) -> str:
    """0-based column index to Excel letters (0 -> A, 26 -> AA)."""
    letters = ""
    n = index + 1
    while n > 0:
        n, rem = divmod(n - 1, 26)
        letters = chr(ord("A") + rem) + letters
    return letters


@dataclass(frozen=True)
class KeepaHeaderLayout:
    """Where each field sits, based on a detected header row."""

    header_row_index: int
    columns: Dict[str, Optional[int]] = field(default_factory=dict)

    @property
    def needs_remap(self) -> bool:
        """True when any found header sits outside its fixed position."""
        return any(
            pos is not None and pos != CANONICAL_COLUMN_POSITIONS[name]
            for name, pos in self.columns.items()
        )

    def describe(self) -> str:
        parts = []
        for name in KEEPA_REPORT_HEADERS:
            pos = self.columns.get(name)
            target = column_letter(pos) if pos is not None else "not found"
            parts.append(f"{KEEPA_REPORT_HEADERS[name]}={target}")
        return ", ".join(parts)


def _resolve_field_position(normalized_cells: Sequence[str], aliases: Sequence[str]) -> tuple[Optional[int], bool]:
    """Return (position, ambiguous) for the first alias present in the row."""
    for alias in aliases:
        key = normalize_header(alias)
        matches = [idx for idx, cell in enumerate(normalized_cells) if cell == key]
        if len(matches) == 1:
            return matches[0], False
        if len(matches) > 1:
            return None, True
    return None, False


def resolve_header_row(row: Sequence[object]) -> Optional[Dict[str, Optional[int]]]:
    """Map fields to columns when ``row`` is a Keepa header row, else None.

    A header row must name the UPC and price columns exactly once. Optional
    fields that are missing or repeated are left unmapped.
    """
    normalized = [normalize_header(cell) for cell in row]
    if not any(normalized):
        return None

    columns: Dict[str, Optional[int]] = {}
    for name, aliases in _HEADER_ALIASES.items():
        pos, ambiguous = _resolve_field_position(normalized, aliases)
        if name in REQUIRED_FIELDS and (pos is None or ambiguous):
            return None
        columns[name] = pos
    return columns


def detect_keepa_header_layout(
    rows: Iterable[Sequence[object]],
    scan_rows: int = HEADER_SCAN_ROWS,
) -> Optional[KeepaHeaderLayout]:
    """Find the Keepa header row within the first ``scan_rows`` rows."""
    for row_index, row in enumerate(rows):
        if row_index >= scan_rows:
            break
        columns = resolve_header_row(row)
        if columns is not None:
            return KeepaHeaderLayout(header_row_index=row_index, columns=columns)
    return None
