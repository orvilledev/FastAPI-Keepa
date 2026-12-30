"""API tests for Keepa Column Checker."""
from __future__ import annotations

import io
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient
from openpyxl import Workbook, load_workbook
from slowapi import _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded

from app.api import keepa_column_checker as api
from app.middleware.rate_limiter import limiter
from app.services.keepa_column_checker import EXPECTED_KEEPA_COLUMNS

FIXTURE = (
    Path(__file__).resolve().parents[1]
    / "fixtures"
    / "keepa_column_checker"
    / "TEV Keepa 12.30.26.xlsx"
)


def _client() -> TestClient:
    app = FastAPI()
    app.state.limiter = limiter
    app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)
    app.include_router(api.router, prefix="/api/v1")
    limiter.reset()
    return TestClient(app)


def _xlsx_bytes(headers) -> bytes:
    workbook = Workbook()
    sheet = workbook.active
    sheet.append(list(headers))
    sheet.append(["198605611698"] + [""] * (len(headers) - 1))
    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


def test_expected_columns_endpoint_returns_63_headers():
    client = _client()
    response = client.get("/api/v1/keepa-column-checker/expected")
    assert response.status_code == 200
    body = response.json()
    assert body["count"] == 63
    assert [item["name"] for item in body["columns"]] == list(EXPECTED_KEEPA_COLUMNS)


def test_check_reference_file_passes():
    client = _client()
    response = client.post(
        "/api/v1/keepa-column-checker/check",
        files=[
            (
                "files",
                (
                    FIXTURE.name,
                    FIXTURE.read_bytes(),
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                ),
            )
        ],
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["summary"]["passed"] == 1
    assert body["files"][0]["status"] == "pass"


def test_correct_returns_rewritten_workbook():
    client = _client()
    headers = list(EXPECTED_KEEPA_COLUMNS) + ["Temp Flag"]
    response = client.post(
        "/api/v1/keepa-column-checker/correct",
        files=[
            (
                "files",
                (
                    "broken.xlsx",
                    _xlsx_bytes(headers),
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                ),
            )
        ],
    )
    assert response.status_code == 200, response.text
    assert "broken corrected.xlsx" in response.headers.get("content-disposition", "")
    workbook = load_workbook(io.BytesIO(response.content))
    values = [cell.value for cell in workbook.active[1]]
    assert values[:63] == list(EXPECTED_KEEPA_COLUMNS)
    assert values[63] == "Temp Flag"


def test_unsupported_file_is_rejected():
    client = _client()
    response = client.post(
        "/api/v1/keepa-column-checker/check",
        files=[("files", ("notes.txt", b"hello", "text/plain"))],
    )
    assert response.status_code == 400
