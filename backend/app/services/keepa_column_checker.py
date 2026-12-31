"""Keepa Column Checker — validate and correct Keepa export column layouts.

The reference format is the 63-column Keepa workbook used by warehouse imports
(``TEV Keepa 12.30.26.xlsx``). Uploaded files must contain those headers in the
same order. Extra columns, missing columns, renamed headers, and shuffled order
are flagged. The corrector rewrites a file so the 63 reference columns come
first, in order; any additional columns are kept and moved to the end.
Header and cell formatting from the uploaded workbook is preserved.
"""
from __future__ import annotations

import csv
import io
import logging
import re
import zipfile
from copy import copy
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import PurePosixPath
from typing import Any, Iterable, Optional, Sequence

from openpyxl import Workbook, load_workbook
from openpyxl.styles.cell_style import StyleArray
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.worksheet import Worksheet

logger = logging.getLogger(__name__)

# --------------------------------------------------------------------------- limits
MAX_UPLOAD_BYTES = 60 * 1024 * 1024
MAX_FILE_BYTES = 40 * 1024 * 1024
MAX_KEEPA_FILES = 200
MAX_ZIP_UNCOMPRESSED_BYTES = 400 * 1024 * 1024
MAX_ROWS_PER_SHEET = 200_000
HEADER_SCAN_ROWS = 10

SPREADSHEET_SUFFIXES = (".xlsx", ".xlsm", ".xls", ".csv")
ACCEPTED_SUFFIXES = SPREADSHEET_SUFFIXES + (".zip",)

FILE_PASS = "pass"
FILE_FAIL = "fail"
FILE_ERROR = "error"

# Exact headers, in order, from TEV Keepa 12.30.26.xlsx (63 named columns).
EXPECTED_KEEPA_COLUMNS: tuple[str, ...] = (
    "Imported by Code",
    "Brand",
    "Title",
    "Parent ASIN",
    "Buy Box: Is FBA",
    "Buy Box: Buy Box Seller",
    "Buy Box: Stock",
    "Buy Box: Current",
    "Buy Box Eligible Offer Counts: New FBA",
    "Buy Box Eligible Offer Counts: New FBM",
    "New Offer Count: Current",
    "ASIN",
    "Product Codes: UPC",
    "Amazon: Current",
    "Amazon: Stock",
    "FBA Pick&Pack Fee",
    "Referral Fee %",
    "Image",
    "Parent Title",
    "Sales Rank: Current",
    "URL: Amazon",
    "Sales Rank: 30 days avg.",
    "Sales Rank: 90 days avg.",
    "Sales Rank: 180 days avg.",
    "Sales Rank: Lowest",
    "Sales Rank: Highest",
    "Sales Rank: Reference",
    "Sales Rank: Subcategory Sales Ranks",
    "Monthly Sales Trends: Bought in past month",
    "Product Codes: EAN",
    "Last Price Change",
    "Last Update",
    "Buy Box: Strikethrough Price",
    "Buy Box: Prime Eligible",
    "New: Lowest",
    "New: Highest",
    "New, 3rd Party FBA: Lowest",
    "Lowest FBA Seller",
    "Referral Fee based on current Buy Box price",
    "Lowest FBM Seller",
    "Listed since",
    "URL: Keepa",
    "Manufacturer",
    "Color",
    "Size",
    "Author",
    "Package: Dimension (in³)",
    "Package: Length (in)",
    "Package: Width (in)",
    "Package: Height (in)",
    "Package: Weight (lb)",
    "Item: Dimension (in³)",
    "Item: Length (in)",
    "Item: Width (in)",
    "Item: Height (in)",
    "Item: Weight (lb)",
    "Hazardous Materials",
    "Is HazMat",
    "Deals: Deal Type",
    "Deals: Badge",
    "One Time Coupon: Absolute",
    "One Time Coupon: Percentage",
    "One Time Coupon: Subscribe & Save %",
)

EXPECTED_COLUMN_COUNT = len(EXPECTED_KEEPA_COLUMNS)
assert EXPECTED_COLUMN_COUNT == 63

# Known Keepa / Excel variants that still identify the same column during correction.
_HEADER_ALIASES: dict[str, tuple[str, ...]] = {
    "Package: Dimension (in³)": (
        "Package: Dimension (in3)",
        "Package: Dimension (in^3)",
        "Package: Dimension (in\u00b3)",
    ),
    "Item: Dimension (in³)": (
        "Item: Dimension (in3)",
        "Item: Dimension (in^3)",
        "Item: Dimension (in\u00b3)",
    ),
}

_XLSX_MEDIA = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
_CSV_MEDIA = "text/csv"
_ZIP_MEDIA = "application/zip"


class KeepaColumnCheckerError(ValueError):
    """User-facing upload or parse error."""


@dataclass
class ColumnIssue:
    kind: str
    detail: str
    expected_index: Optional[int] = None
    actual_index: Optional[int] = None
    expected_name: Optional[str] = None
    actual_name: Optional[str] = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "kind": self.kind,
            "detail": self.detail,
            "expected_index": self.expected_index,
            "actual_index": self.actual_index,
            "expected_name": self.expected_name,
            "actual_name": self.actual_name,
        }


@dataclass
class SheetCheck:
    name: str
    status: str
    header_row: int
    column_count: int
    headers: list[str]
    issues: list[ColumnIssue] = field(default_factory=list)
    missing: list[str] = field(default_factory=list)
    extra: list[str] = field(default_factory=list)
    out_of_order: list[str] = field(default_factory=list)
    renamed: list[str] = field(default_factory=list)
    duplicates: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "status": self.status,
            "header_row": self.header_row,
            "column_count": self.column_count,
            "headers": self.headers,
            "issues": [issue.to_dict() for issue in self.issues],
            "missing": self.missing,
            "extra": self.extra,
            "out_of_order": self.out_of_order,
            "renamed": self.renamed,
            "duplicates": self.duplicates,
        }


