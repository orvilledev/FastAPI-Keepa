"""Tests for GRS Catalog spreadsheet parsing and template shape."""
from io import BytesIO
from pathlib import Path

from openpyxl import Workbook, load_workbook

from app.services.gr_catalog_import import (
    EXPORT_HEADERS,
    HEADERS,
    TEMPLATE_FILENAME,
    TEMPLATE_PATH,
    build_gr_catalog_export,
    build_gr_catalog_template,
    dedupe_by_external_id,
    parse_gr_catalog_spreadsheet,
)

_GRS_SAMPLE = Path(r"c:\Users\Administrator\Downloads\grs-122826.xlsx")


def _workbook_bytes(sheets: dict[str, list[list[object]]]) -> bytes:
    wb = Workbook()
    first = True
    for name, rows in sheets.items():
        ws = wb.active if first else wb.create_sheet(name)
        if first:
            ws.title = name
            first = False
        for row in rows:
            ws.append(row)
    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _grs_header() -> list[object]:
    header = [""] * 18
    header[0] = "External ID"
    header[1] = "Item Name/Number"
    header[2] = "UPC Code"
    header[3] = "Vendor"
    header[10] = "Display Name/Code"
    header[13] = "Subitem Of"
    header[17] = "MSRP"
    # Purchase Price sits in column S and must be ignored.
    header.append("Purchase Price")
    return header


def test_parse_grs_workbook_extracts_specified_columns_only():
    header = _grs_header()
    row = [None] * 19
    row[0] = "amzn.gr.195021736660-UG"
    row[1] = "SHOULD-NOT-BE-USED"
    row[2] = "787603634114"
    row[3] = "CHA"
    row[10] = "UG-ZX2 CLASSIC PADDLE SOFT TERRA 9 M "
    row[13] = "Footwear : Unisex : Casual : U-GRS GRADE AND RESELL SHOES 11"
    row[17] = 95
    row[18] = 47.5
    content = _workbook_bytes(
        {
            "Sheet1": [header, row],
            "VLOOKUPS": [["Gender"], ["MEN"]],
        }
    )
    parsed, invalid = parse_gr_catalog_spreadsheet("grs-122826.xlsx", content)
    assert invalid == 0
    assert parsed == [
        {
            "external_id": "amzn.gr.195021736660-UG",
            "upc_code": "787603634114",
            "vendor": "CHA",
            "name": "UG-ZX2 CLASSIC PADDLE SOFT TERRA 9 M",
            "price": parsed[0]["price"],
            # No style, color, or size columns: read from the column K name.
            "style": "UG-ZX2 CLASSIC PADDLE SOFT TERRA",
            "color": "",
            "size": "9 M",
        }
    ]
    assert float(parsed[0]["price"]) == 95.0


def test_parse_template_headers():
    content = _workbook_bytes(
        {
            "GRS Catalog": [
                list(HEADERS),
                ["amzn.gr.1", "111", "DNK", "Sample Name", 12.5],
            ]
        }
    )
    parsed, invalid = parse_gr_catalog_spreadsheet("GRS_Catalog_Template.xlsx", content)
    assert invalid == 0
    assert parsed[0]["external_id"] == "amzn.gr.1"
    assert parsed[0]["upc_code"] == "111"
    assert parsed[0]["vendor"] == "DNK"
    assert parsed[0]["name"] == "Sample Name"
    assert float(parsed[0]["price"]) == 12.5


def test_parse_skips_purchase_price_column():
    header = _grs_header()
    row = [None] * 19
    row[0] = "amzn.gr.2"
    row[2] = 787603634121
    row[3] = "DCV"
    row[10] = "UG-BREVEL VINYL TORTOISE 8.5 M"
    row[13] = "Parent"
    row[17] = 100
    row[18] = 50
    parsed, invalid = parse_gr_catalog_spreadsheet(
        "grs.xlsx",
        _workbook_bytes({"Sheet1": [header, row]}),
    )
    assert invalid == 0
    assert parsed[0]["upc_code"] == "787603634121"
    assert parsed[0]["name"] == "UG-BREVEL VINYL TORTOISE 8.5 M"
    assert float(parsed[0]["price"]) == 100.0


