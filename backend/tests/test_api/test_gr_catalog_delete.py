"""GRS Catalog delete-all endpoint."""
from unittest.mock import MagicMock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api import gr_catalog
from app.database import get_supabase
from app.dependencies import get_gr_catalog_user
from app.repositories.gr_catalog_repository import GrCatalogRepository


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