@dataclass
class FileCheck:
    name: str
    path: str
    status: str
    file_type: str
    issues: list[ColumnIssue] = field(default_factory=list)
    sheets: list[SheetCheck] = field(default_factory=list)
    correctable: bool = False
    error: Optional[str] = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "path": self.path,
            "status": self.status,
            "file_type": self.file_type,
            "issues": [issue.to_dict() for issue in self.issues],
            "sheets": [sheet.to_dict() for sheet in self.sheets],
            "correctable": self.correctable,
            "error": self.error,
        }


@dataclass
class SkippedItem:
    name: str
    reason: str

    def to_dict(self) -> dict[str, str]:
        return {"name": self.name, "reason": self.reason}


@dataclass
class CheckRun:
    source_name: str
    source_kind: str
    files: list[FileCheck]
    skipped: list[SkippedItem]
    checked_at: datetime

    def to_dict(self) -> dict[str, Any]:
        passed = sum(1 for item in self.files if item.status == FILE_PASS)
        failed = sum(1 for item in self.files if item.status == FILE_FAIL)
        errors = sum(1 for item in self.files if item.status == FILE_ERROR)
        return {
            "source_name": self.source_name,
            "source_kind": self.source_kind,
            "checked_at": self.checked_at.isoformat(timespec="seconds"),
            "expected_columns": list(EXPECTED_KEEPA_COLUMNS),
            "expected_column_count": EXPECTED_COLUMN_COUNT,
            "summary": {
                "total": len(self.files),
                "passed": passed,
                "failed": failed,
                "errors": errors,
                "skipped": len(self.skipped),
            },
            "files": [item.to_dict() for item in self.files],
            "skipped": [item.to_dict() for item in self.skipped],
        }


@dataclass
class LoadedSheet:
    name: str
    header_row_index: int
    headers: list[str]
    rows: list[list[Any]]
    number_formats: list[list[Optional[str]]] = field(default_factory=list)


@dataclass
class LoadedWorkbook:
    file_type: str
    sheets: list[LoadedSheet]
    csv_dialect: Optional[csv.Dialect] = None
    csv_encoding: str = "utf-8-sig"


@dataclass
class CorrectedFile:
    filename: str
    content: bytes
    media_type: str


def expected_columns_payload() -> dict[str, Any]:
    return {
        "columns": [
            {"index": index, "letter": get_column_letter(index), "name": name}
            for index, name in enumerate(EXPECTED_KEEPA_COLUMNS, start=1)
        ],
        "count": EXPECTED_COLUMN_COUNT,
        "source": "TEV Keepa 12.30.26.xlsx",
    }


def _header_text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, float) and value != value:  # NaN
        return ""
    text = str(value).replace("\ufeff", "").strip()
    return text


def _normalize_header(value: Any) -> str:
    text = _header_text(value).lower()
    text = text.replace("\u00b3", "3").replace("^3", "3")
    return re.sub(r"\s+", " ", text)


def _trim_trailing_empty(headers: Sequence[str]) -> list[str]:
    trimmed = list(headers)
    while trimmed and not trimmed[-1]:
        trimmed.pop()
    return trimmed


def _is_hidden_zip_member(path: str) -> bool:
    parts = [p for p in path.replace("\\", "/").split("/") if p]
    return any(p.startswith("._") or p == "__MACOSX" or p == ".DS_Store" for p in parts)


def _zip_member_is_safe(path: str) -> bool:
    normalized = path.replace("\\", "/")
    if normalized.startswith("/") or normalized.startswith("../") or "/../" in f"/{normalized}/":
        return False
    return ".." not in PurePosixPath(normalized).parts


def _suffix(name: str) -> str:
    lower = name.lower()
    for suffix in ACCEPTED_SUFFIXES:
        if lower.endswith(suffix):
            return suffix
    return ""


def _file_type(name: str) -> str:
    suffix = _suffix(name)
    return suffix[1:] if suffix else "unknown"


def _decode_csv_bytes(raw: bytes) -> tuple[str, str]:
    for encoding in ("utf-8-sig", "utf-8", "cp1252", "latin-1"):
        try:
            return raw.decode(encoding), encoding
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace"), "utf-8"


def _read_csv(raw: bytes) -> LoadedWorkbook:
    text, encoding = _decode_csv_bytes(raw)
    sample = text[:8192]
    try:
        dialect = csv.Sniffer().sniff(sample, delimiters=",\t;")
    except csv.Error:
        dialect = csv.excel
    reader = csv.reader(io.StringIO(text), dialect)
    table: list[list[Any]] = []
    for index, row in enumerate(reader):
        if index >= MAX_ROWS_PER_SHEET:
            raise KeepaColumnCheckerError(
                f"CSV has more than {MAX_ROWS_PER_SHEET:,} rows."
            )
        table.append(list(row))
    sheet = _sheet_from_table("Sheet1", table)
    return LoadedWorkbook(file_type="csv", sheets=[sheet] if sheet else [], csv_dialect=dialect, csv_encoding=encoding)


def _cell_value(cell: Any) -> Any:
    return cell.value


