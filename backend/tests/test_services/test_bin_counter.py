"""Tests for Bin Counter parse + NetSuite adjustment report export."""
from __future__ import annotations

import io
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest
from openpyxl import Workbook, load_workbook

from app.services.bin_counter import (
    ADJUSTMENT_HEADERS,
    AdjustmentMeta,
    BinCounterError,
    build_bin_counter_report,
    parse_inventory_workbook,
    resolve_est_unit_cost,
)


def _inventory_bytes() -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "InventorybyItemandBinResults"
    ws.append(
        [
            "Item",
            "UPC Code",
            "Bin Number",
            "Pick Zone",
            "Location",
            "Quantity On Hand",
            "Quantity Available",
        ]
    )
    ws.append(["SKU-A", "111", "02-000-01-01", "Zone2", "FULFILLMENT CENTER", 1, 1])
    ws.append(["SKU-B", "222", "02-000-01-01", "Zone2", "FULFILLMENT CENTER", 2, 2])
    ws.append(["SKU-C", "333", "02-000-01-02", "Zone2", "FULFILLMENT CENTER", 1, 1])
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def test_parse_inventory_workbook():
    result = parse_inventory_workbook(_inventory_bytes(), "InventorybyItemandBinResults574.xlsx")
    assert result.line_count == 3
    assert result.bin_count == 2
    assert result.bins == ["02-000-01-01", "02-000-01-02"]
    assert result.lines[0].item == "SKU-A"
    assert result.lines[0].upc == "111"
    assert result.lines[1].qty_on_hand == 2


def test_parse_rejects_missing_bin_column():
    wb = Workbook()
    ws = wb.active
    ws.append(["Item", "UPC Code", "Quantity On Hand"])
    ws.append(["SKU-A", "111", 1])
    buf = io.BytesIO()
    wb.save(buf)
    with pytest.raises(BinCounterError, match="Bin Number"):
        parse_inventory_workbook(buf.getvalue())


def test_build_report_differences_and_adjustment():
    counts = [
        {
            "item": "SKU-A",
            "upc": "111",
            "bin_number": "02-000-01-01",
            "location": "FULFILLMENT CENTER",
            "pick_zone": "Zone2",
            "expected_qty": 1,
            "counted_qty": 2,  # overage +1
        },
        {
            "item": "SKU-B",
            "upc": "222",
            "bin_number": "02-000-01-01",
            "location": "FULFILLMENT CENTER",
            "expected_qty": 2,
            "counted_qty": 0,  # shortage -2
        },
        {
            "item": "SKU-C",
            "upc": "333",
            "bin_number": "02-000-01-02",
            "location": "FULFILLMENT CENTER",
            "expected_qty": 1,
            "counted_qty": 1,  # match — omitted from sheets
        },
    ]
    meta = AdjustmentMeta(
        employee="PM-011 Matthew B Thompson",
        department="Admin",
        memo="bin count test",
        external_id="bin count test",
    )
    result = build_bin_counter_report(
        counts,
        meta,
        now=datetime(2026, 12, 9, tzinfo=ZoneInfo("America/Chicago")),
    )
    assert result.difference_count == 2
    assert result.overage_count == 1
    assert result.shortage_count == 1
    assert result.adjustment_row_count == 2
    assert result.filename == "Bin Counter Report 12.9.26.xlsx"

    wb = load_workbook(io.BytesIO(result.file_bytes))
    assert wb.sheetnames == ["Differences", "Adjustment"]

    diff = wb["Differences"]
    assert [diff.cell(1, c).value for c in range(1, 10)] == [
        "Bin Number",
        "Item",
        "UPC Code",
        "Expected Qty",
        "Counted Qty",
        "Difference",
        "Status",
        "Location",
        "Pick Zone",
    ]
    assert diff.cell(2, 1).value == "02-000-01-01"
    assert diff.cell(2, 6).value == 1
    assert diff.cell(2, 7).value == "Overage"
    assert diff.cell(3, 6).value == -2
    assert diff.cell(3, 7).value == "Shortage"

    adj = wb["Adjustment"]
    assert [adj.cell(1, c).value for c in range(1, 11)] == list(ADJUSTMENT_HEADERS)
    assert ADJUSTMENT_HEADERS[4] == "\xa0Item (Req)"
    assert adj.cell(2, 1).value == "PM-011 Matthew B Thompson"
    assert adj.cell(2, 2).value == "Admin"
    assert adj.cell(2, 3).value == "bin count test"
    assert adj.cell(2, 4).value == "=TODAY()"
    assert adj.cell(2, 5).value == "SKU-A"
    assert adj.cell(2, 6).value == 1
    assert adj.cell(2, 7).value is None  # Est. Unit Cost blank without catalog
    assert adj.cell(2, 8).value == "02-000-01-01"
    assert adj.cell(2, 9).value == "FULFILLMENT CENTER"
    assert adj.cell(2, 10).value == "bin count test"
    assert adj.cell(3, 5).value == "SKU-B"
    assert adj.cell(3, 6).value == -2
    assert adj.cell(3, 7).value is None


def test_build_report_fills_est_unit_cost_from_purchase_price_catalog():
    counts = [
        {
            "item": "SKU-A",
            "upc": "111",
            "bin_number": "02-000-01-01",
            "location": "FULFILLMENT CENTER",
            "expected_qty": 1,
            "counted_qty": 2,
        },
        {
            "item": "SKU-B",
            "upc": "222",
            "bin_number": "02-000-01-01",
            "location": "FULFILLMENT CENTER",
            "expected_qty": 2,
            "counted_qty": 0,
        },
        {
            "item": "SKU-C",
            "upc": "333",
            "bin_number": "02-000-01-02",
            "location": "FULFILLMENT CENTER",
            "expected_qty": 1,
            "counted_qty": 5,
        },
    ]
    # Catalog Item (col A) → Purchase Price (col B). SKU-C resolves via UPC fallback.
    unit_costs = {"SKU-A": 12.5, "222": 9.99, "333": 4.0}
    result = build_bin_counter_report(
        counts,
        AdjustmentMeta(employee="PM-011 Matthew B Thompson", memo="bin count test"),
        now=datetime(2026, 12, 9, tzinfo=ZoneInfo("America/Chicago")),
        unit_costs=unit_costs,
    )
    adj = load_workbook(io.BytesIO(result.file_bytes))["Adjustment"]
    assert ADJUSTMENT_HEADERS[6] == "Est. Unit Cost"
    assert adj.cell(2, 5).value == "SKU-A"
    assert adj.cell(2, 7).value == 12.5
    assert adj.cell(3, 5).value == "SKU-B"
    assert adj.cell(3, 7).value == 9.99  # matched via UPC 222
    assert adj.cell(4, 5).value == "SKU-C"
    assert adj.cell(4, 7).value == 4.0  # matched via UPC 333


def test_resolve_est_unit_cost_prefers_item_then_upc():
    prices = {"SKU-A": 10.0, "111": 99.0, "sku-b": 7.5}
    assert resolve_est_unit_cost("SKU-A", "111", prices) == 10.0
    assert resolve_est_unit_cost("missing", "111", prices) == 99.0
    assert resolve_est_unit_cost("SKU-B", "", prices) == 7.5
    assert resolve_est_unit_cost("nope", "nope", prices) is None
    assert resolve_est_unit_cost("SKU-A", "111", None) is None


def test_build_report_requires_counts():
    with pytest.raises(BinCounterError, match="No count rows"):
        build_bin_counter_report([])
