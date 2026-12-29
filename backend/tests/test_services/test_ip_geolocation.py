"""Approximate IP location lookup for Live App Sessions."""

from app.services import ip_geolocation
from app.services.ip_geolocation import (
    enrich_sessions_with_location,
    format_location_label,
    lookup_ip_location,
    normalize_ip,
)


class _FakeResponse:
    def __init__(self, payload, status_code=200):
        self._payload = payload
        self.status_code = status_code

    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError(f"HTTP {self.status_code}")

    def json(self):
        return self._payload


class _FakeClient:
    def __init__(self, payload=None, error=None, calls=None):
        self.payload = payload
        self.error = error
        self.calls = calls if calls is not None else []

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False

    def get(self, url, headers=None):
        self.calls.append(url)
        if self.error:
            raise self.error
        return _FakeResponse(self.payload)


def setup_function():
    ip_geolocation.clear_ip_location_cache()


def test_normalize_ip_strips_ipv4_port_and_mapped_ipv6():
    assert normalize_ip(" 49.150.232.207 ") == "49.150.232.207"
    assert normalize_ip("49.150.232.207:443") == "49.150.232.207"
    assert normalize_ip("::ffff:8.8.8.8") == "8.8.8.8"
    assert normalize_ip("[2001:db8::1]:443") == "2001:db8::1"
    assert normalize_ip("not-an-ip") is None
    assert normalize_ip("") is None


def test_format_location_label_skips_duplicate_region():
    assert format_location_label("Singapore", "Singapore", "Singapore") == "Singapore"
    assert (
        format_location_label("San Fernando", "Ilocos (Region I)", "Philippines")
        == "San Fernando, Ilocos (Region I), Philippines"
    )
    assert format_location_label(None, None, None) is None


def test_private_ip_skips_outbound_lookup(monkeypatch):
    calls = []

    def fail_fetch(ip):
        calls.append(ip)
        raise AssertionError("private IPs must not be looked up")

    monkeypatch.setattr(ip_geolocation, "_fetch_ip_location", fail_fetch)
    result = lookup_ip_location("192.168.1.20")
    assert result["location"] == "Local network"
    assert result["location_status"] == "local"
    assert calls == []


def test_public_ip_lookup_is_cached(monkeypatch):
    calls = []
    payload = {
        "success": True,
        "city": "San Fernando",
        "region": "Ilocos (Region I)",
        "country": "Philippines",
        "connection": {"isp": "Philippine Long Distance Telephone Co."},
    }

    def fake_client(*args, **kwargs):
        return _FakeClient(payload=payload, calls=calls)

    monkeypatch.setattr(ip_geolocation.httpx, "Client", fake_client)

    first = lookup_ip_location("49.150.232.207")
    second = lookup_ip_location("49.150.232.207")

    assert first["location"] == "San Fernando, Ilocos (Region I), Philippines"
    assert first["location_isp"] == "Philippine Long Distance Telephone Co."
    assert first["location_status"] == "ok"
    assert second == first
    assert len(calls) == 1
    assert calls[0].endswith("/49.150.232.207")


def test_lookup_failure_returns_empty_location(monkeypatch):
    calls = []

    def fake_client(*args, **kwargs):
        return _FakeClient(error=RuntimeError("timeout"), calls=calls)

    monkeypatch.setattr(ip_geolocation.httpx, "Client", fake_client)
    result = lookup_ip_location("8.8.8.8")
    assert result["location"] is None
    assert result["location_isp"] is None
    assert result["location_status"] == "lookup_failed"
    assert len(calls) == 2


def test_lookup_retries_after_transient_failure(monkeypatch):
    calls = []
    attempts = {"count": 0}
    payload = {
        "success": True,
        "city": "San Jose",
        "region": "California",
        "country": "United States",
        "connection": {"isp": "Google LLC"},
    }

    def fake_client(*args, **kwargs):
        attempts["count"] += 1
        if attempts["count"] == 1:
            return _FakeClient(error=RuntimeError("timeout"), calls=calls)
        return _FakeClient(payload=payload, calls=calls)

    monkeypatch.setattr(ip_geolocation.httpx, "Client", fake_client)
    result = lookup_ip_location("8.8.8.8")
    assert result["location"] == "San Jose, California, United States"
    assert result["location_status"] == "ok"
    assert len(calls) == 2


def test_enrich_sessions_attaches_location(monkeypatch):
    monkeypatch.setattr(
        ip_geolocation,
        "lookup_ip_locations",
        lambda ips: {
            "8.8.8.8": {
                "location": "San Jose, California, United States",
                "location_city": "San Jose",
                "location_region": "California",
                "location_country": "United States",
                "location_isp": "Google LLC",
                "location_status": "ok",
            }
        },
    )
    sessions = [{"ip_address": "8.8.8.8"}, {"ip_address": None}]
    enrich_sessions_with_location(sessions)
    assert sessions[0]["location"] == "San Jose, California, United States"
    assert sessions[0]["location_isp"] == "Google LLC"
    assert sessions[1]["location"] is None
    assert sessions[1]["location_status"] == "missing_ip"
