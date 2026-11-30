"""OBZ #2 Shipment Pack List by Carton → Box Contents + Dimension, including the FBAOBZ1SP111626 sample."""
from __future__ import annotations

import io
from pathlib import Path

import pytest
from openpyxl import Workbook, load_workbook

from app.services.fba_box_contents_obz2 import (
    FbaBoxContentsObz2Error,
    generate_fba_box_contents_obz2,
    normalize_upc,
)

SAMPLE_INPUT = Path(r"c:\Users\Administrator\Downloads\FBAOBZ1SP111626.xlsx")
SAMPLE_OUTPUT = Path(r"c:\Users\Administrator\Downloads\FBAOBZ1SP111626 Box Contents.xlsx")


def _carton(sheet, row: int, number: int, weight: str, size: str) -> None:
    sheet.cell(row, 1, f"Carton  {number}")
    sheet.cell(row, 4, f"Weight: {weight} LB")
    sheet.cell(row, 7, "SSCC: 00008196181768730780")
    sheet.cell(row, 12, f"PIN: {size}")
    for column, label in ((1, "PO"), (3, "Pick No."), (7, "UPC/GTIN"), (13, "Qty")):
        sheet.cell(row + 1, column, label)


def _item(sheet, row: int, upc: str, qty: int) -> None:
    sheet.cell(row, 1, "FBAOBZTEST")
    sheet.cell(row, 3, "PLOB00000001")
    sheet.cell(row, 7, upc)
    sheet.cell(row, 13, qty)


def _pack_list_bytes(*, cartons_total: int = 2, qty_total: int = 4) -> bytes:
    workbook = Workbook()
    sheet = workbook.active
    sheet["A1"] = "Packing Slip"
    sheet["A6"] = "Cartons"
    sheet["C6"] = "Weight"
    sheet["E6"] = "Qty"
    sheet["A7"] = cartons_total
    sheet["C7"] = "40.50"
    sheet["E7"] = qty_total
    _carton(sheet, 9, 1, "30.00", "24x20x16")
    _item(sheet, 11, "00840127862033", 2)
    _item(sheet, 12, "00840127862033", 1)
    _carton(sheet, 13, 2, "10.50", "20x14x12")
    _item(sheet, 15, "810918010035", 1)
    output = io.BytesIO()
    workbook.save(output)
    return output.getvalue()


def test_normalize_upc_stays_text_and_trims_padded_gtin_to_12_digits():
    assert normalize_upc("00840127862033") == "840127862033"
    assert normalize_upc("012345678905") == "012345678905"
    assert normalize_upc(848489005501) == "848489005501"
    assert isinstance(normalize_upc(848489005501), str)


def test_missing_carton_is_rejected():
    workbook = Workbook()
    workbook.active["A1"] = "Packing Slip"
    raw = io.BytesIO()
    workbook.save(raw)
    with pytest.raises(FbaBoxContentsObz2Error, match="Carton"):
        generate_fba_box_contents_obz2(raw.getvalue(), "empty.xlsx")


def test_summary_qty_mismatch_is_rejected():
    with pytest.raises(FbaBoxContentsObz2Error, match="Qty 9"):
        generate_fba_box_contents_obz2(_pack_list_bytes(qty_total=9), "slip.xlsx")


def test_summary_carton_mismatch_is_rejected():
    with pytest.raises(FbaBoxContentsObz2Error, match="3 cartons"):
        generate_fba_box_contents_obz2(_pack_list_bytes(cartons_total=3), "slip.xlsx")


