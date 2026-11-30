"""OBZ #2 pack list vs manifest → corrected Box Contents, including the FBA19XF0L6NV sample."""
from __future__ import annotations

import io
from pathlib import Path

import pytest
from openpyxl import Workbook, load_workbook

from app.services.fba_box_contents_obz2_compare import (
    FbaBoxContentsObz2CompareError,
    generate_obz2_manifest_compare,
)

SAMPLE_PACK_LIST = Path(r"c:\Users\Administrator\Downloads\FBA19XF0L6NV.xlsx")
SAMPLE_MANIFEST = Path(
    r"c:\Users\Administrator\Downloads\2026-11-30_18-31-10_9818802a-3847-4210-8cbd-33346ac5db43.xlsx"
)
SAMPLE_CORRECTED = Path(r"c:\Users\Administrator\Downloads\FBA19XF0L6NV - Corrected File.xlsx")
YELLOW = "FFFFFF00"


def _save(workbook: Workbook) -> bytes:
    output = io.BytesIO()
    workbook.save(output)
    return output.getvalue()


def _pack_list_bytes() -> bytes:
    """Carton 1: 840127862033 x2 and x1. Carton 2: 810918010035 x1."""
    workbook = Workbook()
    sheet = workbook.active
    sheet["A6"] = "Cartons"
    sheet["E6"] = "Qty"
    sheet["A7"] = 2
    sheet["E7"] = 4
    row = 9
    for box, items in ((1, (("00840127862033", 2), ("00840127862033", 1))), (2, (("810918010035", 1),))):
        sheet.cell(row, 1, f"Carton  {box}")
        sheet.cell(row, 4, "Weight: 20.00 LB")
        sheet.cell(row, 12, "PIN: 24x20x16")
        for column, label in ((1, "PO"), (7, "UPC/GTIN"), (13, "Qty")):
            sheet.cell(row + 1, column, label)
        row += 2
        for upc, qty in items:
            sheet.cell(row, 1, "FBAOBZTEST")
            sheet.cell(row, 7, upc)
            sheet.cell(row, 13, qty)
            row += 1
    return _save(workbook)


def _manifest_bytes(
    expected: dict[str, int], *, shipment: str = "FBAOBZTEST", header: tuple[int, int] | None = None
) -> bytes:
    workbook = Workbook()
    workbook.active.title = "Instructions"
    sheet = workbook.create_sheet("Box packing information")
    sku_total, unit_total = header or (len(expected), sum(expected.values()))
    sheet["A2"] = f"Shipment: {shipment}"
    sheet["A3"] = f"Total SKUs: {sku_total} ({unit_total} units)"
    sheet["A5"] = "SKU"
    sheet["B5"] = "Product title "
    sheet["J5"] = "Expected quantity"
    row = 6
    for sku, qty in expected.items():
        sheet.cell(row, 1, sku)
        sheet.cell(row, 10, qty)
        row += 1
    sheet.cell(row + 1, 1, "Name of box")
    sheet.cell(row + 2, 1, "Box weight (lb):")
    return _save(workbook)


def _fill(cell) -> str | None:
    return cell.fill.fgColor.rgb if cell.fill.fill_type == "solid" else None


def test_missing_upc_is_added_to_the_last_box_in_yellow():
    manifest = _manifest_bytes({"840127862033": 3, "810918010035": 1, "840127899999": 2})
    result = generate_obz2_manifest_compare(_pack_list_bytes(), manifest, [])
    assert result.filename == "FBAOBZTEST - Corrected File.xlsx"
    assert result.total_qty == 6
    assert (result.added_count, result.added_qty) == (1, 2)
    assert (result.removed_count, result.removed_qty) == (0, 0)
    assert result.last_box == 2

    workbook = load_workbook(io.BytesIO(result.file_bytes))
    assert workbook.sheetnames == ["Box Contents", "Dimension"]
    assert workbook.active.title == "Box Contents"
    sheet = workbook["Box Contents"]
    lines = [tuple(sheet.cell(r, c).value for c in range(1, 4)) for r in range(2, 6)]
    assert lines == [
        (1, "840127862033", 2),
        (1, "840127862033", 1),
        (2, "810918010035", 1),
        (2, "840127899999", 2),
    ]
    assert sheet["B5"].data_type == "s"
    assert [_fill(sheet.cell(5, c)) for c in range(1, 4)] == [YELLOW] * 3
    assert [_fill(sheet.cell(4, c)) for c in range(1, 4)] == [None] * 3
    assert sheet["A6"].value is None and sheet["B6"].value is None and sheet["C6"].value is None

    assert [sheet.cell(1, c).value for c in range(4, 7)] == ["FBAOBZTEST", "Box #", "Qty"]
    assert all(sheet.cell(1, c).font.bold for c in range(4, 7))
    assert [sheet.cell(2, c).value for c in range(4, 7)] == ["840127899999", 2, 2]
    assert sheet["D2"].data_type == "s"
    assert [_fill(sheet.cell(r, c)) for r in (1, 2) for c in range(4, 7)] == [YELLOW] * 6
    assert sheet["D3"].value is None

    pivot = sheet._pivots[0]
    assert pivot.cache.cacheSource.worksheetSource.ref == "A1:C5"
    assert sheet["H1"].value == "Sum of Qty"

    dimension = workbook["Dimension"]
    assert [dimension.cell(3, c).value for c in range(1, 6)] == [2, 20, 24, 20, 16]