def _read_xlsx(raw: bytes, file_type: str) -> LoadedWorkbook:
    try:
        workbook = load_workbook(io.BytesIO(raw), data_only=False, read_only=True)
    except Exception as exc:  # noqa: BLE001 — corrupt / unsupported workbook
        raise KeepaColumnCheckerError(f"Could not read the Excel file ({exc}).") from exc
    sheets: list[LoadedSheet] = []
    try:
        for worksheet in workbook.worksheets:
            table: list[list[Any]] = []
            formats: list[list[Optional[str]]] = []
            for row_index, row in enumerate(worksheet.iter_rows(), start=1):
                if row_index > MAX_ROWS_PER_SHEET:
                    raise KeepaColumnCheckerError(
                        f'Sheet "{worksheet.title}" has more than {MAX_ROWS_PER_SHEET:,} rows.'
                    )
                values = [_cell_value(cell) for cell in row]
                table.append(values)
                formats.append([getattr(cell, "number_format", None) for cell in row])
            loaded = _sheet_from_table(worksheet.title, table, formats)
            if loaded:
                sheets.append(loaded)
    finally:
        workbook.close()
    return LoadedWorkbook(file_type=file_type, sheets=sheets)


def _read_xls(raw: bytes) -> LoadedWorkbook:
    try:
        import xlrd
    except ImportError as exc:
        raise KeepaColumnCheckerError("Reading .xls files is not available on this server.") from exc
    try:
        book = xlrd.open_workbook(file_contents=raw)
    except Exception as exc:  # noqa: BLE001
        raise KeepaColumnCheckerError(f"Could not read the .xls file ({exc}).") from exc

    sheets: list[LoadedSheet] = []
    for sheet in book.sheets():
        if sheet.nrows > MAX_ROWS_PER_SHEET:
            raise KeepaColumnCheckerError(
                f'Sheet "{sheet.name}" has more than {MAX_ROWS_PER_SHEET:,} rows.'
            )
        table: list[list[Any]] = []
        for row_idx in range(sheet.nrows):
            row_values: list[Any] = []
            for col_idx in range(sheet.ncols):
                cell = sheet.cell(row_idx, col_idx)
                value = cell.value
                if cell.ctype == xlrd.XL_CELL_DATE:
                    try:
                        value = datetime(*xlrd.xldate_as_tuple(cell.value, book.datemode))
                    except Exception:  # noqa: BLE001
                        value = cell.value
                elif cell.ctype == xlrd.XL_CELL_BOOLEAN:
                    value = bool(cell.value)
                elif cell.ctype == xlrd.XL_CELL_EMPTY:
                    value = None
                row_values.append(value)
            table.append(row_values)
        loaded = _sheet_from_table(sheet.name, table)
        if loaded:
            sheets.append(loaded)
    return LoadedWorkbook(file_type="xls", sheets=sheets)


def _sheet_from_table(
    name: str,
    table: list[list[Any]],
    formats: Optional[list[list[Optional[str]]]] = None,
) -> Optional[LoadedSheet]:
    if not table:
        return None
    header_row_index = _find_header_row(table)
    if header_row_index is None:
        # Keep the first row so the checker can still report a missing header.
        header_row_index = 0
    raw_headers = [_header_text(value) for value in table[header_row_index]]
    headers = _trim_trailing_empty(raw_headers)
    data_rows = table[header_row_index + 1 :]
    width = max(len(headers), max((len(row) for row in data_rows), default=0), 1)
    # Keep extra unnamed columns that still hold data.
    if data_rows:
        max_data_width = max(len(row) for row in data_rows)
        while len(headers) < max_data_width:
            extra_index = len(headers)
            extra_value = ""
            if extra_index < len(raw_headers):
                extra_value = raw_headers[extra_index]
            headers.append(extra_value)
        headers = _trim_trailing_empty_with_data(headers, data_rows)
    padded_rows = [_pad_row(row, len(headers)) for row in data_rows]
    padded_formats: list[list[Optional[str]]] = []
    if formats:
        data_formats = formats[header_row_index + 1 :]
        for row in data_formats:
            padded_formats.append([(row[i] if i < len(row) else None) for i in range(len(headers))])
    if not any(headers) and not any(any(_header_text(cell) or cell not in (None, "") for cell in row) for row in padded_rows):
        return None
    return LoadedSheet(
        name=name,
        header_row_index=header_row_index,
        headers=headers,
        rows=padded_rows,
        number_formats=padded_formats,
    )


def _trim_trailing_empty_with_data(headers: list[str], rows: list[list[Any]]) -> list[str]:
    trimmed = list(headers)
    while trimmed:
        index = len(trimmed) - 1
        if trimmed[index]:
            break
        if any(index < len(row) and row[index] not in (None, "") for row in rows):
            break
        trimmed.pop()
    return trimmed


def _pad_row(row: Sequence[Any], width: int) -> list[Any]:
    values = list(row[:width])
    if len(values) < width:
        values.extend([None] * (width - len(values)))
    return values


def _find_header_row(table: list[list[Any]]) -> Optional[int]:
    scan = min(len(table), HEADER_SCAN_ROWS)
    for index in range(scan):
        headers = [_header_text(value) for value in table[index]]
        if not any(headers):
            continue
        normalized = {_normalize_header(value) for value in headers if value}
        expected_hits = sum(
            1 for name in EXPECTED_KEEPA_COLUMNS if _normalize_header(name) in normalized
        )
        if expected_hits >= 3 or _normalize_header("Imported by Code") in normalized:
            return index
        if index == 0:
            return 0
    for index in range(scan):
        if any(_header_text(value) for value in table[index]):
            return index
    return None


