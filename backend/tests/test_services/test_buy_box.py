"""Buy Box coloring matches the High price / clear actions."""
from __future__ import annotations

import io

from openpyxl import Workbook, load_workbook

from app.services.buy_box import (
    CLEAR_ACTION,
    CLEAR_FILL,
    HIGH_PRICE_ACTION,
    HIGH_PRICE_FILL,
    UNCHECKED_ACTION,
    classify_amazon_page,
    process_buy_box_workbook,
)


def _upload_bytes() -> bytes:
    workbook = Workbook()
    sheet = workbook.active
    sheet.append(
        [
            "AMZ Link",
            "ASIN",
            "AMZ Price",
            "Competitive External Price",
            "Your Price",
            "Action",
        ]
    )
    sheet.append(
        ["https://www.amazon.com/dp/B0HIGHPRICE?th=1&psc=1", "B0HIGHPRICE", 100, 74.99, 100, None]
    )
    sheet.append(
        ["https://www.amazon.com/dp/B0CLEARITEM?th=1&psc=1", "B0CLEARITEM", 50, 37.5, 50, None]
    )
    sheet.append(["https://example.com/not-amazon", "NOTAMAZON1", 10, 8, 10, None])
    output = io.BytesIO()
    workbook.save(output)
    return output.getvalue()


def _fake_check(urls: list[str]) -> list[str]:
    statuses = []
    for url in urls:
        if "B0HIGHPRICE" in url:
            statuses.append("high_price")
        elif "B0CLEARITEM" in url:
            statuses.append("clear")
        else:
            statuses.append("unchecked")
    return statuses


def _fill_rgb(cell) -> str | None:
    if not cell.fill or not cell.fill.fill_type:
        return None
    return getattr(cell.fill.fgColor, "rgb", None)


def test_classify_amazon_page():
    assert classify_amazon_page(fod_high_price=True, has_product_title=True, blocked=False) == "high_price"
    assert classify_amazon_page(fod_high_price=False, has_product_title=True, blocked=False) == "clear"
    assert classify_amazon_page(fod_high_price=False, has_product_title=False, blocked=False) == "unchecked"
    assert classify_amazon_page(fod_high_price=False, has_product_title=True, blocked=True) == "unchecked"
    assert classify_amazon_page(fod_high_price=True, has_product_title=False, blocked=True) == "high_price"


def test_process_buy_box_workbook_colors_and_actions():
    result = process_buy_box_workbook(_upload_bytes(), check_pages=_fake_check)
    assert result.filename == "Buy Box.xlsx"
    assert result.high_price_count == 1
    assert result.clear_count == 1
    assert result.unchecked_count == 1

    sheet = load_workbook(io.BytesIO(result.xlsx_bytes)).active
    assert sheet["F2"].value == HIGH_PRICE_ACTION
    assert sheet["F3"].value == CLEAR_ACTION
    assert sheet["F4"].value == UNCHECKED_ACTION
    assert _fill_rgb(sheet["A2"]) == HIGH_PRICE_FILL
    assert _fill_rgb(sheet["F2"]) == HIGH_PRICE_FILL
    assert _fill_rgb(sheet["B3"]) == CLEAR_FILL
    assert _fill_rgb(sheet["A4"]) is None
    assert sheet["C2"].value == 100
    assert sheet["A1"].value == "AMZ Link"
    assert _fill_rgb(sheet["A1"]) is None