def test_box_contents_pivot_and_dimension():
    result = generate_fba_box_contents_obz2(_pack_list_bytes(), "slip.xlsx")
    assert result.filename == "FBAOBZTEST Box Contents.xlsx"
    assert result.shipment_id == "FBAOBZTEST"
    assert result.row_count == 3
    assert result.box_count == 2
    assert result.upc_count == 2
    assert result.total_qty == 4

    workbook = load_workbook(io.BytesIO(result.file_bytes))
    assert workbook.sheetnames == ["Box Contents", "Dimension"]
    assert workbook.active.title == "Dimension"

    sheet = workbook["Box Contents"]
    assert [sheet.cell(1, c).value for c in range(1, 4)] == ["Box Number", "UPC", "Qty"]
    assert sheet["A2"].value == 1 and sheet["A2"].data_type == "n"
    assert sheet["B2"].value == "840127862033" and sheet["B2"].data_type == "s"
    assert sheet["C2"].value == 2 and sheet["C2"].data_type == "n"
    assert sheet["B3"].value == "840127862033"
    assert sheet["C3"].value == 1
    assert sheet["A4"].value == 2
    assert sheet["B4"].value == "810918010035"
    assert sheet["B5"].value == "Total"
    assert sheet["B5"].font.bold is True
    assert sheet["C5"].value == 4
    assert sheet["C5"].data_type == "n"

    assert len(sheet._pivots) == 1
    pivot = sheet._pivots[0]
    assert pivot.location.ref == "H1:K5"
    assert pivot.cache.cacheSource.worksheetSource.ref == "A1:C4"
    assert sheet["H1"].value == "Sum of Qty"
    assert sheet["I1"].value == "Column Labels"
    assert sheet["H2"].value == "Row Labels"
    assert sheet["I2"].value == 1
    assert sheet["J2"].value == 2
    assert sheet["K2"].value == "Grand Total"
    assert sheet["H3"].value == "810918010035"
    assert sheet["I3"].value is None
    assert sheet["J3"].value == 1
    assert sheet["K3"].value == 1
    assert sheet["H4"].value == "840127862033"
    assert sheet["I4"].value == 3
    assert sheet["K4"].value == 3
    assert sheet["H5"].value == "Grand Total"
    assert [sheet.cell(5, c).value for c in range(9, 12)] == [3, 1, 4]

    dimension = workbook["Dimension"]
    assert [dimension.cell(1, c).value for c in range(1, 6)] == [
        "Box Number", "Weight", "Length", "Width", "Height",
    ]
    assert [dimension.cell(2, c).value for c in range(1, 6)] == [1, 30, 24, 20, 16]
    assert [dimension.cell(3, c).value for c in range(1, 6)] == [2, 10.5, 20, 14, 12]
    assert dimension["A1"].font.bold is True


def test_carton_without_weight_is_rejected():
    workbook = load_workbook(io.BytesIO(_pack_list_bytes()))
    workbook.active["D13"] = None
    raw = io.BytesIO()
    workbook.save(raw)
    with pytest.raises(FbaBoxContentsObz2Error, match="Carton 2 is missing its weight"):
        generate_fba_box_contents_obz2(raw.getvalue(), "slip.xlsx")


@pytest.mark.skipif(
    not SAMPLE_INPUT.is_file() or not SAMPLE_OUTPUT.is_file(),
    reason="Oboz #2 sample workbooks are not on this machine",
)
def test_fbaobz1sp111626_matches_the_sample_workbook():
    result = generate_fba_box_contents_obz2(SAMPLE_INPUT.read_bytes(), SAMPLE_INPUT.name)
    assert result.filename == SAMPLE_OUTPUT.name
    assert result.shipment_id == "FBAOBZ1SP111626"
    assert result.row_count == 15
    assert result.box_count == 4
    assert result.upc_count == 14
    assert result.total_qty == 20

    actual_book = load_workbook(io.BytesIO(result.file_bytes))
    expected_book = load_workbook(SAMPLE_OUTPUT)
    assert actual_book.sheetnames == expected_book.sheetnames
    assert actual_book.active.title == expected_book.active.title

    mismatches: list[str] = []
    for name in expected_book.sheetnames:
        actual = actual_book[name]
        expected = expected_book[name]
        for row in range(1, expected.max_row + 1):
            for column in range(1, expected.max_column + 1):
                got = actual.cell(row, column)
                want = expected.cell(row, column)
                where = f"{name}!{got.coordinate}"
                if got.value != want.value or (
                    got.value is not None and got.data_type != want.data_type
                ):
                    mismatches.append(
                        f"{where}: got {got.value!r}/{got.data_type} "
                        f"want {want.value!r}/{want.data_type}"
                    )
                elif got.value is not None:
                    if bool(got.font.bold) != bool(want.font.bold):
                        mismatches.append(f"{where}: bold {got.font.bold} != {want.font.bold}")
                    if got.font.name != want.font.name or got.font.sz != want.font.sz:
                        mismatches.append(f"{where}: font {got.font.name} {got.font.sz}")
                    if (got.alignment.horizontal or None) != (want.alignment.horizontal or None):
                        mismatches.append(
                            f"{where}: align {got.alignment.horizontal!r} "
                            f"!= {want.alignment.horizontal!r}"
                        )
                    if got.number_format != want.number_format:
                        mismatches.append(f"{where}: format {got.number_format!r}")
                    if got.pivotButton != want.pivotButton:
                        mismatches.append(f"{where}: pivot button {got.pivotButton}")
    assert mismatches == []

    actual_pivot = actual_book["Box Contents"]._pivots[0]
    expected_pivot = expected_book["Box Contents"]._pivots[0]
    assert actual_pivot.location.ref == expected_pivot.location.ref
    assert (
        actual_pivot.cache.cacheSource.worksheetSource.ref
        == expected_pivot.cache.cacheSource.worksheetSource.ref
    )
    assert actual_pivot.dataFields[0].name == expected_pivot.dataFields[0].name
