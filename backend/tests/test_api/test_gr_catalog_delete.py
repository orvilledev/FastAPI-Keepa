"""GRS Catalog delete-all and download-all endpoints."""
from io import BytesIO
from unittest.mock import MagicMock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from openpyxl import load_workbook

from app.api import gr_catalog
from app.database import get_supabase
from app.dependencies import get_gr_catalog_user
from app.repositories.gr_catalog_repository import GrCatalogRepository
from app.services.gr_catalog_import import EXPORT_FILENAME


def _client() -> TestClient:
    app = FastAPI()
    app.include_router(gr_catalog.router)
    app.dependency_overrides[get_gr_catalog_user] = lambda: {
        "email": "stephanie@metroshoewarehouse.com"
    }
    app.dependency_overrides[get_supabase] = lambda: object()
    return TestClient(app)


def test_delete_all_returns_removed_count():
    with patch("app.api.gr_catalog.GrCatalogRepository") as repo:
        repo.return_value.delete_all.return_value = 66
        response = _client().delete("/gr-catalog")
    assert response.status_code == 200
    assert response.json() == {"deleted": 66}


def test_delete_all_reports_missing_table():
    with patch("app.api.gr_catalog.GrCatalogRepository") as repo:
        repo.return_value.delete_all.side_effect = ValueError("The gr_catalog table is missing.")
        response = _client().delete("/gr-catalog")
    assert response.status_code == 400
    assert "missing" in response.json()["detail"]


def test_repository_delete_all_counts_then_clears_rows():
    db = MagicMock()
    table = db.table.return_value
    table.select.return_value.limit.return_value.execute.return_value = MagicMock(
        count=66, data=[{"id": "1"}]
    )
    table.delete.return_value.neq.return_value.execute.return_value = MagicMock()

    deleted = GrCatalogRepository(db).delete_all()

    assert deleted == 66
    table.delete.assert_called_once()
    table.delete.return_value.neq.assert_called_once_with("external_id", "")


def test_export_downloads_every_row():
    rows = [
        {
            "external_id": "amzn.gr.1",
            "upc_code": "111",
            "vendor": "CHA",
            "style": "UG-ZX2",
            "color": "BLACK",
            "size": "9 M",
            "name": "UG-ZX2 BLACK 9 M",
            "price": 95,
        },
        {
            "external_id": "amzn.gr.2",
            "upc_code": "222",
            "vendor": "DNK",
            "name": "UG-KANE",
            "price": 99.95,
        },
    ]
    with patch("app.api.gr_catalog.GrCatalogRepository") as repo:
        repo.return_value.list_all_records.return_value = rows
        response = _client().get("/gr-catalog/export")
    assert response.status_code == 200
    assert EXPORT_FILENAME in response.headers["content-disposition"]
    wb = load_workbook(BytesIO(response.content), data_only=True)
    try:
        values = list(wb.active.iter_rows(values_only=True))
    finally:
        wb.close()
    assert values[0][0] == "External ID"
    assert [row[0] for row in values[1:]] == ["amzn.gr.1", "amzn.gr.2"]
    assert values[2][3] in ("", None)


def test_list_all_records_reads_past_one_page():
    db = MagicMock()
    table = db.table.return_value
    pages = [[{"external_id": "a"}, {"external_id": "b"}], [{"external_id": "c"}], []]
    table.select.return_value.order.return_value.range.return_value.execute.side_effect = (
        lambda: MagicMock(data=pages.pop(0))
    )
    assert [row["external_id"] for row in GrCatalogRepository(db).list_all_records()] == [
        "a",
        "b",
        "c",
    ]
