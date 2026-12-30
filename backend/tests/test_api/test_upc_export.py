"""Manage UPCs Excel export: one tab per vendor, header row, numeric UPCs."""
from io import BytesIO

from openpyxl import load_workbook

from app.api.upcs import _upc_export_filename, _write_upc_export_workbook


def test_upc_export_filename_uses_xlsx():
    assert _upc_export_filename(None).endswith(".xlsx")
    assert _upc_export_filename(["dnk"]).startswith("upcs_dnk_")
    assert _upc_export_filename(["dnk"]).endswith(".xlsx")


def test_single_vendor_export_writes_upc_as_excel_number():
    rows = [
        {"upc": "673012345678", "category": "dnk"},
        {"upc": "196248203201", "category": "dnk"},
    ]
    raw = _write_upc_export_workbook(rows, categories=["dnk"])
    wb = load_workbook(BytesIO(raw))
    try:
        assert wb.sheetnames == ["DNK"]
        ws = wb["DNK"]
        assert ws["A1"].value == "UPC"
        assert ws["A2"].value == 196248203201
        assert isinstance(ws["A2"].value, int)
        assert ws["A2"].number_format == "0"
        assert ws["A3"].value == 673012345678
        assert isinstance(ws["A3"].value, int)
        assert ws["A3"].number_format == "0"
        assert ws["B1"].value is None
        assert ws.freeze_panes == "A2"
    finally:
        wb.close()


def test_multi_vendor_export_uses_one_tab_per_vendor():
    rows = [
        {"upc": "673012345678", "category": "dnk"},
        {"upc": "812345678901", "category": "clk"},
        {"upc": "196248203201", "category": "dnk"},
    ]
    raw = _write_upc_export_workbook(rows, categories=["dnk", "clk"])
    wb = load_workbook(BytesIO(raw))
    try:
        assert wb.sheetnames == ["DNK", "CLK"]

        dnk = wb["DNK"]
        assert dnk["A1"].value == "UPC"
        assert [dnk["A2"].value, dnk["A3"].value] == [196248203201, 673012345678]
        assert isinstance(dnk["A2"].value, int)
        assert dnk["A2"].number_format == "0"
        assert dnk["B1"].value is None

        clk = wb["CLK"]
        assert clk["A1"].value == "UPC"
        assert clk["A2"].value == 812345678901
        assert isinstance(clk["A2"].value, int)
        assert clk["A2"].number_format == "0"
        assert clk["A3"].value is None
    finally:
        wb.close()


def test_selected_vendor_with_no_upcs_still_gets_header_tab():
    rows = [{"upc": "673012345678", "category": "dnk"}]
    raw = _write_upc_export_workbook(rows, categories=["dnk", "obz"])
    wb = load_workbook(BytesIO(raw))
    try:
        assert wb.sheetnames == ["DNK", "OBZ"]
        assert wb["OBZ"]["A1"].value == "UPC"
        assert wb["OBZ"]["A2"].value is None
    finally:
        wb.close()


def test_all_vendors_export_creates_tabs_from_row_categories():
    rows = [
        {"upc": "673012345678", "category": "dnk"},
        {"upc": "812345678901", "category": "clk"},
    ]
    raw = _write_upc_export_workbook(rows, categories=None)
    wb = load_workbook(BytesIO(raw))
    try:
        assert wb.sheetnames == ["CLK", "DNK"]
        assert wb["CLK"]["A1"].value == "UPC"
        assert wb["DNK"]["A2"].value == 673012345678
        assert isinstance(wb["DNK"]["A2"].value, int)
    finally:
        wb.close()
