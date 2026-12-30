"""Pack List Transfer Order generate endpoint."""
from io import BytesIO
from pathlib import Path

import openpyxl
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api import pack_list_manifest_generator
from app.database import get_supabase
from app.dependencies import get_current_user, get_pack_list_manifest_user

FIXTURE = (
    Path(__file__).resolve().parents[1]
    / "fixtures"
    / "pack_list_manifest_generator"
    / "transfer_order_input.xlsx"
)


def _client(email: str) -> TestClient:
    app = FastAPI()
    app.include_router(pack_list_manifest_generator.router)
    user = {"id": "user-1", "email": email}
    app.dependency_overrides[get_current_user] = lambda: user
    app.dependency_overrides[get_supabase] = lambda: object()
    app.dependency_overrides[get_pack_list_manifest_user] = lambda: user
    return TestClient(app)


def test_generate_transfer_order_returns_sample_workbook():
    client = _client("stephanie@metroshoewarehouse.com")
    with FIXTURE.open("rb") as handle:
        response = client.post(
            "/pack-list-manifest-generator/generate-transfer-order",
            files={
                "file": (
                    "NETSUITE TRANSFER ORDER INPUT(TEMPLATE).xlsx",
                    handle,
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                )
            },
        )
    assert response.status_code == 200
    assert response.headers["x-transfer-order-filename"] == "NETSUITE TRANSFER ORDER OUTPUT.xlsx"
    assert "NETSUITE TRANSFER ORDER OUTPUT.xlsx" in response.headers["content-disposition"]
    assert int(response.headers["x-transfer-order-count"]) == 12
    assert int(response.headers["x-transfer-order-row-count"]) == 287
    wb = openpyxl.load_workbook(BytesIO(response.content))
    try:
        assert wb.sheetnames == ["TRANSFER ORDER IMPORT", "Sheet1"]
        ws = wb["TRANSFER ORDER IMPORT"]
        assert ws["A1"].value == "Order #"
        assert ws["C2"].value == "199230255950"
        assert ws["D2"].value == 1
        assert ws.max_row == 288
    finally:
        wb.close()
