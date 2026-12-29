"""Approximate IP location lookup for Live App Sessions.

Resolves a public IP to city / region / country / ISP. Results are cached in
process memory so the 20-second sessions refresh does not repeat outbound calls.
This is not a street address.
"""
from __future__ import annotations

import ipaddress
import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Any, Dict, Iterable, List, Optional
from urllib.parse import quote

import httpx

from app.config import settings

logger = logging.getLogger(__name__)

SUCCESS_TTL_SECONDS = 6 * 60 * 60
FAILURE_TTL_SECONDS = 30
LOOKUP_TIMEOUT_SECONDS = 5.0
LOOKUP_ATTEMPTS = 2
MAX_LOOKUP_WORKERS = 4
LOOKUP_URL = "https://ipwho.is/{ip}"
USER_AGENT = "MSW-Overwatch-IP-Lookup/1.0"

STATUS_OK = "ok"
STATUS_LOCAL = "local"
STATUS_MISSING_IP = "missing_ip"
STATUS_LOOKUP_FAILED = "lookup_failed"
STATUS_UNKNOWN = "unknown"
STATUS_DISABLED = "disabled"

_cache_lock = threading.Lock()
_cache: Dict[str, tuple[float, Dict[str, Optional[str]]]] = {}


def empty_location(status: str = STATUS_UNKNOWN) -> Dict[str, Optional[str]]:
    return {
        "location": None,
        "location_city": None,
        "location_region": None,
        "location_country": None,
        "location_isp": None,
        "location_status": status,
    }


def local_network_location() -> Dict[str, Optional[str]]:
    payload = empty_location(STATUS_LOCAL)
    payload["location"] = "Local network"
    return payload


def clear_ip_location_cache() -> None:
    with _cache_lock:
        _cache.clear()


def normalize_ip(value: Optional[str]) -> Optional[str]:
    """Return a canonical IP string, stripping ports and IPv4-mapped IPv6."""
    raw = (value or "").strip()
    if not raw:
        return None
    if raw.startswith("["):
        end = raw.find("]")
        if end == -1:
            return None
        raw = raw[1:end]
    elif raw.count(":") == 1 and "." in raw:
        host, _, port = raw.partition(":")
        if port.isdigit():
            raw = host
    try:
        parsed = ipaddress.ip_address(raw)
    except ValueError:
        return None
    if isinstance(parsed, ipaddress.IPv6Address) and parsed.ipv4_mapped:
        parsed = parsed.ipv4_mapped
    return str(parsed)


def is_public_ip(ip: str) -> bool:
    try:
        parsed = ipaddress.ip_address(ip)
    except ValueError:
        return False
    return bool(parsed.is_global)


def format_location_label(
    city: Optional[str],
    region: Optional[str],
    country: Optional[str],
) -> Optional[str]:
    parts: List[str] = []
    seen = set()
    for value in (city, region, country):
        text = (value or "").strip()
        if not text:
            continue
        key = text.casefold()
        if key in seen:
            continue
        seen.add(key)
        parts.append(text)
    return ", ".join(parts) or None


def _cache_get(ip: str) -> Optional[Dict[str, Optional[str]]]:
    now = time.monotonic()
    with _cache_lock:
        hit = _cache.get(ip)
        if not hit:
            return None
        expires_at, payload = hit
        if expires_at <= now:
            _cache.pop(ip, None)
            return None
        return dict(payload)


def _cache_set(ip: str, payload: Dict[str, Optional[str]], ttl_seconds: float) -> None:
    with _cache_lock:
        _cache[ip] = (time.monotonic() + ttl_seconds, dict(payload))


def _parse_lookup_payload(data: Any) -> Dict[str, Optional[str]]:
    if not isinstance(data, dict) or data.get("success") is False:
        return empty_location(STATUS_LOOKUP_FAILED)
    city = (str(data.get("city") or "").strip() or None)
    region = (str(data.get("region") or "").strip() or None)
    country = (str(data.get("country") or "").strip() or None)
    connection = data.get("connection") if isinstance(data.get("connection"), dict) else {}
    isp = (
        str(connection.get("isp") or connection.get("org") or "").strip() or None
    )
    location = format_location_label(city, region, country)
    payload = empty_location(STATUS_OK if location else STATUS_UNKNOWN)
    payload["location_city"] = city
    payload["location_region"] = region
    payload["location_country"] = country
    payload["location_isp"] = isp
    payload["location"] = location
    return payload