def test_dedupe_keeps_last_external_id():
    rows = [
        {"external_id": "A", "upc_code": "1", "vendor": "X", "name": "n1", "price": 1},
        {"external_id": "A", "upc_code": "2", "vendor": "Y", "name": "n2", "price": 2},
    ]
    unique = dedupe_by_external_id(rows)
    assert len(unique) == 1
    assert unique[0]["upc_code"] == "2"


def test_template_matches_grs_input_workbook():
    assert TEMPLATE_PATH.is_file()
    content = build_gr_catalog_template()
    assert content == TEMPLATE_PATH.read_bytes()
    if _GRS_SAMPLE.is_file():
        assert content == _GRS_SAMPLE.read_bytes()
    wb = load_workbook(BytesIO(content), data_only=False)
    try:
        assert wb.sheetnames == ["Sheet1", "VLOOKUPS", "LIST"]
        ws = wb["Sheet1"]
        header = [cell.value for cell in next(ws.iter_rows(min_row=1, max_row=1))]
        assert header[0] == "External ID"
        assert header[2] == "UPC Code"
        assert header[3] == "Vendor"
        assert header[10] == "Display Name/Code"
        assert header[13] == "Subitem Of"
        assert header[17] == "MSRP"
        assert ws.max_column == 98
        parsed, invalid = parse_gr_catalog_spreadsheet(TEMPLATE_FILENAME, content)
        assert invalid == 0
        assert len(parsed) == 66
        assert parsed[0]["external_id"] == "amzn.gr.195021736660-UG"
        assert parsed[0]["upc_code"] == "787603634114"
        assert parsed[0]["vendor"] == "CHA"
        assert parsed[0]["name"] == "UG-ZX2 CLASSIC PADDLE SOFT TERRA 9 M"
        assert float(parsed[0]["price"]) == 95.0
        assert TEMPLATE_FILENAME == "GRS_Catalog_Template.xlsx"
        assert HEADERS == ("External ID", "UPC Code", "Vendor", "Name", "Price")
    finally:
        wb.close()


def test_parse_shared_grs_file_when_present():
    if not _GRS_SAMPLE.is_file():
        return
    parsed, invalid = parse_gr_catalog_spreadsheet(
        _GRS_SAMPLE.name,
        _GRS_SAMPLE.read_bytes(),
    )
    assert invalid == 0
    assert len(parsed) == 66
    first = parsed[0]
    assert first["external_id"] == "amzn.gr.195021736660-UG"
    assert first["upc_code"] == "787603634114"
    assert first["vendor"] == "CHA"
    assert first["name"] == "UG-ZX2 CLASSIC PADDLE SOFT TERRA 9 M"
    assert float(first["price"]) == 95.0


def test_template_rows_all_have_label_details():
    parsed, _ = parse_gr_catalog_spreadsheet(TEMPLATE_FILENAME, build_gr_catalog_template())
    assert all(row["style"] and row["color"] and row["size"] for row in parsed)
    kane = next(row for row in parsed if row["upc_code"] == "787603634275")
    assert (kane["style"], kane["color"], kane["size"]) == ("UG-M-KANE", "BLACK MOLDED", "44 M")


def test_export_keeps_every_saved_field_and_can_be_uploaded_again():
    content = build_gr_catalog_export(
        [
            {
                "external_id": "amzn.gr.1",
                "upc_code": "0787603634114",
                "vendor": "CHA",
                "style": "UG-ZX2 CLASSIC",
                "color": "PADDLE SOFT TERRA",
                "size": "9 M",
                "name": "UG-ZX2 CLASSIC PADDLE SOFT TERRA 9 M",
                "price": 95,
            }
        ]
    )
    wb = load_workbook(BytesIO(content), data_only=True)
    try:
        header = [cell.value for cell in next(wb.active.iter_rows(min_row=1, max_row=1))]
        assert header == list(EXPORT_HEADERS)
        upc = wb.active.cell(2, 2)
        assert upc.value == "0787603634114"
        assert upc.number_format == "@"
    finally:
        wb.close()

    parsed, invalid = parse_gr_catalog_spreadsheet("GRS_Catalog.xlsx", content)
    assert invalid == 0
    assert parsed[0]["upc_code"] == "0787603634114"
    assert parsed[0]["name"] == "UG-ZX2 CLASSIC PADDLE SOFT TERRA 9 M"
    assert (parsed[0]["style"], parsed[0]["color"], parsed[0]["size"]) == (
        "UG-ZX2 CLASSIC",
        "PADDLE SOFT TERRA",
        "9 M",
    )
