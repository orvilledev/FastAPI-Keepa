"""Keepa Column Checker: reference layout, discrepancy flags, and correction."""
from __future__ import annotations

import csv
import io
import zipfile
from pathlib import Path

from openpyxl import Workbook, load_workbook

from app.services.keepa_column_checker import (
    EXPECTED_COLUMN_COUNT,
    EXPECTED_KEEPA_COLUMNS,
    FILE_FAIL,
    FILE_PASS,
    check_uploads,
    correct_uploads,
)

FIXTURE = (
    Path(__file__).resolve().parents[1]
    / "fixtures"
    / "keepa_column_checker"
    / "TEV Keepa 12.30.26.xlsx"
)


def _xlsx_bytes(headers, rows=None, sheet_name="Keepa") -> bytes:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = sheet_name
    sheet.append(list(headers))
    for row in rows or []:
        sheet.append(list(row))
    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


def _csv_bytes(headers, rows=None) -> bytes:
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(list(headers))
    for row in rows or []:
        writer.writerow(list(row))
    return buffer.getvalue().encode("utf-8-sig")


def _sample_row():
    row = [""] * EXPECTED_COLUMN_COUNT
    row[0] = "198605611698"
    row[1] = "Teva"
    row[2] = "Sample sandal"
    row[11] = "B0FB9R3V8B"
    return row


def test_reference_file_has_exactly_the_63_keepa_columns():
    assert EXPECTED_COLUMN_COUNT == 63
    assert FIXTURE.exists()
    result = check_uploads([(FIXTURE.name, FIXTURE.read_bytes())])
    payload = result.to_dict()
    assert payload["summary"]["passed"] == 1
    assert payload["summary"]["failed"] == 0
    file = payload["files"][0]
    assert file["status"] == FILE_PASS
    assert file["sheets"][0]["headers"] == list(EXPECTED_KEEPA_COLUMNS)
    assert file["sheets"][0]["column_count"] == 63
    assert file["correctable"] is False


def test_exact_headers_pass_even_with_a_trailing_empty_column():
    headers = list(EXPECTED_KEEPA_COLUMNS) + [""]
    raw = _xlsx_bytes(headers, [_sample_row() + [""]])
    result = check_uploads([("ok.xlsx", raw)])
    assert result.files[0].status == FILE_PASS


def test_reordered_columns_are_flagged_and_corrected():
    headers = list(EXPECTED_KEEPA_COLUMNS)
    headers[1], headers[2] = headers[2], headers[1]
    row = _sample_row()
    row[1], row[2] = row[2], row[1]
    raw = _xlsx_bytes(headers, [row])

    checked = check_uploads([("swapped.xlsx", raw)]).files[0]
    assert checked.status == FILE_FAIL
    assert "Brand" in checked.sheets[0].out_of_order
    assert "Title" in checked.sheets[0].out_of_order

    corrected = correct_uploads([("swapped.xlsx", raw)])
    workbook = load_workbook(io.BytesIO(corrected.content))
    sheet = workbook.active
    assert [cell.value for cell in sheet[1]][:63] == list(EXPECTED_KEEPA_COLUMNS)
    assert sheet.cell(2, 2).value == "Teva"
    assert sheet.cell(2, 3).value == "Sample sandal"


def test_extra_columns_are_moved_to_the_end():
    headers = list(EXPECTED_KEEPA_COLUMNS)
    headers.insert(2, "Warehouse Note")
    row = _sample_row()
    row.insert(2, "keep-me")
    raw = _xlsx_bytes(headers, [row])

    checked = check_uploads([("extra.xlsx", raw)]).files[0]
    assert checked.status == FILE_FAIL
    assert "Warehouse Note" in checked.sheets[0].extra

    corrected = correct_uploads([("extra.xlsx", raw)])
    workbook = load_workbook(io.BytesIO(corrected.content))
    sheet = workbook.active
    values = [cell.value for cell in sheet[1]]
    assert values[:63] == list(EXPECTED_KEEPA_COLUMNS)
    assert values[63] == "Warehouse Note"
    assert sheet.cell(2, 3).value == "Sample sandal"
    assert sheet.cell(2, 64).value == "keep-me"


