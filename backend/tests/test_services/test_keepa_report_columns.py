"""Import Mode uploads read Keepa columns by header when they are out of place."""
from __future__ import annotations

from io import BytesIO

from openpyxl import Workbook

from app.api.scheduler import (
    _compress_rows_by_upc,
    _extract_uploaded_rows,
    _extract_uploaded_rows_fixed,
)
from app.scheduler import find_uploaded_off_price_match
from app.services.keepa_report_columns import (
    CANONICAL_COLUMN_POSITIONS,
    KEEPA_REPORT_HEADERS,
    detect_keepa_header_layout,
)
from app.services.uploaded_report_price_validation import validate_uploaded_price_coverage

_PRODUCTS = [
    {
        "upc": "012345678905",
        "product_title": "Trail Shoe",
        "uploaded_seller": "Zappos / A1B2C3",
        "uploaded_price": "89.99",
        "asin": "B0TEST0001",
        "amazon_link": "https://www.amazon.com/dp/B0TEST0001",
    },
    {
        "upc": "098765432109",
        "product_title": "Rain Jacket",
        "uploaded_seller": "Amazon.com",
        "uploaded_price": "$1,249.50",
        "asin": "B0TEST0002",
        "amazon_link": "https://www.amazon.com/dp/B0TEST0002",
    },
]

_EXPECTED = [
    {
        "upc": "012345678905",
        "product_title": "Trail Shoe",
        "asin": "B0TEST0001",
        "uploaded_seller": "Zappos / A1B2C3",
        "uploaded_price": 89.99,
        "amazon_link": "https://www.amazon.com/dp/B0TEST0001",
    },
    {
        "upc": "098765432109",
        "product_title": "Rain Jacket",
        "asin": "B0TEST0002",
        "uploaded_seller": "Amazon.com",
        "uploaded_price": 1249.5,
        "amazon_link": "https://www.amazon.com/dp/B0TEST0002",
    },
]


def _table(positions: dict[str, int], width: int, header: bool = True, headers=None) -> list[list[str]]:
    headers = headers or KEEPA_REPORT_HEADERS
    rows: list[list[str]] = []
    if header:
        row = [f"Other {i}" for i in range(width)]
        for name, pos in positions.items():
            row[pos] = headers[name]
        rows.append(row)
    for product in _PRODUCTS:
        row = ["filler"] * width
        for name, pos in positions.items():
            row[pos] = product[name]
        rows.append(row)
    return rows


def _xlsx(*sheets: list[list[str]]) -> bytes:
    wb = Workbook()
    wb.remove(wb.active)
    for idx, rows in enumerate(sheets):
        ws = wb.create_sheet(f"Sheet{idx + 1}")
        for row in rows:
            ws.append(row)
    buffer = BytesIO()
    wb.save(buffer)
    return buffer.getvalue()


def _csv(rows: list[list[str]], sep: str = ",") -> bytes:
    def cell(value: str) -> str:
        return f'"{value}"' if sep in value or '"' in value else value

    return "\n".join(sep.join(cell(v) for v in row) for row in rows).encode("utf-8")


_JUMBLED = {
    "upc": 4,
    "product_title": 0,
    "uploaded_seller": 9,
    "uploaded_price": 2,
    "asin": 6,
    "amazon_link": 1,
}


# --- header detection -------------------------------------------------------

def test_canonical_header_needs_no_remap():
    layout = detect_keepa_header_layout(_table(CANONICAL_COLUMN_POSITIONS, 21))
    assert layout is not None
    assert layout.header_row_index == 0
    assert layout.columns == CANONICAL_COLUMN_POSITIONS
    assert layout.needs_remap is False


def test_jumbled_header_is_mapped():
    layout = detect_keepa_header_layout(_table(_JUMBLED, 12))
    assert layout is not None
    assert layout.columns == _JUMBLED
    assert layout.needs_remap is True


def test_header_match_ignores_case_spacing_and_emoji():
    row = ["imported by code", "TITLE", "Buy Box 🚚: Current", "asin"]
    layout = detect_keepa_header_layout([row])
    assert layout is not None
    assert layout.columns["upc"] == 0
    assert layout.columns["product_title"] == 1
    assert layout.columns["uploaded_price"] == 2
    assert layout.columns["asin"] == 3
    assert layout.columns["uploaded_seller"] is None
    assert layout.columns["amazon_link"] is None


def test_header_row_after_preamble_rows():
    rows = [["Keepa export"], [], *_table(_JUMBLED, 12)]
    layout = detect_keepa_header_layout(rows)
    assert layout is not None
    assert layout.header_row_index == 2


def test_missing_required_header_is_not_a_header_row():
    row = ["Imported by Code", "Title", "ASIN", "URL: Amazon"]
    assert detect_keepa_header_layout([row]) is None


def test_duplicate_price_header_is_ambiguous():
    row = ["Imported by Code", "Buy Box: Current", "Buy Box: Current"]
    assert detect_keepa_header_layout([row]) is None