def load_keepa_file(filename: str, raw: bytes) -> LoadedWorkbook:
    suffix = _suffix(filename)
    if suffix not in SPREADSHEET_SUFFIXES:
        raise KeepaColumnCheckerError(
            f'"{filename}" is not a Keepa spreadsheet. Upload .xlsx, .xlsm, .xls, .csv, or a .zip of those files.'
        )
    if not raw:
        raise KeepaColumnCheckerError(f'"{filename}" is empty.')
    if len(raw) > MAX_FILE_BYTES:
        raise KeepaColumnCheckerError(
            f'"{filename}" is too large (max {MAX_FILE_BYTES // (1024 * 1024)} MB).'
        )
    if suffix == ".csv":
        loaded = _read_csv(raw)
    elif suffix == ".xls":
        loaded = _read_xls(raw)
    else:
        loaded = _read_xlsx(raw, suffix[1:])
    if not loaded.sheets:
        raise KeepaColumnCheckerError(f'"{filename}" has no readable Keepa sheet.')
    return loaded


def _match_columns(headers: Sequence[str]) -> dict[str, Any]:
    unused = list(range(len(headers)))
    mapping: dict[int, Optional[int]] = {}
    match_kind: dict[int, str] = {}

    def take(predicate) -> Optional[int]:
        for pos in list(unused):
            if predicate(headers[pos]):
                unused.remove(pos)
                return pos
        return None

    for expected_index, expected_name in enumerate(EXPECTED_KEEPA_COLUMNS):
        pos = take(lambda header, name=expected_name: header == name)
        kind = "exact"
        if pos is None:
            pos = take(lambda header, name=expected_name: header.lower() == name.lower() and header != name)
            kind = "case"
        if pos is None:
            aliases = _HEADER_ALIASES.get(expected_name, ())
            alias_norms = {_normalize_header(alias) for alias in aliases}
            expected_norm = _normalize_header(expected_name)
            pos = take(
                lambda header, norms=alias_norms, expected=expected_norm: (
                    _normalize_header(header) in norms or _normalize_header(header) == expected
                )
                and header not in EXPECTED_KEEPA_COLUMNS
            )
            kind = "alias"
        mapping[expected_index] = pos
        if pos is not None:
            match_kind[expected_index] = kind

    extras = [(pos, headers[pos] or f"(blank column {pos + 1})") for pos in unused]
    return {"mapping": mapping, "match_kind": match_kind, "extras": extras}


def check_sheet(sheet: LoadedSheet) -> SheetCheck:
    headers = _trim_trailing_empty(sheet.headers)
    issues: list[ColumnIssue] = []
    missing: list[str] = []
    extra: list[str] = []
    out_of_order: list[str] = []
    renamed: list[str] = []
    duplicates: list[str] = []

    if sheet.header_row_index != 0:
        issues.append(
            ColumnIssue(
                kind="header_row",
                detail=f"Keepa headers were found on row {sheet.header_row_index + 1}, not row 1.",
            )
        )

    counts: dict[str, int] = {}
    for header in headers:
        if not header:
            continue
        key = header
        counts[key] = counts.get(key, 0) + 1
    for header, count in counts.items():
        if count > 1:
            duplicates.append(header)
            issues.append(
                ColumnIssue(
                    kind="duplicate",
                    detail=f'Column "{header}" appears {count} times.',
                    actual_name=header,
                )
            )

    matched = _match_columns(headers)
    mapping: dict[int, Optional[int]] = matched["mapping"]
    match_kind: dict[int, str] = matched["match_kind"]

    for expected_index, expected_name in enumerate(EXPECTED_KEEPA_COLUMNS):
        actual_index = mapping[expected_index]
        if actual_index is None:
            missing.append(expected_name)
            issues.append(
                ColumnIssue(
                    kind="missing",
                    detail=f'Column {expected_index + 1} ({get_column_letter(expected_index + 1)}) should be "{expected_name}" but it is missing.',
                    expected_index=expected_index + 1,
                    expected_name=expected_name,
                )
            )
            continue
        actual_name = headers[actual_index]
        if actual_index != expected_index:
            out_of_order.append(expected_name)
            issues.append(
                ColumnIssue(
                    kind="out_of_order",
                    detail=(
                        f'"{expected_name}" should be column {expected_index + 1} '
                        f"({get_column_letter(expected_index + 1)}) but is in column "
                        f"{actual_index + 1} ({get_column_letter(actual_index + 1)})."
                    ),
                    expected_index=expected_index + 1,
                    actual_index=actual_index + 1,
                    expected_name=expected_name,
                    actual_name=actual_name,
                )
            )
        if match_kind.get(expected_index) != "exact" or actual_name != expected_name:
            renamed.append(expected_name)
            issues.append(
                ColumnIssue(
                    kind="renamed",
                    detail=f'Column "{actual_name}" should be named "{expected_name}".',
                    expected_index=expected_index + 1,
                    actual_index=actual_index + 1,
                    expected_name=expected_name,
                    actual_name=actual_name,
                )
            )

    for actual_index, actual_name in matched["extras"]:
        extra.append(actual_name)
        issues.append(
            ColumnIssue(
                kind="extra",
                detail=(
                    f'Extra column "{actual_name}" is in position {actual_index + 1} '
                    f"({get_column_letter(actual_index + 1)}). Extra columns must be moved after the 63 Keepa columns."
                ),
                actual_index=actual_index + 1,
                actual_name=actual_name,
            )
        )

    if len(headers) != EXPECTED_COLUMN_COUNT and not extra and not missing:
        issues.append(
            ColumnIssue(
                kind="count",
                detail=f"Found {len(headers)} columns; the Keepa format has {EXPECTED_COLUMN_COUNT}.",
            )
        )
    elif len([h for h in headers if h]) != EXPECTED_COLUMN_COUNT or extra or missing:
        if not any(issue.kind == "count" for issue in issues):
            issues.append(
                ColumnIssue(
                    kind="count",
                    detail=(
                        f"Found {len(headers)} column{'s' if len(headers) != 1 else ''}; "
                        f"the Keepa format requires exactly {EXPECTED_COLUMN_COUNT} columns in the reference order."
                    ),
                )
            )

    # Exact pass: 63 headers, same names, same order, header on row 1, no extras.
    exact = (
        sheet.header_row_index == 0
        and headers == list(EXPECTED_KEEPA_COLUMNS)
        and not issues
    )
    if exact:
        issues = []
        status = FILE_PASS
    else:
        # Drop the generic count issue when more specific issues already explain the failure,
        # unless count is the only remaining problem.
        specific = [issue for issue in issues if issue.kind != "count"]
        if specific:
            issues = specific
        status = FILE_FAIL

    return SheetCheck(
        name=sheet.name,
        status=status,
        header_row=sheet.header_row_index + 1,
        column_count=len(headers),
        headers=list(headers),
        issues=issues,
        missing=missing,
        extra=extra,
        out_of_order=out_of_order,
        renamed=renamed,
        duplicates=duplicates,
    )


