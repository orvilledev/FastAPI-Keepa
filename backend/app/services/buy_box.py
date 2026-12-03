"""Buy Box workbook: color rows from Amazon's High price notice."""
from __future__ import annotations

import io
import logging
import re
from dataclasses import dataclass
from typing import Callable, Literal
from urllib.parse import urlparse

from openpyxl import load_workbook
from openpyxl.styles import Font, PatternFill
from openpyxl.utils import get_column_letter
from openpyxl.workbook.workbook import Workbook
from openpyxl.worksheet.worksheet import Worksheet

logger = logging.getLogger(__name__)

OUTPUT_FILENAME = "Buy Box.xlsx"
MAX_DATA_ROWS = 250
MAX_HEADER_SCAN_ROWS = 15

HIGH_PRICE_FILL = "FF00B0F0"
CLEAR_FILL = "FF92D050"
HIGH_PRICE_ACTION = "Open case to restore buy box"
CLEAR_ACTION = "Correct/Remove from the list"
UNCHECKED_ACTION = "Could not check Amazon page"

PageStatus = Literal["high_price", "clear", "unchecked"]

_ASIN_RE = re.compile(r"^[A-Z0-9]{10}$")
_HEADER_KEYS = {
    "amz link": "link",
    "asin": "asin",
    "amz price": "amz_price",
    "competitive external price": "competitive",
    "your price": "your_price",
    "action": "action",
}


class BuyBoxError(Exception):
    """The upload cannot be checked."""


@dataclass
class BuyBoxResult:
    xlsx_bytes: bytes
    filename: str
    high_price_count: int
    clear_count: int
    unchecked_count: int
    row_count: int


def classify_amazon_page(
    *,
    fod_high_price: bool,
    has_product_title: bool,
    blocked: bool,
) -> PageStatus:
    """Map a fetched Amazon page to a Buy Box outcome.

    Amazon's Featured Offer Disqualification box (`#fod-cx-box`) is the High price
    notice. A product title without that box is clear. A captcha or a page that
    never rendered the product is left unchecked.
    """
    if fod_high_price:
        return "high_price"
    if blocked or not has_product_title:
        return "unchecked"
    return "clear"


