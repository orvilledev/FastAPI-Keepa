"""Live App Sessions and Audit Log are limited to superadmin."""

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api import audit, presence
from app.database import get_supabase
from app.dependencies import get_current_user


def _client(monkeypatch, email: str, is_superadmin: bool) -> TestClient:
    monkeypatch.setattr("app.dependencies.is_superadmin_user", lambda user, db: is_superadmin)
    monkeypatch.setattr(audit.AuditLogRepository, "list_logs", lambda self, **kwargs: [])
    monkeypatch.setattr(
        presence.UserPresenceRepository, "list_live_sessions", lambda self: {"sessions": []}
    )
    monkeypatch.setattr(presence, "enrich_sessions_with_location", lambda sessions: None)

    app = FastAPI()
    app.include_router(audit.router)
    app.include_router(presence.router)
    app.dependency_overrides[get_current_user] = lambda: {"id": "user-1", "email": email}
    app.dependency_overrides[get_supabase] = lambda: object()
    return TestClient(app)


@pytest.mark.parametrize("path", ["/audit/events", "/presence/sessions"])
@pytest.mark.parametrize(
    "email",
    [
        "stephanie@metroshoewarehouse.com",
        "sunshine@metroshoewarehouse.com",
        "paolo@metroshoewarehouse.com",
    ],
)
def test_session_audit_rejects_non_superadmin(monkeypatch, path, email):
    client = _client(monkeypatch, email, is_superadmin=False)
    assert client.get(path).status_code == 403


@pytest.mark.parametrize("path", ["/audit/events", "/presence/sessions"])
def test_session_audit_allows_superadmin(monkeypatch, path):
    client = _client(monkeypatch, "admin@example.com", is_superadmin=True)
    assert client.get(path).status_code == 200