def check_loaded_file(filename: str, path: str, loaded: LoadedWorkbook) -> FileCheck:
    sheets = [check_sheet(sheet) for sheet in loaded.sheets]
    issues: list[ColumnIssue] = []
    if len(sheets) > 1:
        failing = [sheet.name for sheet in sheets if sheet.status != FILE_PASS]
        if failing:
            issues.append(
                ColumnIssue(
                    kind="sheet",
                    detail=f"{len(failing)} of {len(sheets)} sheets do not match the 63-column Keepa format.",
                )
            )
    status = FILE_PASS if sheets and all(sheet.status == FILE_PASS for sheet in sheets) else FILE_FAIL
    return FileCheck(
        name=PurePosixPath(filename.replace("\\", "/")).name,
        path=path,
        status=status,
        file_type=loaded.file_type,
        issues=issues,
        sheets=sheets,
        correctable=status != FILE_PASS,
    )


def _error_file(filename: str, path: str, message: str) -> FileCheck:
    return FileCheck(
        name=PurePosixPath(filename.replace("\\", "/")).name,
        path=path,
        status=FILE_ERROR,
        file_type=_file_type(filename),
        issues=[ColumnIssue(kind="error", detail=message)],
        correctable=False,
        error=message,
    )


def _check_spreadsheet_bytes(filename: str, raw: bytes, path: str) -> FileCheck:
    try:
        loaded = load_keepa_file(filename, raw)
        return check_loaded_file(filename, path, loaded)
    except KeepaColumnCheckerError as exc:
        return _error_file(filename, path, str(exc))
    except Exception as exc:  # noqa: BLE001
        logger.exception("Keepa column check failed for %s", filename)
        return _error_file(filename, path, f"Could not check this file ({exc}).")


def _check_one_upload(
    filename: str, raw: bytes
) -> tuple[str, str, list[FileCheck], list[SkippedItem]]:
    name = (filename or "upload").strip() or "upload"
    lower = name.lower()
    if not raw:
        raise KeepaColumnCheckerError(f'"{name}" is empty.')
    if len(raw) > MAX_UPLOAD_BYTES:
        raise KeepaColumnCheckerError(
            f'"{name}" is too large (max {MAX_UPLOAD_BYTES // (1024 * 1024)} MB).'
        )

    files: list[FileCheck] = []
    skipped: list[SkippedItem] = []

    if lower.endswith(SPREADSHEET_SUFFIXES):
        files.append(_check_spreadsheet_bytes(name, raw, name))
        return name, _file_type(name), files, skipped

    if lower.endswith(".zip"):
        try:
            archive = zipfile.ZipFile(io.BytesIO(raw))
        except zipfile.BadZipFile as exc:
            raise KeepaColumnCheckerError(f'"{name}" is not a valid ZIP file.') from exc
        with archive:
            members = [member for member in archive.infolist() if not member.is_dir()]
            keepa_members = []
            uncompressed = 0
            for member in members:
                if _is_hidden_zip_member(member.filename):
                    continue
                if not _zip_member_is_safe(member.filename):
                    skipped.append(SkippedItem(member.filename, "Unsafe path inside the ZIP — skipped."))
                    continue
                if not member.filename.lower().endswith(SPREADSHEET_SUFFIXES):
                    skipped.append(SkippedItem(member.filename, "Not a Keepa spreadsheet — skipped."))
                    continue
                if member.file_size > MAX_FILE_BYTES:
                    skipped.append(
                        SkippedItem(
                            member.filename,
                            f"Larger than {MAX_FILE_BYTES // (1024 * 1024)} MB — skipped.",
                        )
                    )
                    continue
                uncompressed += member.file_size
                keepa_members.append(member)
            if not keepa_members:
                raise KeepaColumnCheckerError(
                    f'"{name}" does not contain any .xlsx, .xlsm, .xls, or .csv Keepa files.'
                )
            if len(keepa_members) > MAX_KEEPA_FILES:
                raise KeepaColumnCheckerError(
                    f'"{name}" has {len(keepa_members)} Keepa files; the limit is {MAX_KEEPA_FILES} per upload.'
                )
            if uncompressed > MAX_ZIP_UNCOMPRESSED_BYTES:
                raise KeepaColumnCheckerError(f'"{name}" is too large once unzipped.')
            for member in sorted(keepa_members, key=lambda item: item.filename.lower()):
                try:
                    data = archive.read(member)
                except Exception as exc:  # noqa: BLE001
                    skipped.append(SkippedItem(member.filename, f"Could not be extracted ({exc})."))
                    continue
                files.append(
                    _check_spreadsheet_bytes(
                        PurePosixPath(member.filename.replace("\\", "/")).name,
                        data,
                        member.filename.replace("\\", "/"),
                    )
                )
        return name, "zip", files, skipped

    raise KeepaColumnCheckerError(
        f'"{name}" is not supported. Upload Keepa .xlsx, .xlsm, .xls, .csv files or .zip archives of them.'
    )