def _header_key(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    return _HEADER_KEYS.get(value.strip().lower())


def _find_columns(sheet: Worksheet) -> tuple[int, dict[str, int]]:
    for row_idx in range(1, min(sheet.max_row or 1, MAX_HEADER_SCAN_ROWS) + 1):
        found: dict[str, int] = {}
        for col_idx in range(1, (sheet.max_column or 1) + 1):
            key = _header_key(sheet.cell(row_idx, col_idx).value)
            if key and key not in found:
                found[key] = col_idx
        if "link" in found or "asin" in found:
            return row_idx, found
    raise BuyBoxError(
        "The workbook needs an AMZ Link or ASIN column. "
        "Use the Buy Box upload file (AMZ Link, ASIN, AMZ Price, "
        "Competitive External Price, Your Price, Action)."
    )


def _amazon_url(link: object, asin: object) -> str | None:
    if isinstance(link, str) and link.strip():
        candidate = link.strip()
        parsed = urlparse(candidate)
        host = (parsed.netloc or "").lower()
        if host.endswith("amazon.com") and parsed.scheme in {"http", "https"}:
            return candidate
        return None
    if isinstance(asin, str):
        token = asin.strip().upper()
        if _ASIN_RE.match(token):
            return f"https://www.amazon.com/dp/{token}?th=1&psc=1"
    return None


def _apply_row(sheet: Worksheet, row_idx: int, last_col: int, status: PageStatus) -> None:
    if status == "high_price":
        action = HIGH_PRICE_ACTION
        fill = PatternFill(start_color=HIGH_PRICE_FILL, end_color=HIGH_PRICE_FILL, fill_type="solid")
    elif status == "clear":
        action = CLEAR_ACTION
        fill = PatternFill(start_color=CLEAR_FILL, end_color=CLEAR_FILL, fill_type="solid")
    else:
        action = UNCHECKED_ACTION
        fill = PatternFill(fill_type=None)

    action_col = last_col
    sheet.cell(row_idx, action_col).value = action
    for col_idx in range(1, last_col + 1):
        sheet.cell(row_idx, col_idx).fill = fill


def _read_page_flags(page, url: str) -> dict:
    page.goto(url, wait_until="domcontentloaded", timeout=35_000)
    try:
        page.wait_for_selector("#productTitle, #fod-cx-box", timeout=8_000)
    except Exception:
        pass
    return page.evaluate(
        """() => {
          const text = (document.body && document.body.innerText) || '';
          const lower = text.toLowerCase();
          const fod = document.querySelector('#fod-cx-box, #fod-cx-message-with-learn-more');
          const fodText = fod ? (fod.innerText || '') : '';
          const title = document.querySelector('#productTitle');
          const titleText = title ? (title.innerText || '').trim() : '';
          const blocked = lower.includes('to discuss automated access to amazon data')
            || lower.includes('enter the characters you see below')
            || lower.includes("sorry, we just need to make sure you're not a robot");
          return {
            fodHigh: /high price/i.test(fodText),
            hasTitle: Boolean(titleText),
            blocked
          };
        }"""
    )


def check_amazon_pages(urls: list[str]) -> list[PageStatus]:
    """Open each Amazon link in Chrome and look for the High price box."""
    if not urls:
        return []
    try:
        from playwright.sync_api import sync_playwright
    except ImportError as exc:
        raise BuyBoxError(
            "Amazon page checks need Playwright. Install the playwright package "
            "(and Chromium via `playwright install chromium`), then try again."
        ) from exc

    statuses: list[PageStatus] = ["unchecked"] * len(urls)
    with sync_playwright() as playwright:
        browser = _launch_browser(playwright)
        try:
            page = browser.new_page()
            for index, url in enumerate(urls):
                try:
                    flags = _read_page_flags(page, url)
                    statuses[index] = classify_amazon_page(
                        fod_high_price=bool(flags.get("fodHigh")),
                        has_product_title=bool(flags.get("hasTitle")),
                        blocked=bool(flags.get("blocked")),
                    )
                except Exception:
                    logger.exception("Amazon page check failed for %s", url)
                    statuses[index] = "unchecked"
                    try:
                        page.close()
                    except Exception:
                        pass
                    page = browser.new_page()
        finally:
            browser.close()
    return statuses


def _launch_browser(playwright):
    errors: list[str] = []
    for channel in ("chrome", "msedge"):
        try:
            return playwright.chromium.launch(channel=channel, headless=True)
        except Exception as exc:
            errors.append(f"{channel}: {exc}")
    try:
        return playwright.chromium.launch(headless=True)
    except Exception as exc:
        errors.append(f"chromium: {exc}")
    logger.error("Buy Box browser launch failed: %s", " | ".join(errors))
    raise BuyBoxError(
        "Could not open a browser to check Amazon. Install Google Chrome/Edge, "
        "or run `playwright install chromium`, then try again."
    )


def process_buy_box_workbook(
    data: bytes,
    check_pages: Callable[[list[str]], list[PageStatus]] | None = None,
) -> BuyBoxResult:
    """Fill Action and row colors from each listing's High price status."""
    if not data:
        raise BuyBoxError("Uploaded file is empty.")
    try:
        workbook: Workbook = load_workbook(io.BytesIO(data))
    except Exception as exc:
        raise BuyBoxError("Could not read that Excel file. Upload an .xlsx workbook.") from exc

    sheet = workbook.active
    if sheet is None:
        raise BuyBoxError("The workbook has no worksheet.")

    header_row, columns = _find_columns(sheet)
    if "action" not in columns:
        action_col = (sheet.max_column or 1) + 1
        header = sheet.cell(header_row, action_col, "Action")
        header.font = Font(bold=True)
        columns["action"] = action_col
        sheet.column_dimensions[get_column_letter(action_col)].width = 36

    action_col = columns["action"]
    link_col = columns.get("link")
    asin_col = columns.get("asin")

    pending: list[tuple[int, str]] = []
    seen = 0
    for row_idx in range(header_row + 1, (sheet.max_row or header_row) + 1):
        link = sheet.cell(row_idx, link_col).value if link_col else None
        asin = sheet.cell(row_idx, asin_col).value if asin_col else None
        if _is_blank(link) and _is_blank(asin):
            continue
        seen += 1
        if seen > MAX_DATA_ROWS:
            raise BuyBoxError(f"Buy Box checks are limited to {MAX_DATA_ROWS} listings at a time.")
        url = _amazon_url(link, asin)
        if url:
            pending.append((row_idx, url))
        else:
            _apply_row(sheet, row_idx, action_col, "unchecked")

    checker = check_pages or check_amazon_pages
    unique_urls = list(dict.fromkeys(url for _, url in pending))
    checked = checker(unique_urls) if unique_urls else []
    if len(checked) != len(unique_urls):
        raise BuyBoxError("Amazon check returned an unexpected number of results.")
    by_url = dict(zip(unique_urls, checked))

    high_price_count = 0
    clear_count = 0
    unchecked_count = 0
    for row_idx in range(header_row + 1, (sheet.max_row or header_row) + 1):
        link = sheet.cell(row_idx, link_col).value if link_col else None
        asin = sheet.cell(row_idx, asin_col).value if asin_col else None
        if _is_blank(link) and _is_blank(asin):
            continue
        url = _amazon_url(link, asin)
        status: PageStatus = by_url[url] if url else "unchecked"
        _apply_row(sheet, row_idx, action_col, status)
        if status == "high_price":
            high_price_count += 1
        elif status == "clear":
            clear_count += 1
        else:
            unchecked_count += 1

    output = io.BytesIO()
    workbook.save(output)
    return BuyBoxResult(
        xlsx_bytes=output.getvalue(),
        filename=OUTPUT_FILENAME,
        high_price_count=high_price_count,
        clear_count=clear_count,
        unchecked_count=unchecked_count,
        row_count=high_price_count + clear_count + unchecked_count,
    )


def _is_blank(value: object) -> bool:
    return value is None or (isinstance(value, str) and not value.strip())