def test_surplus_unit_is_removed_and_logged_as_negative():
    manifest = _manifest_bytes({"840127862033": 2, "810918010035": 1})
    result = generate_obz2_manifest_compare(_pack_list_bytes(), manifest, [])
    assert result.total_qty == 3
    assert (result.removed_count, result.removed_qty) == (1, 1)
    assert result.added_count == 0

    sheet = load_workbook(io.BytesIO(result.file_bytes))["Box Contents"]
    lines = [tuple(sheet.cell(r, c).value for c in range(1, 4)) for r in range(2, 4)]
    assert lines == [(1, "840127862033", 2), (2, "810918010035", 1)]
    assert sheet["A4"].value is None
    assert [sheet.cell(2, c).value for c in range(4, 7)] == ["840127862033", 1, -1]


def test_old_sku_remap_is_highlighted():
    manifest = _manifest_bytes({"9990262": 3, "810918010035": 1})
    catalog = [{"upc_code": "840127862033", "old_sku": "9990262"}]
    result = generate_obz2_manifest_compare(_pack_list_bytes(), manifest, catalog)
    assert result.remapped_count == 2
    sheet = load_workbook(io.BytesIO(result.file_bytes))["Box Contents"]
    assert sheet["B2"].value == "9990262"
    assert _fill(sheet["B2"]) == YELLOW
    assert _fill(sheet["B4"]) is None


def test_manifest_for_another_shipment_is_rejected():
    manifest = _manifest_bytes({"840127862033": 3, "810918010035": 1}, shipment="FBAOTHER")
    with pytest.raises(FbaBoxContentsObz2CompareError, match="FBAOTHER"):
        generate_obz2_manifest_compare(_pack_list_bytes(), manifest, [])


def test_manifest_header_totals_must_match_its_rows():
    manifest = _manifest_bytes({"840127862033": 3, "810918010035": 1}, header=(2, 5))
    with pytest.raises(FbaBoxContentsObz2CompareError, match="5 units"):
        generate_obz2_manifest_compare(_pack_list_bytes(), manifest, [])


@pytest.mark.skipif(
    not (SAMPLE_PACK_LIST.is_file() and SAMPLE_MANIFEST.is_file() and SAMPLE_CORRECTED.is_file()),
    reason="FBA19XF0L6NV sample workbooks are not on this machine",
)
def test_fba19xf0l6nv_matches_the_corrected_sample():
    result = generate_obz2_manifest_compare(
        SAMPLE_PACK_LIST.read_bytes(), SAMPLE_MANIFEST.read_bytes(), []
    )
    assert result.filename == SAMPLE_CORRECTED.name
    assert result.total_qty == 199
    assert (result.added_count, result.added_qty, result.last_box) == (1, 1, 21)
    assert result.removed_count == 0

    actual_book = load_workbook(io.BytesIO(result.file_bytes))
    expected_book = load_workbook(SAMPLE_CORRECTED)
    assert actual_book.sheetnames == expected_book.sheetnames
    assert actual_book.active.title == expected_book.active.title

    mismatches: list[str] = []
    for name in expected_book.sheetnames:
        actual = actual_book[name]
        expected = expected_book[name]
        assert (actual.max_row, actual.max_column) == (expected.max_row, expected.max_column)
        for row in range(1, expected.max_row + 1):
            for column in range(1, expected.max_column + 1):
                got = actual.cell(row, column)
                want = expected.cell(row, column)
                where = f"{name}!{got.coordinate}"
                if got.value != want.value or (
                    got.value is not None and got.data_type != want.data_type
                ):
                    mismatches.append(f"{where}: got {got.value!r} want {want.value!r}")
                    continue
                if _fill(got) != _fill(want):
                    mismatches.append(f"{where}: fill {_fill(got)} != {_fill(want)}")
                if got.value is None:
                    continue
                # The sample's added Qty kept the bold of the Total cell it was typed over.
                if bool(got.font.bold) != bool(want.font.bold) and where != "Box Contents!C197":
                    mismatches.append(f"{where}: bold {got.font.bold} != {want.font.bold}")
                if (got.alignment.horizontal or None) != (want.alignment.horizontal or None):
                    mismatches.append(f"{where}: align {got.alignment.horizontal!r}")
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