def _prefix_batch_paths(
    source_name: str, kind: str, files: list[FileCheck], skipped: list[SkippedItem]
) -> None:
    for item in files:
        if kind == "zip":
            item.path = f"{source_name}/{item.path}"
        else:
            item.path = source_name
    for item in skipped:
        item.name = f"{source_name}/{item.name}" if kind == "zip" else f"{source_name}: {item.name}"


def check_uploads(items: list[tuple[str, bytes]]) -> CheckRun:
    if not items:
        raise KeepaColumnCheckerError("No files were uploaded.")
    total_bytes = sum(len(raw) for _, raw in items)
    if total_bytes > MAX_ZIP_UNCOMPRESSED_BYTES:
        raise KeepaColumnCheckerError(
            f"The selected files are too large together "
            f"(max {MAX_ZIP_UNCOMPRESSED_BYTES // (1024 * 1024)} MB)."
        )

    if len(items) == 1:
        name, kind, files, skipped = _check_one_upload(items[0][0], items[0][1])
        if len(files) > MAX_KEEPA_FILES:
            raise KeepaColumnCheckerError(
                f"This upload has {len(files)} Keepa files; the limit is {MAX_KEEPA_FILES}."
            )
        return CheckRun(
            source_name=name,
            source_kind=kind,
            files=files,
            skipped=skipped,
            checked_at=datetime.now().replace(microsecond=0),
        )

    all_files: list[FileCheck] = []
    all_skipped: list[SkippedItem] = []
    names: list[str] = []
    for filename, raw in items:
        name, kind, files, skipped = _check_one_upload(filename, raw)
        _prefix_batch_paths(name, kind, files, skipped)
        all_files.extend(files)
        all_skipped.extend(skipped)
        names.append(name)
    if len(all_files) > MAX_KEEPA_FILES:
        raise KeepaColumnCheckerError(
            f"This upload has {len(all_files)} Keepa files; the limit is {MAX_KEEPA_FILES}."
        )
    return CheckRun(
        source_name=", ".join(names),
        source_kind="batch",
        files=all_files,
        skipped=all_skipped,
        checked_at=datetime.now().replace(microsecond=0),
    )


def _corrected_headers_and_indexes(sheet: LoadedSheet) -> tuple[list[str], list[Optional[int]]]:
    headers = _trim_trailing_empty(sheet.headers)
    matched = _match_columns(headers)
    mapping: dict[int, Optional[int]] = matched["mapping"]
    output_headers = list(EXPECTED_KEEPA_COLUMNS)
    indexes: list[Optional[int]] = [mapping[i] for i in range(EXPECTED_COLUMN_COUNT)]
    used = {index for index in indexes if index is not None}
    extras = [pos for pos in range(len(headers)) if pos not in used]
    for pos in extras:
        extra_name = headers[pos] or f"(blank column {pos + 1})"
        output_headers.append(extra_name)
        indexes.append(pos)
    return output_headers, indexes


def _corrected_sheet_rows(sheet: LoadedSheet) -> tuple[list[str], list[list[Any]], list[list[Optional[str]]]]:
    headers, indexes = _corrected_headers_and_indexes(sheet)
    rows: list[list[Any]] = []
    formats: list[list[Optional[str]]] = []
    for row_index, row in enumerate(sheet.rows):
        new_row: list[Any] = []
        new_formats: list[Optional[str]] = []
        source_formats = sheet.number_formats[row_index] if row_index < len(sheet.number_formats) else []
        for source_index in indexes:
            if source_index is None:
                new_row.append(None)
                new_formats.append(None)
            else:
                new_row.append(row[source_index] if source_index < len(row) else None)
                new_formats.append(
                    source_formats[source_index] if source_index < len(source_formats) else None
                )
        rows.append(new_row)
        formats.append(new_formats)
    return headers, rows, formats


@dataclass
class _CellSnapshot:
    value: Any = None
    style: Any = None
    hyperlink: Any = None
    comment: Any = None


def _existing_cell(worksheet: Worksheet, row: int, col: int) -> Any:
    return worksheet._cells.get((row, col))


def _snapshot_cell(source: Any) -> Optional[_CellSnapshot]:
    if source is None:
        return None
    snap = _CellSnapshot(value=source.value)
    if getattr(source, "has_style", False):
        snap.style = copy(source._style)
    if getattr(source, "hyperlink", None):
        snap.hyperlink = copy(source.hyperlink)
    if getattr(source, "comment", None):
        snap.comment = copy(source.comment)
    return snap


def _apply_snapshot(target: Any, source: Optional[_CellSnapshot], value: Any) -> None:
    target.value = value
    target.hyperlink = None
    target.comment = None
    if source is None:
        if getattr(target, "has_style", False):
            target._style = StyleArray()
        return
    if source.style is not None:
        target._style = copy(source.style)
    elif getattr(target, "has_style", False):
        target._style = StyleArray()
    if source.hyperlink:
        target.hyperlink = copy(source.hyperlink)
    if source.comment:
        target.comment = copy(source.comment)


def _worksheet_table(worksheet: Worksheet) -> tuple[list[list[Any]], list[list[Optional[str]]]]:
    table: list[list[Any]] = []
    formats: list[list[Optional[str]]] = []
    for row_index, row in enumerate(worksheet.iter_rows(), start=1):
        if row_index > MAX_ROWS_PER_SHEET:
            raise KeepaColumnCheckerError(
                f'Sheet "{worksheet.title}" has more than {MAX_ROWS_PER_SHEET:,} rows.'
            )
        table.append([_cell_value(cell) for cell in row])
        formats.append([getattr(cell, "number_format", None) for cell in row])
    return table, formats


