"""Tests for packing-sheet → NetSuite Transfer Order workbook conversion."""
from __future__ import annotations

from datetime import date, datetime
from io import BytesIO
from pathlib import Path

import openpyxl
import pytest

from app.services.netsuite_transfer_order_generator import (
    IMPORT_SHEET_NAME,
    LOOKUP_SHEET_NAME,
    OUTPUT_FILENAME,
    NetsuiteTransferOrderError,
    TransferOrderRow,
    build_netsuite_transfer_order,
    group_transfer_order_rows,
    transfer_order_count_for_opt_plc,
    transfer_order_number,
)

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "pack_list_manifest_generator"
SAMPLE_INPUT = FIXTURES / "transfer_order_input.xlsx"
SAMPLE_OUTPUT = FIXTURES / "transfer_order_expected.xlsx"
SAMPLE_DATE = date(2026, 12, 22)

pytestmark = pytest.mark.skipif(
    not SAMPLE_INPUT.exists() or not SAMPLE_OUTPUT.exists(),
    reason="NetSuite Transfer Order fixtures not present",
)


def _fill_rgb(cell) -> str | None:
    fill = cell.fill
    if not fill or not fill.patternType or fill.patternType == "none":
        return None
    rgb = getattr(fill.fgColor, "rgb", None)
    return str(rgb) if rgb is not None else None


def _border_style(cell) -> str | None:
    return cell.border.left.style if cell.border.left else None


def test_opt_plc_sets_transfer_order_count():
    assert transfer_order_count_for_opt_plc("OPT") == 5
    assert transfer_order_count_for_opt_plc("plc") == 1
    with pytest.raises(NetsuiteTransferOrderError):
        transfer_order_count_for_opt_plc("OTHER")


def test_group_uses_opt_plc_not_quantity_math():
    rows = [
        TransferOrderRow(
            upc="111",
            vendor="ZSP",
            opt_plc="OPT",
            needs_labels="NEEDS LABELS",
            employee="8361 RHETT EDEN",
            qty_per_box=1,
            total_qty=1,
            pack_group=1,
            amazon_link="",
            excel_row=2,
        ),
        TransferOrderRow(
            upc="222",
            vendor="ZSP",
            opt_plc="PLC",
            needs_labels="NEEDS LABELS",
            employee="8361 RHETT EDEN",
            qty_per_box=1,
            total_qty=5,
            pack_group=1,
            amazon_link="",
            excel_row=3,
        ),
    ]
    groups = group_transfer_order_rows(rows)
    assert [(g.opt_plc, g.box_count) for g in groups] == [("OPT", 5), ("PLC", 1)]


def test_transfer_order_number_opt_and_plc():
    assert (
        transfer_order_number("ZSP", "OPT", 1, 1, 5, "12.22.26", "NEEDS LABELS")
        == "ZSP OPT 1 1 OF 5 12.22.26 NEEDS LABELS"
    )
    assert (
        transfer_order_number("ZSP", "PLC", 1, 1, 1, "12.22.26", "NEEDS LABELS")
        == "ZSP PLC 1 12.22.26 NEEDS LABELS"
    )


def test_sample_input_matches_sample_output():
    result = build_netsuite_transfer_order(SAMPLE_INPUT.read_bytes(), when=SAMPLE_DATE)
    assert result.filename == OUTPUT_FILENAME == "NETSUITE TRANSFER ORDER OUTPUT.xlsx"
    assert result.order_count == 12
    assert result.row_count == 287
    assert result.sku_count == 135
    assert result.primary_vendor == "ZSP"

    got_wb = openpyxl.load_workbook(BytesIO(result.workbook_bytes), data_only=False)
    exp_wb = openpyxl.load_workbook(SAMPLE_OUTPUT, data_only=False)
    try:
        assert got_wb.sheetnames == ["TRANSFER ORDER IMPORT", "Sheet1"]
        assert got_wb.active.title == IMPORT_SHEET_NAME
        got_ws = got_wb[IMPORT_SHEET_NAME]
        exp_ws = exp_wb[IMPORT_SHEET_NAME]
        assert got_ws.freeze_panes == exp_ws.freeze_panes == "A2"
        assert got_ws.auto_filter.ref == exp_ws.auto_filter.ref == "A1:L288"
        assert got_ws.max_row == exp_ws.max_row == 288
        assert got_ws.max_column == exp_ws.max_column == 12
        assert got_ws.row_dimensions[1].height == exp_ws.row_dimensions[1].height == 30

        for col, dim in exp_ws.column_dimensions.items():
            if dim.width is not None:
                assert got_ws.column_dimensions[col].width == dim.width, col

        for r in range(1, 289):
            for c in range(1, 13):
                got = got_ws.cell(r, c)
                exp = exp_ws.cell(r, c)
                got_val = got.value
                exp_val = exp.value
                if isinstance(exp_val, datetime):
                    assert isinstance(got_val, datetime)
                    assert got_val.date() == exp_val.date()
                else:
                    assert got_val == exp_val, f"{got.coordinate}: {got_val!r} != {exp_val!r}"
                assert got.number_format == exp.number_format, got.coordinate
                assert got.font.name == exp.font.name, got.coordinate
                assert got.font.size == exp.font.size, got.coordinate
                assert got.font.bold == exp.font.bold, got.coordinate
                assert _fill_rgb(got) == _fill_rgb(exp), f"{got.coordinate} fill {_fill_rgb(got)} != {_fill_rgb(exp)}"
                assert got.alignment.horizontal == exp.alignment.horizontal, got.coordinate
                assert got.alignment.vertical == exp.alignment.vertical, got.coordinate
                assert bool(got.alignment.wrap_text) == bool(exp.alignment.wrap_text), got.coordinate
                assert _border_style(got) == _border_style(exp), got.coordinate

        got_lookup = got_wb[LOOKUP_SHEET_NAME]
        exp_lookup = exp_wb[LOOKUP_SHEET_NAME]
        assert got_lookup.max_row == exp_lookup.max_row
        assert got_lookup.max_column == exp_lookup.max_column
        for col, dim in exp_lookup.column_dimensions.items():
            if dim.width is not None:
                assert got_lookup.column_dimensions[col].width == dim.width
        for r in range(1, exp_lookup.max_row + 1):
            for c in range(1, exp_lookup.max_column + 1):
                assert got_lookup.cell(r, c).value == exp_lookup.cell(r, c).value
                assert got_lookup.cell(r, c).font.name == exp_lookup.cell(r, c).font.name
                assert got_lookup.cell(r, c).font.size == exp_lookup.cell(r, c).font.size
    finally:
        got_wb.close()
        exp_wb.close()
