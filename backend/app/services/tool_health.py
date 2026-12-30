"""Read-only tool occupancy and health aggregation for the superadmin board.

This module never writes to presence, audit, jobs, or tool tables. Callers
collect existing snapshots and pass them in so scoring stays unit-testable.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

# Longest route prefix wins. Keep Label Station II ahead of Label Station.
TOOL_CATALOG: Tuple[Dict[str, Any], ...] = (
    {
        "id": "dashboard",
        "name": "Dashboard",
        "section": "Keepa",
        "icon": "dashboard",
        "routes": ("/dashboard",),
        "actions": ("dashboard.",),
        "api_prefixes": ("/api/v1/dashboard",),
        "client_side": False,
        "depends_on": ("api", "database"),
    },
    {
        "id": "express-jobs",
        "name": "Express Jobs",
        "section": "Keepa",
        "icon": "package",
        "routes": ("/jobs", "/reports"),
        "actions": ("job.", "batch.", "report."),
        "api_prefixes": ("/api/v1/jobs", "/api/v1/batches", "/api/v1/reports"),
        "client_side": False,
        "depends_on": ("api", "database", "keepa"),
    },
    {
        "id": "daily-runs",
        "name": "Daily Runs",
        "section": "Keepa",
        "icon": "biking",
        "routes": ("/daily-run",),
        "actions": ("scheduler.", "keepa."),
        "api_prefixes": ("/api/v1/scheduler", "/api/v1/keepa-import-export"),
        "client_side": False,
        "depends_on": ("api", "database", "keepa", "scheduler", "email"),
    },
    {
        "id": "manage-upcs",
        "name": "Manage UPCs",
        "section": "Keepa",
        "icon": "barcode",
        "routes": ("/manage-upcs", "/upcs", "/clk-upcs"),
        "actions": ("upc.",),
        "api_prefixes": ("/api/v1/upcs",),
        "client_side": False,
        "depends_on": ("api", "database"),
    },
    {
        "id": "map",
        "name": "MAP",
        "section": "Keepa",
        "icon": "dollar",
        "routes": ("/map",),
        "actions": ("map.",),
        "api_prefixes": ("/api/v1/map",),
        "client_side": False,
        "depends_on": ("api", "database"),
    },
    {
        "id": "seller-list",
        "name": "Seller List",
        "section": "Keepa",
        "icon": "users",
        "routes": ("/seller-list", "/vendor-list"),
        "actions": ("seller.",),
        "api_prefixes": ("/api/v1/sellers",),
        "client_side": False,
        "depends_on": ("api", "database"),
    },
    {
        "id": "email-list",
        "name": "Email List",
        "section": "Keepa",
        "icon": "mail",
        "routes": ("/email-list",),
        "actions": ("email.",),
        "api_prefixes": ("/api/v1/email-recipients",),
        "client_side": False,
        "depends_on": ("api", "database", "email"),
    },
    {
        "id": "ship-to-addresses",
        "name": "Ship-to Addresses",
        "section": "Keepa",
        "icon": "shipTo",
        "routes": ("/ship-to-addresses",),
        "actions": ("catalog_ship_to.", "ship_to."),
        "api_prefixes": ("/api/v1/catalog/ship-to", "/api/v1/catalog-ship-to"),
        "client_side": False,
        "depends_on": ("api", "database"),
    },
    {
        "id": "analytics",
        "name": "Off-Price Analytics",
        "section": "Keepa",
        "icon": "chart",
        "routes": ("/analytics",),
        "actions": ("analytics.",),
        "api_prefixes": ("/api/v1/analytics",),
        "client_side": False,
        "depends_on": ("api", "database"),
    },
    {
        "id": "old-skus",
        "name": "Old SKUs",
        "section": "Keepa",
        "icon": "oldSkus",
        "routes": ("/catalog/old-skus",),
        "actions": ("old_skus.", "catalog_old_skus."),
        "api_prefixes": ("/api/v1/catalog/old-skus", "/api/v1/catalog-old-skus"),
        "client_side": False,
        "depends_on": ("api", "database"),
    },
    {
        "id": "micro-tools",
        "name": "Micro Tools",
        "section": "Warehouse Tools",
        "icon": "toolbox",
        "routes": ("/micro-tools",),
        "actions": ("tool.micro_",),
        "api_prefixes": ("/api/v1/tools/micro-tools",),
        "client_side": False,
        "depends_on": ("api", "database"),
    },
    {
        "id": "tracking-scanner",
        "name": "Tracking Extractor",
        "section": "Warehouse Tools",
        "icon": "trackingExtractor",
        "routes": ("/tracking-scanner",),
        "actions": ("tracking.",),
        "api_prefixes": ("/api/v1/tracking-scanner",),
        "client_side": False,
        "depends_on": ("api", "database"),
    },
    {
        "id": "manifest-generator",
        "name": "Manifest Generator",
        "section": "Warehouse Tools",
        "icon": "manifestGenerator",
        "routes": ("/manifest-generator",),
        "actions": ("manifest.",),
        "api_prefixes": ("/api/v1/manifest-generator",),
        "client_side": False,
        "depends_on": ("api", "database"),
    },
    {
        "id": "bin-counter",
        "name": "Bin Counter",
        "section": "Warehouse Tools",
        "icon": "binCounter",
        "routes": ("/bin-counter",),
        "actions": ("bin_counter.",),
        "api_prefixes": ("/api/v1/bin-counter",),
        "client_side": False,
        "depends_on": ("api", "database"),
    },
    {
        "id": "purchase-price-catalog",
        "name": "Purchase Price Catalog",
        "section": "Warehouse Tools",
        "icon": "purchasePriceCatalog",
        "routes": ("/catalog/purchase-price",),
        "actions": ("purchase_price.", "purchase_price_catalog."),
        "api_prefixes": ("/api/v1/purchase-price-catalog",),
        "client_side": False,
        "depends_on": ("api", "database"),
    },
    {
        "id": "grade-resell-skus",
        "name": "Grade & Resell SKUs",
        "section": "Warehouse Tools",
        "icon": "barcode",
        # Includes the GRS Catalog, which is a section of this page.
        "routes": ("/grade-resell-skus", "/catalog/gr"),
        "actions": ("grade_resell.", "gr_catalog."),
        "api_prefixes": ("/api/v1/grade-resell", "/api/v1/gr-catalog"),
        "client_side": False,
        "depends_on": ("api", "database"),
    },
    {
        "id": "label-center",
        "name": "Label Center",
        "section": "Warehouse Tools",
        "icon": "labelCenter",
        "routes": ("/label-center",),
        "actions": (),
        "api_prefixes": (),
        "client_side": True,
        "depends_on": ("api",),
    },
    {
        "id": "label-station-2",
        "name": "Label Station II",
        "section": "Warehouse Tools",
        "icon": "barcode",
        "routes": ("/label-station-2",),
        "actions": ("label_station_2.",),
        "api_prefixes": ("/api/v1/label-station-2",),
        "client_side": False,
        "depends_on": ("api", "database"),
    },
    {
        "id": "label-station",
        "name": "Label Station",
        "section": "Warehouse Tools",
        "icon": "barcode",
        "routes": ("/label-station",),
        "actions": ("label_station.", "warehouse."),
        "api_prefixes": ("/api/v1/warehouse-products",),
        "client_side": False,
        "depends_on": ("api", "database"),
    },
    {
        "id": "fba-order-checker",
        "name": "FBA Order Checker",
        "section": "Warehouse Tools",
        "icon": "fbaShipmentLibrary",
        "routes": ("/fba-shipment-library",),
        "actions": ("fba_shipment.", "fba_shipment_library."),
        "api_prefixes": ("/api/v1/fba-shipment-library",),
        "client_side": False,
        "depends_on": ("api", "database"),
    },
    {
        "id": "freight-class",
        "name": "Freight Class Calculator",
        "section": "Warehouse Tools",
        "icon": "freightClassCalculator",
        "routes": ("/freight-class-calculator",),
        "actions": ("freight_class.",),
        "api_prefixes": ("/api/v1/freight-class-calculator",),
        "client_side": False,
        "depends_on": ("api", "database"),
    },
    {
        "id": "label-format-checker",
        "name": "SPD Label Format Checker",
        "section": "Warehouse Tools",
        "icon": "labelFormatChecker",
        "routes": ("/label-format-checker",),
        "actions": ("label_format_checker.",),
        "api_prefixes": ("/api/v1/label-format-checker",),
        "client_side": False,
        "depends_on": ("api", "database"),
    },
    {
        "id": "ltl-label-format-checker",
        "name": "LTL Label Format Checker",
        "section": "Warehouse Tools",
        "icon": "ltlLabelFormatChecker",
        "routes": ("/ltl-label-format-checker",),
        "actions": ("ltl_label_format_checker.",),
        "api_prefixes": ("/api/v1/ltl-label-format-checker",),
        "client_side": False,
        "depends_on": ("api", "database"),
    },
    {
        "id": "keepa-column-checker",
        "name": "Keepa Column Checker",
        "section": "Warehouse Tools",
        "icon": "labelFormatChecker",
        "routes": ("/keepa-column-checker",),
        "actions": ("keepa_column_checker.",),
        "api_prefixes": ("/api/v1/keepa-column-checker",),
        "client_side": False,
        "depends_on": ("api",),
    },
    {
        "id": "dimensioner",
        "name": "Dimensioner",
        "section": "Warehouse Tools",
        "icon": "dimensioner",
        "routes": ("/dimensioner",),
        "actions": ("dimensioner.",),
        "api_prefixes": ("/api/v1/dimensioner",),
        "client_side": False,
        "depends_on": ("api", "database", "dimensioner"),
    },
    {
        "id": "fba-box-contents",
        "name": "FBA Box Contents",
        "section": "BC Tools",
        "icon": "fbaBoxContents",
        "routes": ("/fba-box-contents",),
        "actions": ("fba_box_contents.",),
        "api_prefixes": ("/api/v1/fba-box-contents",),
        "client_side": False,
        "depends_on": ("api", "database"),
    },
    {
        "id": "stamp-carton-numbers",
        "name": "Stamp Carton Numbers",
        "section": "BC Tools",
        "icon": "stampCartonNumbers",
        "routes": ("/stamp-carton-numbers",),
        "actions": ("stamp_carton.", "fba_box_contents.stamp_"),
        "api_prefixes": ("/api/v1/fba-box-contents/stamp",),
        "client_side": False,
        "depends_on": ("api", "database"),
    },
    {
        "id": "product-catalog-formatter",
        "name": "Product Catalog Formatter",
        "section": "BC Tools",
        "icon": "productCatalog",
        "routes": ("/product-catalog-formatter",),
        "actions": ("catalog_formatter.",),
        "api_prefixes": ("/api/v1/product-catalog-formatter",),
        "client_side": False,
        "depends_on": ("api", "database"),
    },
    {
        "id": "ns-tool",
        "name": "NS Tool",
        "section": "BC Tools",
        "icon": "nsTool",
        "routes": ("/ns-tool",),
        "actions": ("ns_tool.",),
        "api_prefixes": (),
        "client_side": True,
        "depends_on": ("api",),
    },
    {
        "id": "ugg-pivot",
        "name": "UGG Pivot",
        "section": "BC Tools",
        "icon": "uggPivot",
        "routes": ("/ugg-pivot",),
        "actions": ("ugg_pivot.",),
        "api_prefixes": (),
        "client_side": True,
        "depends_on": ("api",),
    },
    {
        "id": "pack-list-manifest-generator",
        "name": "Pack List and Manifest Generator",
        "section": "BC Tools",
        "icon": "packListManifestGenerator",
        "routes": ("/pack-list-and-manifest-generator",),
        "actions": ("pack_list_manifest.",),
        "api_prefixes": ("/api/v1/pack-list-manifest-generator",),
        "client_side": False,
        "depends_on": ("api", "database"),
    },
    {
        "id": "master-sheet-trimmer",
        "name": "Master Sheet Trimmer",
        "section": "BC Tools",
        "icon": "masterSheetTrimmer",
        "routes": ("/master-sheet-trimmer",),
        "actions": ("master_sheet_trimmer.",),
        "api_prefixes": ("/api/v1/master-sheet",),
        "client_side": True,
        "depends_on": ("api",),
    },
    {
        "id": "shipment-manager",
        "name": "Shipment Manager",
        "section": "BC Tools",
        "icon": "shipmentManager",
        "routes": ("/shipment-manager",),
        "actions": ("shipment.",),
        "api_prefixes": ("/api/v1/shipments",),
        "client_side": False,
        "depends_on": ("api", "database"),
    },
    {
        "id": "team-chat",
        "name": "Team Chat",
        "section": "General",
        "icon": "teamChat",
        "routes": ("/chat",),
        "actions": ("team_chat.",),
        "api_prefixes": ("/api/v1/messenger",),
        "client_side": False,
        "depends_on": ("api", "database"),
    },
    {
        "id": "feedback",
        "name": "Feedback From Users",
        "section": "General",
        "icon": "feedback",
        "routes": ("/feedback",),
        "actions": ("feedback.",),
        "api_prefixes": ("/api/v1/feedback",),
        "client_side": False,
        "depends_on": ("api", "database"),
    },
)

SECTION_ORDER = ("Keepa", "Warehouse Tools", "BC Tools", "General")
STUCK_AFTER = timedelta(hours=3)
RECENT_WORK_SECONDS = 120
LOOKBACK = timedelta(hours=24)

_ROUTE_INDEX: Tuple[Tuple[str, str], ...] = tuple(
    sorted(
        (
            (route, tool["id"])
            for tool in TOOL_CATALOG
            for route in tool["routes"]
        ),
        key=lambda item: len(item[0]),
        reverse=True,
    )
)
_TOOLS_BY_ID = {tool["id"]: tool for tool in TOOL_CATALOG}


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def parse_ts(value: Any) -> Optional[datetime]:
    if value is None:
        return None
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    text = str(value).strip()
    if not text:
        return None
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def normalize_route(path: Optional[str]) -> str:
    raw = (path or "").strip() or "/"
    if "?" in raw:
        raw = raw.split("?", 1)[0]
    if not raw.startswith("/"):
        raw = f"/{raw}"
    if len(raw) > 1:
        raw = raw.rstrip("/")
    return raw or "/"


def match_tool_for_route(path: Optional[str]) -> Optional[str]:
    route = normalize_route(path)
    for prefix, tool_id in _ROUTE_INDEX:
        if route == prefix or route.startswith(f"{prefix}/"):
            return tool_id
    return None


def match_tool_for_audit(action: Optional[str], api_path: Optional[str]) -> Optional[str]:
    slug = (action or "").strip().lower()
    path = (api_path or "").strip()
    best_id: Optional[str] = None
    best_len = -1
    for tool in TOOL_CATALOG:
        for prefix in tool["actions"]:
            if slug.startswith(prefix) and len(prefix) > best_len:
                best_id = tool["id"]
                best_len = len(prefix)
        for prefix in tool["api_prefixes"]:
            if path.startswith(prefix) and len(prefix) > best_len:
                best_id = tool["id"]
                best_len = len(prefix)
    return best_id


def is_failed_event(row: Dict[str, Any]) -> bool:
    status = row.get("status_code")
    try:
        if status is not None and int(status) >= 400:
            return True
    except (TypeError, ValueError):
        pass
    label = str(row.get("label") or row.get("detail") or "")
    return label.endswith("(failed)")


def score_health(
    *,
    runs_24h: int,
    errors_24h: int,
    last_failed: bool,
    stuck: bool,
    dependency_down: bool,
    client_side: bool,
    app_healthy: bool,
    has_any_signal: bool,
) -> Tuple[str, int, str]:
    """Return (status, battery_percent, label)."""
    if stuck or dependency_down:
        return "down", 12, "Down"
    if last_failed and errors_24h >= 3:
        return "down", 20, "Down"
    # Earlier failures stay in the 24-hour error count, but a later successful
    # action means the tool has recovered and should show as healthy again.
    if last_failed:
        rate = (errors_24h / runs_24h) if runs_24h else 1.0
        percent = max(35, min(72, 100 - int(rate * 80) - 18))
        return "degraded", percent, "Degraded"
    if runs_24h > 0:
        return "healthy", 100, "Healthy"
    if client_side and app_healthy:
        return "healthy", 92, "Healthy"
    if has_any_signal and app_healthy:
        return "healthy", 88, "Healthy"
    if app_healthy:
        return "unknown", 0, "No recent runs"
    return "down", 8, "Down"


def _empty_occupancy() -> Dict[str, Any]:
    return {
        "open_count": 0,
        "active_count": 0,
        "idle_count": 0,
        "web_count": 0,
        "electron_count": 0,
        "users": [],
    }


def group_presence_by_tool(sessions: Sequence[Dict[str, Any]]) -> Dict[str, Dict[str, Any]]:
    grouped: Dict[str, Dict[str, Any]] = {tool["id"]: _empty_occupancy() for tool in TOOL_CATALOG}
    for session in sessions:
        tool_id = match_tool_for_route(session.get("path"))
        if not tool_id:
            continue
        bucket = grouped[tool_id]
        status = session.get("status") or "idle"
        client = session.get("client_type") or "web"
        bucket["open_count"] += 1
        if status == "active":
            bucket["active_count"] += 1
        else:
            bucket["idle_count"] += 1
        if client == "electron":
            bucket["electron_count"] += 1
        else:
            bucket["web_count"] += 1
        bucket["users"].append(
            {
                "display_name": session.get("display_name"),
                "email": session.get("email"),
                "status": status,
                "client_type": client,
                "path": session.get("path"),
                "last_activity_at": session.get("last_activity_at"),
            }
        )
    return grouped


def _hour_index(ts: datetime, now: datetime) -> Optional[int]:
    delta = now - ts
    hours_ago = int(delta.total_seconds() // 3600)
    if hours_ago < 0 or hours_ago > 23:
        return None
    return 23 - hours_ago


def aggregate_audit_by_tool(
    logs: Sequence[Dict[str, Any]],
    *,
    now: Optional[datetime] = None,
) -> Dict[str, Dict[str, Any]]:
    now = now or utcnow()
    grouped: Dict[str, Dict[str, Any]] = {}
    for tool in TOOL_CATALOG:
        grouped[tool["id"]] = {
            "runs_24h": 0,
            "errors_24h": 0,
            "unique_users": set(),
            "last_used_at": None,
            "last_success_at": None,
            "last_error_at": None,
            "last_error": None,
            "last_label": None,
            "last_failed": False,
            "recent_work": False,
            "hourly_runs": [0] * 24,
            "hourly_errors": [0] * 24,
            "recent_events": [],
        }

    for row in logs:
        tool_id = match_tool_for_audit(row.get("action"), row.get("path"))
        if not tool_id:
            continue
        created = parse_ts(row.get("created_at"))
        if not created or (now - created) > LOOKBACK:
            continue
        bucket = grouped[tool_id]
        failed = is_failed_event(row)
        bucket["runs_24h"] += 1
        if failed:
            bucket["errors_24h"] += 1
        user_key = (row.get("user_email") or row.get("user_id") or "").strip().lower()
        if user_key:
            bucket["unique_users"].add(user_key)
        hour = _hour_index(created, now)
        if hour is not None:
            bucket["hourly_runs"][hour] += 1
            if failed:
                bucket["hourly_errors"][hour] += 1
        iso = created.isoformat()
        if bucket["last_used_at"] is None:
            bucket["last_used_at"] = iso
            bucket["last_label"] = row.get("label") or row.get("detail")
            bucket["last_failed"] = failed
        if failed:
            if bucket["last_error_at"] is None:
                bucket["last_error_at"] = iso
                bucket["last_error"] = row.get("detail") or row.get("label")
        elif bucket["last_success_at"] is None:
            bucket["last_success_at"] = iso
        if (now - created).total_seconds() <= RECENT_WORK_SECONDS:
            bucket["recent_work"] = True
        if len(bucket["recent_events"]) < 8:
            bucket["recent_events"].append(
                {
                    "action": row.get("action"),
                    "label": row.get("label") or row.get("detail"),
                    "user_display_name": row.get("user_display_name"),
                    "user_email": row.get("user_email"),
                    "status_code": row.get("status_code"),
                    "failed": failed,
                    "created_at": iso,
                    "client_type": row.get("client_type"),
                }
            )

    for bucket in grouped.values():
        bucket["unique_users_24h"] = len(bucket.pop("unique_users"))
    return grouped


def keepa_dependency_down(keys: Sequence[Dict[str, Any]]) -> bool:
    if not keys:
        return True
    ok_keys = [key for key in keys if key.get("ok")]
    if not ok_keys:
        return True
    tokens = [int(key.get("tokens_left") or 0) for key in ok_keys]
    return all(value <= 0 for value in tokens)


def email_dependency_down(email_state: Dict[str, Any]) -> bool:
    effective = (email_state.get("effective_transport") or "").strip().lower()
    if effective == "graph":
        return not bool(email_state.get("graph_configured"))
    if effective == "smtp":
        return not bool(email_state.get("smtp_configured"))
    return True


def dependency_is_down(name: str, app_health: Dict[str, Any]) -> bool:
    if name == "api":
        return not bool((app_health.get("api") or {}).get("ok", True))
    if name == "database":
        return not bool((app_health.get("database") or {}).get("ok"))
    if name == "keepa":
        return keepa_dependency_down((app_health.get("keepa") or {}).get("keys") or [])
    if name == "email":
        return email_dependency_down(app_health.get("email") or {})
    if name == "scheduler":
        return not bool((app_health.get("scheduler") or {}).get("ok", True))
    if name == "dimensioner":
        # Device silence is informational; a storage/API failure is the down signal.
        return not bool((app_health.get("dimensioner") or {}).get("ok", True))
    return False


def build_tool_rows(
    *,
    occupancy: Dict[str, Dict[str, Any]],
    audit: Dict[str, Dict[str, Any]],
    working: Dict[str, Dict[str, Any]],
    app_health: Dict[str, Any],
) -> List[Dict[str, Any]]:
    app_healthy = bool((app_health.get("api") or {}).get("ok", True)) and bool(
        (app_health.get("database") or {}).get("ok")
    )
    rows: List[Dict[str, Any]] = []
    for tool in TOOL_CATALOG:
        tool_id = tool["id"]
        occ = occupancy.get(tool_id) or _empty_occupancy()
        stats = audit.get(tool_id) or {}
        work = working.get(tool_id) or {}
        stuck = bool(work.get("stuck"))
        working_now = bool(work.get("working")) or bool(stats.get("recent_work"))
        deps_down = [
            name for name in tool["depends_on"] if dependency_is_down(name, app_health)
        ]
        has_signal = bool(
            stats.get("runs_24h")
            or stats.get("last_used_at")
            or occ.get("open_count")
            or working_now
            or work.get("last_signal_at")
        )
        status, percent, label = score_health(
            runs_24h=int(stats.get("runs_24h") or 0),
            errors_24h=int(stats.get("errors_24h") or 0),
            last_failed=bool(stats.get("last_failed")),
            stuck=stuck,
            dependency_down=bool(deps_down),
            client_side=bool(tool["client_side"]),
            app_healthy=app_healthy,
            has_any_signal=has_signal,
        )
        last_used = stats.get("last_used_at") or work.get("last_signal_at")
        rows.append(
            {
                "id": tool_id,
                "name": tool["name"],
                "section": tool["section"],
                "icon": tool["icon"],
                "path": tool["routes"][0],
                "client_side": bool(tool["client_side"]),
                "depends_on": list(tool["depends_on"]),
                "dependencies_down": deps_down,
                "health_status": status,
                "health_percent": percent,
                "health_label": label,
                "open_count": occ["open_count"],
                "active_count": occ["active_count"],
                "idle_count": occ["idle_count"],
                "web_count": occ["web_count"],
                "electron_count": occ["electron_count"],
                "users": occ["users"],
                "working": working_now,
                "stuck": stuck,
                "working_detail": work.get("detail"),
                "runs_24h": int(stats.get("runs_24h") or 0),
                "errors_24h": int(stats.get("errors_24h") or 0),
                "unique_users_24h": int(stats.get("unique_users_24h") or 0),
                "last_used_at": last_used,
                "last_success_at": stats.get("last_success_at"),
                "last_error_at": stats.get("last_error_at"),
                "last_error": stats.get("last_error"),
                "last_label": stats.get("last_label") or work.get("detail"),
                "hourly_runs": stats.get("hourly_runs") or [0] * 24,
                "hourly_errors": stats.get("hourly_errors") or [0] * 24,
                "recent_events": stats.get("recent_events") or [],
            }
        )
    return rows


def summarize_tools(tools: Sequence[Dict[str, Any]]) -> Dict[str, Any]:
    healthy = sum(1 for tool in tools if tool["health_status"] == "healthy")
    degraded = sum(1 for tool in tools if tool["health_status"] == "degraded")
    down = sum(1 for tool in tools if tool["health_status"] == "down")
    unknown = sum(1 for tool in tools if tool["health_status"] == "unknown")
    in_use = sum(1 for tool in tools if tool["open_count"] > 0)
    working = sum(1 for tool in tools if tool["working"])
    attention = [
        {
            "id": tool["id"],
            "name": tool["name"],
            "health_status": tool["health_status"],
            "health_label": tool["health_label"],
            "health_percent": tool["health_percent"],
            "reason": tool.get("last_error")
            or tool.get("working_detail")
            or (
                f"{', '.join(tool['dependencies_down'])} unavailable"
                if tool.get("dependencies_down")
                else tool["health_label"]
            ),
        }
        for tool in tools
        if tool["health_status"] in {"degraded", "down"} or tool.get("stuck")
    ]
    return {
        "tool_count": len(tools),
        "healthy_count": healthy,
        "degraded_count": degraded,
        "down_count": down,
        "unknown_count": unknown,
        "in_use_count": in_use,
        "working_count": working,
        "attention": attention,
    }


def catalog_public() -> List[Dict[str, Any]]:
    return [
        {
            "id": tool["id"],
            "name": tool["name"],
            "section": tool["section"],
            "path": tool["routes"][0],
        }
        for tool in TOOL_CATALOG
    ]


def tools_in_section_order(tools: Iterable[Dict[str, Any]]) -> List[Dict[str, Any]]:
    order = {name: index for index, name in enumerate(SECTION_ORDER)}
    return sorted(tools, key=lambda tool: (order.get(tool["section"], 99), tool["name"]))


def _is_daily_job(job_name: Any) -> bool:
    return str(job_name or "").startswith("Daily ")


def _job_stuck(job: Dict[str, Any], now: datetime) -> bool:
    if (job.get("status") or "") not in {"pending", "processing"}:
        return False
    created = parse_ts(job.get("created_at"))
    return bool(created and (now - created) >= STUCK_AFTER)


def working_state_from_sources(
    *,
    jobs: List[Dict[str, Any]],
    bin_sessions: List[Dict[str, Any]],
    dimensioner_latest: Optional[Dict[str, Any]],
    scheduler_running: bool,
    now: Optional[datetime] = None,
) -> Dict[str, Dict[str, Any]]:
    now = now or utcnow()
    working: Dict[str, Dict[str, Any]] = {}

    express_running = [
        job for job in jobs
        if not _is_daily_job(job.get("job_name"))
        and (job.get("status") or "") in {"pending", "processing"}
    ]
    express_stuck = [job for job in express_running if _job_stuck(job, now)]
    latest_express = next((job for job in jobs if not _is_daily_job(job.get("job_name"))), None)
    working["express-jobs"] = {
        "working": bool(express_running),
        "stuck": bool(express_stuck),
        "detail": (
            f"{len(express_stuck)} Express job(s) stuck"
            if express_stuck
            else (f"{len(express_running)} Express job(s) running" if express_running else None)
        ),
        "last_signal_at": (latest_express or {}).get("completed_at")
        or (latest_express or {}).get("created_at"),
    }

    daily_running = [
        job for job in jobs
        if _is_daily_job(job.get("job_name"))
        and (job.get("status") or "") in {"pending", "processing"}
    ]
    daily_stuck = [job for job in daily_running if _job_stuck(job, now)]
    latest_daily = next((job for job in jobs if _is_daily_job(job.get("job_name"))), None)
    working["daily-runs"] = {
        "working": bool(daily_running),
        "stuck": bool(daily_stuck) or (not scheduler_running and bool(daily_running)),
        "detail": (
            f"{len(daily_stuck)} Daily Run(s) stuck"
            if daily_stuck
            else (f"{len(daily_running)} Daily Run(s) in progress" if daily_running else None)
        ),
        "last_signal_at": (latest_daily or {}).get("completed_at")
        or (latest_daily or {}).get("created_at"),
    }

    open_bins = [
        row for row in bin_sessions
        if (row.get("progress_status") or "") == "In Progress"
    ]
    latest_bin = None
    for row in bin_sessions:
        stamp = parse_ts(row.get("updated_at") or row.get("created_at"))
        if stamp and (latest_bin is None or stamp > latest_bin):
            latest_bin = stamp
    working["bin-counter"] = {
        "working": bool(open_bins),
        "stuck": False,
        "detail": f"{len(open_bins)} Bin Counter session(s) in progress" if open_bins else None,
        "last_signal_at": latest_bin.isoformat() if latest_bin else None,
    }

    dim_at = parse_ts(
        (dimensioner_latest or {}).get("received_at")
        or (dimensioner_latest or {}).get("scanned_at")
    )
    working["dimensioner"] = {
        "working": bool(dim_at and (now - dim_at) <= timedelta(minutes=10)),
        "stuck": False,
        "detail": (
            f"Last scan {dim_at.isoformat()}" if dim_at else "No Dimensioner scans stored yet"
        ),
        "last_signal_at": dim_at.isoformat() if dim_at else None,
    }
    return working