def _correct_xlsx_preserving_format(raw: bytes) -> bytes:
    """Rewrite .xlsx/.xlsm columns while keeping the uploaded workbook formatting."""
    try:
        workbook = load_workbook(io.BytesIO(raw), data_only=False)
    except Exception as exc:  # noqa: BLE001
        raise KeepaColumnCheckerError(f"Could not read the Excel file ({exc}).") from exc

    try:
        corrected_any = False
        for worksheet in workbook.worksheets:
            table, formats = _worksheet_table(worksheet)
            loaded = _sheet_from_table(worksheet.title, table, formats)
            if not loaded:
                continue
            _rewrite_worksheet_preserving_format(worksheet, loaded)
            corrected_any = True
        if not corrected_any:
            raise KeepaColumnCheckerError("No readable Keepa sheet was found to correct.")
        buffer = io.BytesIO()
        workbook.save(buffer)
        return buffer.getvalue()
    finally:
        workbook.close()


def _rewrite_worksheet_preserving_format(worksheet: Worksheet, sheet: LoadedSheet) -> None:
    headers, indexes = _corrected_headers_and_indexes(sheet)
    header_row = sheet.header_row_index + 1
    source_max_row = worksheet.max_row
    source_max_col = max(worksheet.max_column, len(sheet.headers), 1)
    freeze_panes = worksheet.freeze_panes
    had_auto_filter = bool(worksheet.auto_filter.ref)
    header_height = worksheet.row_dimensions[header_row].height
    data_heights = {
        row: worksheet.row_dimensions[row].height
        for row in range(header_row + 1, source_max_row + 1)
        if worksheet.row_dimensions[row].height is not None
    }
    source_widths = {
        col: worksheet.column_dimensions[get_column_letter(col)].width
        for col in range(1, source_max_col + 1)
    }
    source_hidden = {
        col: worksheet.column_dimensions[get_column_letter(col)].hidden
        for col in range(1, source_max_col + 1)
    }
    fallback_header = _snapshot_cell(_existing_cell(worksheet, header_row, 1))

    snapshots: list[list[Optional[_CellSnapshot]]] = []
    for col in range(1, source_max_col + 1):
        snapshots.append(
            [
                _snapshot_cell(_existing_cell(worksheet, row, col))
                for row in range(1, source_max_row + 1)
            ]
        )

    dest_max_row = max(1, len(sheet.rows) + 1)
    dest_max_col = max(len(headers), 1)

    for dest_col, header in enumerate(headers, start=1):
        source_index = indexes[dest_col - 1]
        source_col = (source_index + 1) if source_index is not None else None
        header_style = fallback_header
        if source_col and source_col <= len(snapshots) and header_row <= len(snapshots[source_col - 1]):
            header_style = snapshots[source_col - 1][header_row - 1] or fallback_header
        _apply_snapshot(worksheet.cell(1, dest_col), header_style, header)

        dest_letter = get_column_letter(dest_col)
        if source_col:
            width = source_widths.get(source_col)
            if width is not None:
                worksheet.column_dimensions[dest_letter].width = width
            worksheet.column_dimensions[dest_letter].hidden = bool(source_hidden.get(source_col))

        for data_offset, _row in enumerate(sheet.rows):
            dest_row = data_offset + 2
            source_row = header_row + 1 + data_offset
            style_cell = None
            value = None
            if source_col and source_col <= len(snapshots) and source_row <= len(snapshots[source_col - 1]):
                style_cell = snapshots[source_col - 1][source_row - 1]
                value = style_cell.value if style_cell is not None else None
            elif source_index is not None and data_offset < len(sheet.rows):
                row_values = sheet.rows[data_offset]
                value = row_values[source_index] if source_index < len(row_values) else None
            _apply_snapshot(worksheet.cell(dest_row, dest_col), style_cell, value)

    for col in range(dest_max_col + 1, source_max_col + 1):
        for row in range(1, source_max_row + 1):
            existing = _existing_cell(worksheet, row, col)
            if existing is not None:
                _apply_snapshot(existing, None, None)
        leftover = get_column_letter(col)
        if leftover in worksheet.column_dimensions:
            del worksheet.column_dimensions[leftover]

    for row in range(dest_max_row + 1, source_max_row + 1):
        for col in range(1, dest_max_col + 1):
            existing = _existing_cell(worksheet, row, col)
            if existing is not None:
                _apply_snapshot(existing, None, None)

    if header_height is not None:
        worksheet.row_dimensions[1].height = header_height
    for source_row, height in data_heights.items():
        dest_row = source_row - header_row + 1
        if dest_row >= 2:
            worksheet.row_dimensions[dest_row].height = height

    worksheet.freeze_panes = freeze_panes
    if had_auto_filter:
        last_row = max(1, len(sheet.rows) + 1)
        worksheet.auto_filter.ref = f"A1:{get_column_letter(len(headers))}{last_row}"
    else:
        worksheet.auto_filter.ref = None


def _write_xlsx(loaded: LoadedWorkbook) -> bytes:
    workbook = Workbook()
    default = workbook.active
    workbook.remove(default)

    for sheet in loaded.sheets:
        headers, rows, formats = _corrected_sheet_rows(sheet)
        worksheet: Worksheet = workbook.create_sheet(title=_safe_sheet_title(sheet.name, workbook.sheetnames))
        for col, header in enumerate(headers, start=1):
            worksheet.cell(1, col, header)
        for row_idx, row in enumerate(rows, start=2):
            row_formats = formats[row_idx - 2] if row_idx - 2 < len(formats) else []
            for col, value in enumerate(row, start=1):
                cell = worksheet.cell(row_idx, col, value)
                fmt = row_formats[col - 1] if col - 1 < len(row_formats) else None
                if fmt and fmt != "General":
                    cell.number_format = fmt

    if not workbook.sheetnames:
        workbook.create_sheet("Sheet1")
    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