def _lookup_timeout_seconds() -> float:
    return float(
        getattr(settings, "ip_geolocation_timeout_seconds", LOOKUP_TIMEOUT_SECONDS)
        or LOOKUP_TIMEOUT_SECONDS
    )


def _fetch_ip_location_once(ip: str) -> Dict[str, Optional[str]]:
    url = LOOKUP_URL.format(ip=quote(ip, safe=":."))
    with httpx.Client(timeout=_lookup_timeout_seconds(), follow_redirects=True) as client:
        response = client.get(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
        response.raise_for_status()
        return _parse_lookup_payload(response.json())


def _fetch_ip_location(ip: str) -> Dict[str, Optional[str]]:
    last_payload: Optional[Dict[str, Optional[str]]] = None
    last_error: Optional[Exception] = None
    for attempt in range(LOOKUP_ATTEMPTS):
        try:
            payload = _fetch_ip_location_once(ip)
            if payload.get("location_status") != STATUS_LOOKUP_FAILED:
                return payload
            last_payload = payload
            logger.debug("IP location lookup returned no result for %s (attempt %s)", ip, attempt + 1)
        except Exception as exc:
            last_error = exc
            logger.debug("IP location lookup failed for %s (attempt %s): %s", ip, attempt + 1, exc)
    if last_payload is not None:
        return last_payload
    if last_error is not None:
        raise last_error
    return empty_location(STATUS_LOOKUP_FAILED)


def lookup_ip_location(ip_address: Optional[str]) -> Dict[str, Optional[str]]:
    """Look up one IP. Private/local addresses skip the outbound call."""
    if not getattr(settings, "ip_geolocation_enabled", True):
        return empty_location(STATUS_DISABLED)

    ip = normalize_ip(ip_address)
    if not ip:
        return empty_location(STATUS_MISSING_IP)
    if not is_public_ip(ip):
        return local_network_location()

    cached = _cache_get(ip)
    if cached is not None:
        return cached

    try:
        payload = _fetch_ip_location(ip)
        status = payload.get("location_status")
        ttl = SUCCESS_TTL_SECONDS if status in (STATUS_OK, STATUS_UNKNOWN) else FAILURE_TTL_SECONDS
        _cache_set(ip, payload, ttl)
        return dict(payload)
    except Exception as exc:
        logger.debug("IP location lookup failed for %s: %s", ip, exc)
        payload = empty_location(STATUS_LOOKUP_FAILED)
        _cache_set(ip, payload, FAILURE_TTL_SECONDS)
        return payload


def lookup_ip_locations(ip_addresses: Iterable[Optional[str]]) -> Dict[str, Dict[str, Optional[str]]]:
    """Resolve unique IPs, using cache and a small worker pool for misses."""
    unique: List[str] = []
    seen = set()
    results: Dict[str, Dict[str, Optional[str]]] = {}
    pending: List[str] = []

    for raw in ip_addresses:
        ip = normalize_ip(raw)
        if not ip or ip in seen:
            continue
        seen.add(ip)
        unique.append(ip)
        if not getattr(settings, "ip_geolocation_enabled", True):
            results[ip] = empty_location(STATUS_DISABLED)
            continue
        if not is_public_ip(ip):
            results[ip] = local_network_location()
            continue
        cached = _cache_get(ip)
        if cached is not None:
            results[ip] = cached
        else:
            pending.append(ip)

    if not pending:
        return results

    workers = min(MAX_LOOKUP_WORKERS, len(pending))
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = {pool.submit(lookup_ip_location, ip): ip for ip in pending}
        for future in as_completed(futures):
            ip = futures[future]
            try:
                results[ip] = future.result()
            except Exception as exc:
                logger.debug("IP location worker failed for %s: %s", ip, exc)
                results[ip] = empty_location(STATUS_LOOKUP_FAILED)
    return results


def enrich_sessions_with_location(sessions: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Attach approximate location fields to presence session dicts in place."""
    locations = lookup_ip_locations(session.get("ip_address") for session in sessions)
    for session in sessions:
        ip = normalize_ip(session.get("ip_address"))
        if not ip:
            session.update(empty_location(STATUS_MISSING_IP))
            continue
        payload = locations.get(ip) or empty_location(STATUS_LOOKUP_FAILED)
        session.update(payload)
    return sessions