def test_imported_by_code_preferred_over_upc():
    row = ["UPC", "Imported by Code", "Buy Box: Current"]
    layout = detect_keepa_header_layout([row])
    assert layout is not None
    assert layout.columns["upc"] == 1


def test_duplicate_optional_header_left_unmapped():
    row = ["Imported by Code", "Buy Box: Current", "Title", "Title"]
    layout = detect_keepa_header_layout([row])
    assert layout is not None
    assert layout.columns["product_title"] is None


# --- upload parsing ---------------------------------------------------------

def test_jumbled_xlsx_is_parsed_by_header():
    raw = _xlsx(_table(_JUMBLED, 12))
    rows, meta = _extract_uploaded_rows("report.xlsx", raw)
    assert rows == _EXPECTED
    assert meta["column_remap"][0]["columns"]["uploaded_price"] == "C"


def test_jumbled_csv_is_parsed_by_header():
    rows, meta = _extract_uploaded_rows("report.csv", _csv(_table(_JUMBLED, 12)))
    assert rows == _EXPECTED
    assert meta["column_remap"][0]["columns"]["upc"] == "E"


def test_jumbled_tab_separated_txt_is_parsed_by_header():
    rows, _ = _extract_uploaded_rows("report.txt", _csv(_table(_JUMBLED, 12), sep="\t"))
    assert rows == _EXPECTED


def test_full_keepa_export_with_extra_columns_is_parsed_by_header():
    positions = {
        "upc": 30,
        "product_title": 3,
        "uploaded_seller": 45,
        "uploaded_price": 17,
        "asin": 1,
        "amazon_link": 60,
    }
    table = _table(positions, 80)
    table[0][7] = "Parent ASIN"
    rows, _ = _extract_uploaded_rows("keepa_export.xlsx", _xlsx(table))
    assert rows == _EXPECTED


def test_canonical_xlsx_with_header_matches_fixed_parser():
    raw = _xlsx(_table(CANONICAL_COLUMN_POSITIONS, 21))
    assert _extract_uploaded_rows("report.xlsx", raw) == _extract_uploaded_rows_fixed("report.xlsx", raw)
    rows, meta = _extract_uploaded_rows("report.xlsx", raw)
    assert rows == _EXPECTED
    assert "column_remap" not in meta


def test_canonical_xlsx_without_header_matches_fixed_parser():
    raw = _xlsx(_table(CANONICAL_COLUMN_POSITIONS, 21, header=False))
    assert _extract_uploaded_rows("report.xlsx", raw) == _extract_uploaded_rows_fixed("report.xlsx", raw)


def test_canonical_csv_with_header_matches_fixed_parser():
    raw = _csv(_table(CANONICAL_COLUMN_POSITIONS, 21))
    assert _extract_uploaded_rows("report.csv", raw) == _extract_uploaded_rows_fixed("report.csv", raw)


def test_headerless_jumbled_file_keeps_fixed_parser():
    raw = _xlsx(_table(_JUMBLED, 21, header=False))
    assert _extract_uploaded_rows("report.xlsx", raw) == _extract_uploaded_rows_fixed("report.xlsx", raw)


def test_ambiguous_header_keeps_fixed_parser():
    table = _table(_JUMBLED, 21)
    table[0][15] = "Buy Box: Current"
    raw = _xlsx(table)
    assert _extract_uploaded_rows("report.xlsx", raw) == _extract_uploaded_rows_fixed("report.xlsx", raw)


def test_multi_sheet_remaps_only_jumbled_sheet():
    canonical = _table(CANONICAL_COLUMN_POSITIONS, 21)
    jumbled = _table(_JUMBLED, 12)
    rows, meta = _extract_uploaded_rows("report.xlsx", _xlsx(canonical, jumbled))
    assert rows == _EXPECTED + _EXPECTED
    assert [r["sheet"] for r in meta["column_remap"]] == ["Sheet2"]


def test_jumbled_upload_flags_off_price_like_canonical_upload():
    jumbled_rows, _ = _extract_uploaded_rows("report.xlsx", _xlsx(_table(_JUMBLED, 12)))
    canonical_rows, _ = _extract_uploaded_rows("report.xlsx", _xlsx(_table(CANONICAL_COLUMN_POSITIONS, 21)))
    jumbled = _compress_rows_by_upc(jumbled_rows)
    assert jumbled == _compress_rows_by_upc(canonical_rows)
    validate_uploaded_price_coverage(jumbled)

    by_upc = {row["upc"]: row for row in jumbled}
    match = find_uploaded_off_price_match(by_upc["012345678905"], 99.99)
    assert match is not None
    assert match[0]["uploaded_price"] == 89.99
    assert match[0]["uploaded_seller"] == "Zappos / A1B2C3"
    assert find_uploaded_off_price_match(by_upc["098765432109"], 999.0) is None


def test_unreadable_excel_falls_back_to_fixed_parser():
    raw = b"012345678905\nnot really excel"
    assert _extract_uploaded_rows("report.xlsx", raw) == _extract_uploaded_rows_fixed("report.xlsx", raw)