def test_missing_columns_are_inserted_empty():
    headers = [name for name in EXPECTED_KEEPA_COLUMNS if name != "Brand"]
    row = _sample_row()
    del row[1]
    raw = _xlsx_bytes(headers, [row])

    checked = check_uploads([("missing.xlsx", raw)]).files[0]
    assert checked.status == FILE_FAIL
    assert "Brand" in checked.sheets[0].missing

    corrected = correct_uploads([("missing.xlsx", raw)])
    workbook = load_workbook(io.BytesIO(corrected.content))
    sheet = workbook.active
    assert [cell.value for cell in sheet[1]][:63] == list(EXPECTED_KEEPA_COLUMNS)
    assert sheet.cell(2, 2).value is None
    assert sheet.cell(2, 3).value == "Sample sandal"


def test_renamed_dimension_header_is_flagged_and_mapped():
    headers = list(EXPECTED_KEEPA_COLUMNS)
    headers[46] = "Package: Dimension (in3)"
    raw = _xlsx_bytes(headers, [_sample_row()])
    checked = check_uploads([("alias.xlsx", raw)]).files[0]
    assert checked.status == FILE_FAIL
    assert "Package: Dimension (in³)" in checked.sheets[0].renamed

    corrected = correct_uploads([("alias.xlsx", raw)])
    workbook = load_workbook(io.BytesIO(corrected.content))
    assert workbook.active.cell(1, 47).value == "Package: Dimension (in³)"


def test_csv_is_checked_and_corrected():
    headers = list(EXPECTED_KEEPA_COLUMNS)
    headers.append("Buyer Notes")
    row = _sample_row() + ["note"]
    raw = _csv_bytes(headers, [row])
    checked = check_uploads([("keepa.csv", raw)]).files[0]
    assert checked.status == FILE_FAIL
    corrected = correct_uploads([("keepa.csv", raw)])
    assert corrected.filename.endswith(".csv")
    text = corrected.content.decode("utf-8-sig")
    reader = csv.reader(io.StringIO(text))
    out_headers = next(reader)
    out_row = next(reader)
    assert out_headers[:63] == list(EXPECTED_KEEPA_COLUMNS)
    assert out_headers[63] == "Buyer Notes"
    assert out_row[0] == "198605611698"
    assert out_row[63] == "note"


def test_zip_with_mixed_files_reports_each_spreadsheet():
    good = _xlsx_bytes(EXPECTED_KEEPA_COLUMNS, [_sample_row()])
    bad_headers = list(EXPECTED_KEEPA_COLUMNS)
    bad_headers.append("Extra")
    bad = _xlsx_bytes(bad_headers, [_sample_row() + ["x"]])
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("good.xlsx", good)
        archive.writestr("nested/bad.xlsx", bad)
        archive.writestr("readme.txt", "skip me")
    result = check_uploads([("keepa.zip", buffer.getvalue())]).to_dict()
    assert result["summary"]["total"] == 2
    assert result["summary"]["passed"] == 1
    assert result["summary"]["failed"] == 1
    assert result["summary"]["skipped"] == 1

    corrected = correct_uploads([("keepa.zip", buffer.getvalue())], ["nested/bad.xlsx"])
    workbook = load_workbook(io.BytesIO(corrected.content))
    assert [cell.value for cell in workbook.active[1]][:63] == list(EXPECTED_KEEPA_COLUMNS)
    assert workbook.active.cell(1, 64).value == "Extra"


def test_multiple_uploads_can_be_corrected_into_a_zip():
    first = _xlsx_bytes(list(EXPECTED_KEEPA_COLUMNS) + ["A"], [_sample_row() + ["1"]])
    second = _xlsx_bytes(list(reversed(EXPECTED_KEEPA_COLUMNS)), [list(reversed(_sample_row()))])
    corrected = correct_uploads([("one.xlsx", first), ("two.xlsx", second)])
    assert corrected.filename.endswith(".zip")
    with zipfile.ZipFile(io.BytesIO(corrected.content)) as archive:
        names = archive.namelist()
        assert "one corrected.xlsx" in names
        assert "two corrected.xlsx" in names
        workbook = load_workbook(io.BytesIO(archive.read("two corrected.xlsx")))
        assert workbook.active.cell(2, 1).value == "198605611698"
        assert workbook.active.cell(2, 12).value == "B0FB9R3V8B"
