"""Tests for Pack List and Manifest Generator packing-sheet → STA zip conversion."""
from __future__ import annotations

import zipfile
from datetime import date
from io import BytesIO
from pathlib import Path

import openpyxl
import pytest

from app.services.pack_list_manifest_generator import (
    TEMPLATE_SHEET_NAME,
    ZIP_FILENAME,
    build_pack_list_manifest_zip,
    format_manifest_date,
    workbook_filename,
)

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "pack_list_manifest_generator"
SAMPLE_INPUT = FIXTURES / "input.xlsx"
SAMPLE_ZIP = FIXTURES / "expected.zip"
SAMPLE_DATE = date(2026, 12, 22)

pytestmark = pytest.mark.skipif(
    not SAMPLE_INPUT.exists() or not SAMPLE_ZIP.exists(),
    reason="Pack List and Manifest Generator fixtures not present",
)

EXPECTED_NAMES = [
    "ZSP OPT 1 12.22.26.xlsx",
    "ZSP OPT 2 12.22.26.xlsx",
    "ZSP PLC 1 12.22.26.xlsx",
    "ZSP PLC 2 12.22.26.xlsx",
]


def _load_template(xlsx_bytes: bytes):
    wb = openpyxl.load_workbook(BytesIO(xlsx_bytes), data_only=False)
    assert wb.sheetnames == [
        "Instructions",
        "Data definitions",
        TEMPLATE_SHEET_NAME,
        "Create workflow \u2013 example",
    ]
    assert wb.active.title == TEMPLATE_SHEET_NAME
    return wb


def _template_items(ws) -> list[tuple[str, int]]:
    items: list[tuple[str, int]] = []
    for row in range(9, (ws.max_row or 8) + 1):
        sku = ws.cell(row, 1).value
        qty = ws.cell(row, 2).value
        if sku is None:
            continue
        items.append((str(sku), int(qty)))
    return items


def _header_values(ws) -> list[object]:
    return [ws.cell(8, col).value for col in range(1, 11)]


def test_format_manifest_date_no_padding():
    assert format_manifest_date(SAMPLE_DATE) == "12.22.26"
    assert format_manifest_date(date(2026, 7, 24)) == "7.24.26"


def test_workbook_filename_matches_sample_pattern():
    assert workbook_filename("ZSP", "OPT", 1, "12.22.26") == "ZSP OPT 1 12.22.26.xlsx"
    assert workbook_filename("ZSP", "PLC", 2, "12.22.26") == "ZSP PLC 2 12.22.26.xlsx"


def test_sample_input_matches_sample_zip():
    result = build_pack_list_manifest_zip(SAMPLE_INPUT.read_bytes(), when=SAMPLE_DATE)
    assert result.zip_filename == ZIP_FILENAME == "AMZ MANIFEST OUTPUT.zip"
    assert result.file_count == 4
    assert result.primary_vendor == "ZSP"
    assert result.filenames == EXPECTED_NAMES

    with zipfile.ZipFile(BytesIO(result.zip_bytes)) as got_zip, zipfile.ZipFile(SAMPLE_ZIP) as exp_zip:
        assert set(got_zip.namelist()) == set(exp_zip.namelist()) == set(EXPECTED_NAMES)
        for name in EXPECTED_NAMES:
            got_wb = _load_template(got_zip.read(name))
            exp_wb = _load_template(exp_zip.read(name))
            try:
                got_ws = got_wb[TEMPLATE_SHEET_NAME]
                exp_ws = exp_wb[TEMPLATE_SHEET_NAME]
                assert _header_values(got_ws) == _header_values(exp_ws)
                assert got_ws["A1"].value == exp_ws["A1"].value
                assert got_ws["A3"].value == "Default prep owner"
                assert got_ws["B3"].value == "Seller"
                assert got_ws["A4"].value == "Default labeling owner"
                assert got_ws["B4"].value == "Seller"
                assert _template_items(got_ws) == _template_items(exp_ws), f"SKU/qty mismatch in {name}"
                assert got_ws.max_row == exp_ws.max_row

                is_plc = " PLC " in name
                for row in range(9, exp_ws.max_row + 1):
                    got_sku = got_ws.cell(row, 1)
                    got_qty = got_ws.cell(row, 2)
                    exp_sku = exp_ws.cell(row, 1)
                    exp_qty = exp_ws.cell(row, 2)
                    assert got_sku.font.name == exp_sku.font.name
                    assert got_sku.font.size == exp_sku.font.size
                    assert got_qty.font.name == exp_qty.font.name
                    assert got_qty.font.size == exp_qty.font.size
                    assert got_sku.number_format == exp_sku.number_format
                    assert got_qty.number_format == exp_qty.number_format
                    assert got_sku.alignment.horizontal == exp_sku.alignment.horizontal
                    assert got_sku.alignment.vertical == exp_sku.alignment.vertical
                    assert got_qty.alignment.horizontal == exp_qty.alignment.horizontal
                    assert got_qty.alignment.vertical == exp_qty.alignment.vertical
                    if is_plc:
                        assert got_sku.font.name == "Arial"
                        assert got_sku.font.size == 8
                    else:
                        assert got_sku.font.name == "Calibri"
                        assert got_sku.font.size == 11
                        assert got_sku.number_format == "@"
                        assert got_sku.alignment.horizontal == "center"
                        assert got_sku.alignment.vertical == "center"

                for sheet_name in ("Instructions", "Data definitions", "Create workflow \u2013 example"):
                    got_sheet = got_wb[sheet_name]
                    exp_sheet = exp_wb[sheet_name]
                    assert got_sheet.max_row == exp_sheet.max_row
                    assert got_sheet.max_column == exp_sheet.max_column
                    for r in range(1, exp_sheet.max_row + 1):
                        for c in range(1, exp_sheet.max_column + 1):
                            assert got_sheet.cell(r, c).value == exp_sheet.cell(r, c).value, (
                                f"{name} {sheet_name} {got_sheet.cell(r, c).coordinate}"
                            )

                for col, dim in exp_ws.column_dimensions.items():
                    assert got_ws.column_dimensions[col].width == dim.width
            finally:
                got_wb.close()
                exp_wb.close()
