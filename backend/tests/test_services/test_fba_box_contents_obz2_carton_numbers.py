"""OBZ #2 Carton Numbers: Oboz pack lists -> one tab per shipment (SSCC text + box number)."""
from __future__ import annotations

import io
import zipfile
from pathlib import Path

import pytest
from openpyxl import Workbook, load_workbook

from app.services.fba_box_contents_obz2_carton_numbers import (
    FbaBoxContentsObz2CartonNumbersError,
    generate_obz2_carton_numbers,
)

SAMPLE_INPUT = Path(
    r"c:\Users\Administrator\Downloads\FW__EXTERNALRE__EXTERNALRE__EXTERNALRE__EXTERNALRE__EXTERNALRE__EXTERNALRE__EXTERNALNovember_Bulk_Estimate\FBA19X3R71TS.xlsx"
)
SAMPLE_OUTPUT = Path(r"c:\Users\Administrator\Downloads\Carton Numbers.xlsx")


def _pack_list(po: str, ssccs: list[str | int | None], *, cartons_total: int | None = None) -> bytes:
    workbook = Workbook()
    sheet = workbook.active
    sheet["A1"] = "Packing Slip"
    sheet["A6"] = "Cartons"
    sheet["E6"] = "Qty"
    sheet["A7"] = len(ssccs) if cartons_total is None else cartons_total
    sheet["E7"] = len(ssccs)
    row = 9
    for number, sscc in enumerate(ssccs, start=1):
        sheet.cell(row, 1, f"Carton  {number}")
        sheet.cell(row, 4, "Weight: 10.00 LB")
        if sscc is not None:
            sheet.cell(row, 7, sscc if isinstance(sscc, int) else f"SSCC: {sscc}")
        for column, label in ((1, "PO"), (3, "Pick No."), (7, "UPC/GTIN"), (13, "Qty")):
            sheet.cell(row + 1, column, label)
        sheet.cell(row + 2, 1, po)
        sheet.cell(row + 2, 7, "00840127862033")
        sheet.cell(row + 2, 13, 1)
        row += 4
    output = io.BytesIO()
    workbook.save(output)
    return output.getvalue()


def test_single_file_one_tab_with_text_sscc_and_box_numbers():
    ssccs = ["00008196181768730780", "00008196181768730797"]
    result = generate_obz2_carton_numbers([("slip.xlsx", _pack_list("FBATEST1", ssccs))])
    assert result.filename == "Carton Numbers.xlsx"
    assert result.shipment_count == 1
    assert result.box_count == 2
    assert result.skipped_count == 0

    workbook = load_workbook(io.BytesIO(result.file_bytes))
    assert workbook.sheetnames == ["FBATEST1"]
    sheet = workbook["FBATEST1"]
    assert sheet["A1"].value == "Original Carton" and sheet["A1"].font.bold is True
    assert sheet["C1"].value == "Box Number" and sheet["C1"].font.bold is True
    assert sheet["B1"].value is None
    for index, sscc in enumerate(ssccs, start=2):
        assert sheet.cell(index, 1).value == "Carton#:"
        assert sheet.cell(index, 2).value == sscc
        assert sheet.cell(index, 2).data_type == "s"
        assert sheet.cell(index, 2).number_format == "@"
        assert sheet.cell(index, 3).value == index - 1
        assert sheet.cell(index, 3).data_type == "n"
    assert sheet.max_row == 3


def test_multiple_files_get_separate_tabs_in_upload_order():
    uploads = [
        ("b.xlsx", _pack_list("FBAB", ["00000000000000000002"])),
        ("a.xlsx", _pack_list("FBAA", ["00000000000000000001", "00000000000000000003"])),
    ]
    result = generate_obz2_carton_numbers(uploads)
    assert result.shipment_count == 2
    assert result.box_count == 3
    workbook = load_workbook(io.BytesIO(result.file_bytes))
    assert workbook.sheetnames == ["FBAB", "FBAA"]
    assert workbook.active.title == "FBAB"
    assert workbook["FBAA"]["B3"].value == "00000000000000000003"
    assert workbook["FBAA"]["C3"].value == 2


def test_zip_and_lock_files_are_handled():
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, "w") as bundle:
        bundle.writestr("one.xlsx", _pack_list("FBAZIP1", ["00000000000000000009"]))
        bundle.writestr("notes.txt", "ignore me")
    result = generate_obz2_carton_numbers(
        [("bundle.zip", archive.getvalue()), ("~$FBAZIP1.xlsx", b"\x01" * 16)]
    )
    assert result.shipment_count == 1
    assert result.skipped_count == 2


def test_duplicate_shipment_is_rejected():
    raw = _pack_list("FBADUP", ["00000000000000000001"])
    with pytest.raises(FbaBoxContentsObz2CartonNumbersError, match="FBADUP"):
        generate_obz2_carton_numbers([("a.xlsx", raw), ("b.xlsx", raw)])


def test_missing_sscc_is_rejected():
    with pytest.raises(FbaBoxContentsObz2CartonNumbersError, match="no SSCC"):
        generate_obz2_carton_numbers([("slip.xlsx", _pack_list("FBANOSSCC", [None]))])


def test_numeric_sscc_is_rejected():
    with pytest.raises(FbaBoxContentsObz2CartonNumbersError):
        generate_obz2_carton_numbers([("slip.xlsx", _pack_list("FBANUM", [8196181768730780]))])


def test_summary_carton_mismatch_is_rejected():
    raw = _pack_list("FBAMIS", ["00000000000000000001"], cartons_total=3)
    with pytest.raises(FbaBoxContentsObz2CartonNumbersError, match="3 cartons"):
        generate_obz2_carton_numbers([("slip.xlsx", raw)])


def test_file_without_cartons_is_rejected():
    workbook = Workbook()
    workbook.active["A1"] = "Packing Slip"
    raw = io.BytesIO()
    workbook.save(raw)
    with pytest.raises(FbaBoxContentsObz2CartonNumbersError, match="Carton"):
        generate_obz2_carton_numbers([("empty.xlsx", raw.getvalue())])


@pytest.mark.skipif(
    not (SAMPLE_INPUT.exists() and SAMPLE_OUTPUT.exists()),
    reason="sample files not available",
)
def test_matches_user_sample_values_and_types():
    result = generate_obz2_carton_numbers([(SAMPLE_INPUT.name, SAMPLE_INPUT.read_bytes())])
    produced = load_workbook(io.BytesIO(result.file_bytes))
    expected = load_workbook(SAMPLE_OUTPUT)
    assert produced.sheetnames == expected.sheetnames
    for name in expected.sheetnames:
        got, want = produced[name], expected[name]
        assert got.max_row == want.max_row and got.max_column == want.max_column
        for row in want.iter_rows():
            for cell in row:
                other = got[cell.coordinate]
                assert other.value == cell.value, cell.coordinate
                assert other.data_type == cell.data_type, cell.coordinate
                assert other.number_format == cell.number_format, cell.coordinate
                assert other.font.bold == cell.font.bold, cell.coordinate