def _safe_sheet_title(name: str, existing: Iterable[str]) -> str:
    cleaned = re.sub(r'[:\\/?*\[\]]', " ", name or "Sheet1").strip() or "Sheet1"
    cleaned = cleaned[:31]
    candidate = cleaned
    suffix = 2
    existing_set = set(existing)
    while candidate in existing_set:
        tail = f" {suffix}"
        candidate = (cleaned[: 31 - len(tail)] + tail).strip()
        suffix += 1
    return candidate


def _write_csv(loaded: LoadedWorkbook) -> bytes:
    sheet = loaded.sheets[0]
    headers, rows, _formats = _corrected_sheet_rows(sheet)
    buffer = io.StringIO()
    writer = csv.writer(buffer, dialect=loaded.csv_dialect or csv.excel, lineterminator="\n")
    writer.writerow(headers)
    for row in rows:
        writer.writerow([_csv_value(value) for value in row])
    encoding = "utf-8-sig" if loaded.csv_encoding in {"utf-8-sig", "utf-8"} else loaded.csv_encoding
    return buffer.getvalue().encode(encoding, errors="replace")


def _csv_value(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, datetime):
        if value.hour or value.minute or value.second:
            return value.strftime("%Y-%m-%d %H:%M:%S")
        return value.strftime("%Y-%m-%d")
    return str(value)


def corrected_filename(original: str) -> str:
    path = PurePosixPath(original.replace("\\", "/"))
    suffix = path.suffix.lower()
    stem = path.stem or "keepa"
    if suffix == ".csv":
        return f"{stem} corrected.csv"
    return f"{stem} corrected.xlsx"


def correct_keepa_file(filename: str, raw: bytes) -> CorrectedFile:
    loaded = load_keepa_file(filename, raw)
    if loaded.file_type == "csv":
        return CorrectedFile(
            filename=corrected_filename(filename),
            content=_write_csv(loaded),
            media_type=_CSV_MEDIA,
        )
    if loaded.file_type in {"xlsx", "xlsm"}:
        content = _correct_xlsx_preserving_format(raw)
    else:
        content = _write_xlsx(loaded)
    return CorrectedFile(
        filename=corrected_filename(filename),
        content=content,
        media_type=_XLSX_MEDIA,
    )


def _extract_targets(
    items: list[tuple[str, bytes]],
) -> list[tuple[str, str, bytes]]:
    """Return ``(path, filename, bytes)`` for every Keepa spreadsheet in the uploads."""
    extracted: list[tuple[str, str, bytes]] = []
    batch = len(items) > 1
    for filename, raw in items:
        name = (filename or "upload").strip() or "upload"
        lower = name.lower()
        if lower.endswith(SPREADSHEET_SUFFIXES):
            extracted.append((name, name, raw))
            continue
        if not lower.endswith(".zip"):
            raise KeepaColumnCheckerError(
                f'"{name}" is not supported. Upload Keepa .xlsx, .xlsm, .xls, .csv files or .zip archives of them.'
            )
        try:
            archive = zipfile.ZipFile(io.BytesIO(raw))
        except zipfile.BadZipFile as extra:
            raise KeepaColumnCheckerError(f'"{name}" is not a valid ZIP file.') from extra
        with archive:
            for member in archive.infolist():
                if member.is_dir() or _is_hidden_zip_member(member.filename):
                    continue
                if not _zip_member_is_safe(member.filename):
                    continue
                if not member.filename.lower().endswith(SPREADSHEET_SUFFIXES):
                    continue
                member_path = member.filename.replace("\\", "/")
                path = f"{name}/{member_path}" if batch else member_path
                extracted.append(
                    (
                        path,
                        PurePosixPath(member_path).name,
                        archive.read(member),
                    )
                )
    if not extracted:
        raise KeepaColumnCheckerError("No Keepa spreadsheets were found to correct.")
    return extracted


def _unique_zip_name(name: str, used: set[str]) -> str:
    candidate = name
    stem = PurePosixPath(name).stem
    suffix = PurePosixPath(name).suffix
    index = 2
    while candidate.lower() in used:
        candidate = f"{stem} {index}{suffix}"
        index += 1
    used.add(candidate.lower())
    return candidate


def correct_uploads(
    items: list[tuple[str, bytes]],
    paths: Optional[Sequence[str]] = None,
) -> CorrectedFile:
    extracted = _extract_targets(items)
    wanted = {path.replace("\\", "/") for path in paths} if paths else None
    selected: list[tuple[str, str, bytes]] = []
    for path, filename, raw in extracted:
        if wanted is not None and path not in wanted and filename not in wanted:
            continue
        selected.append((path, filename, raw))
    if not selected:
        raise KeepaColumnCheckerError("None of the requested files were found in the upload.")

    corrected: list[CorrectedFile] = []
    for _path, filename, raw in selected:
        try:
            corrected.append(correct_keepa_file(filename, raw))
        except KeepaColumnCheckerError as extra:
            raise KeepaColumnCheckerError(f'Could not correct "{filename}": {extra}') from extra

    if len(corrected) == 1:
        return corrected[0]

    used: set[str] = set()
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for item in corrected:
            archive.writestr(_unique_zip_name(item.filename, used), item.content)
    stamp = datetime.now().strftime("%Y-%m-%d")
    return CorrectedFile(
        filename=f"Keepa corrected files {stamp}.zip",
        content=buffer.getvalue(),
        media_type=_ZIP_MEDIA,
    )
