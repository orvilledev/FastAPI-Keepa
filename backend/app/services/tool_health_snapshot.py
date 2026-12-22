"""Collect live occupancy, audit, and dependency signals for Tool Health.

All reads are best-effort. A single source failing must not hide the rest of
the board, and this module never writes application data.
"""
from __future__ import annotations

import logging
import time
from datetime import datetime
from typing import Any, Dict, List, Optional

from supabase import Client

from app.email_transport import get_email_transport_state
from app.maintenance import get_maintenance_state
from app.repositories.user_presence_repository import UserPresenceRepository
from app.scheduler import scheduler
from app.services.tool_health import (
    LOOKBACK,
    aggregate_audit_by_tool,
    build_tool_rows,
    group_presence_by_tool,
    parse_ts,
    summarize_tools,
    utcnow,
    working_state_from_sources,
)

logger = logging.getLogger(__name__)

_AUDIT_COLUMNS = (
    "action, label, user_id, user_display_name, user_email, client_type, "
    "path, status_code, detail, created_at"
)


def _safe(label: str, fn, default):
    try:
        return fn()
    except Exception as exc:
        logger.warning("tool health %s failed: %s", label, exc)
        return default


def ping_database(db: Client) -> Dict[str, Any]:
    started = time.perf_counter()
    db.table("profiles").select("id").limit(1).execute()
    latency_ms = int(round((time.perf_counter() - started) * 1000))
    return {"ok": True, "latency_ms": latency_ms}


def load_presence(db: Client) -> Dict[str, Any]:
    return UserPresenceRepository(db).list_live_sessions()


def load_audit_logs(db: Client, *, now: Optional[datetime] = None) -> List[Dict[str, Any]]:
    now = now or utcnow()
    since = (now - LOOKBACK).isoformat()
    response = (
        db.table("audit_logs")
        .select(_AUDIT_COLUMNS)
        .gte("created_at", since)
        .order("created_at", desc=True)
        .limit(2500)
        .execute()
    )
    return list(response.data or [])


def load_jobs(db: Client) -> List[Dict[str, Any]]:
    response = (
        db.table("batch_jobs")
        .select("id, job_name, status, created_at, completed_at")
        .order("created_at", desc=True)
        .limit(300)
        .execute()
    )
    return list(response.data or [])


def load_bin_counter_sessions(db: Client) -> List[Dict[str, Any]]:
    response = (
        db.table("bin_counter_sessions")
        .select("id, progress_status, archived_at, updated_at, created_at")
        .is_("archived_at", "null")
        .limit(200)
        .execute()
    )
    return list(response.data or [])


def load_dimensioner_latest(db: Client) -> Optional[Dict[str, Any]]:
    response = (
        db.table("dimensioner_scans")
        .select("id, received_at, scanned_at")
        .order("received_at", desc=True)
        .limit(1)
        .execute()
    )
    rows = list(response.data or [])
    return rows[0] if rows else None


def scheduler_status() -> Dict[str, Any]:
    running = bool(getattr(scheduler, "running", False))
    jobs = []
    try:
        jobs = list(scheduler.get_jobs())
    except Exception:
        jobs = []
    return {
        "ok": running,
        "running": running,
        "job_count": len(jobs),
    }


def collect_database_snapshot(db: Client) -> Dict[str, Any]:
    now = utcnow()
    database = _safe("database ping", lambda: ping_database(db), {"ok": False, "latency_ms": None})
    presence = _safe(
        "presence",
        lambda: load_presence(db),
        {
            "as_of": now.isoformat(),
            "online_total": 0,
            "web_count": 0,
            "electron_count": 0,
            "active_count": 0,
            "idle_count": 0,
            "sessions": [],
        },
    )
    logs = _safe("audit logs", lambda: load_audit_logs(db, now=now), [])
    jobs = _safe("jobs", lambda: load_jobs(db), [])
    bin_sessions = _safe("bin counter", lambda: load_bin_counter_sessions(db), [])
    dimensioner_latest = _safe("dimensioner", lambda: load_dimensioner_latest(db), None)
    scheduler_info = _safe("scheduler", scheduler_status, {"ok": False, "running": False, "job_count": 0})
    email_state = _safe("email", get_email_transport_state, {})
    maintenance = _safe("maintenance", get_maintenance_state, {"maintenance_mode": False})

    occupancy = group_presence_by_tool(presence.get("sessions") or [])
    audit = aggregate_audit_by_tool(logs, now=now)
    working = working_state_from_sources(
        jobs=jobs,
        bin_sessions=bin_sessions,
        dimensioner_latest=dimensioner_latest,
        scheduler_running=bool(scheduler_info.get("running")),
        now=now,
    )
    failed_jobs_24h = 0
    processing_jobs = 0
    cutoff = now - LOOKBACK
    for job in jobs:
        status = job.get("status") or ""
        if status in {"pending", "processing"}:
            processing_jobs += 1
        created = parse_ts(job.get("created_at") or job.get("completed_at"))
        if status == "failed" and created and created >= cutoff:
            failed_jobs_24h += 1

    return {
        "as_of": now.isoformat(),
        "database": database,
        "presence": {
            "online_total": presence.get("online_total") or 0,
            "web_count": presence.get("web_count") or 0,
            "electron_count": presence.get("electron_count") or 0,
            "active_count": presence.get("active_count") or 0,
            "idle_count": presence.get("idle_count") or 0,
        },
        "email": email_state,
        "maintenance": {
            "maintenance_mode": bool(maintenance.get("maintenance_mode")),
            "maintenance_web": bool(maintenance.get("maintenance_web")),
            "maintenance_electron": bool(maintenance.get("maintenance_electron")),
            "message": maintenance.get("message"),
        },
        "scheduler": scheduler_info,
        "jobs": {
            "processing": processing_jobs,
            "failed_24h": failed_jobs_24h,
        },
        "dimensioner": {
            "ok": database.get("ok", False),
            "last_scan_at": (dimensioner_latest or {}).get("received_at")
            or (dimensioner_latest or {}).get("scanned_at"),
        },
        "audit_available": True,
        "audit_sample_size": len(logs),
        "_occupancy": occupancy,
        "_audit": audit,
        "_working": working,
    }


def assemble_snapshot(db_snapshot: Dict[str, Any], keepa: Dict[str, Any]) -> Dict[str, Any]:
    app_health = {
        "api": {"ok": True},
        "database": db_snapshot.get("database") or {"ok": False},
        "keepa": keepa,
        "email": db_snapshot.get("email") or {},
        "scheduler": db_snapshot.get("scheduler") or {},
        "dimensioner": db_snapshot.get("dimensioner") or {},
        "maintenance": db_snapshot.get("maintenance") or {},
        "jobs": db_snapshot.get("jobs") or {},
        "presence": db_snapshot.get("presence") or {},
    }
    tools = build_tool_rows(
        occupancy=db_snapshot.get("_occupancy") or {},
        audit=db_snapshot.get("_audit") or {},
        working=db_snapshot.get("_working") or {},
        app_health=app_health,
    )
    summary = summarize_tools(tools)
    keepa_keys = keepa.get("keys") or []
    keepa_ok = sum(1 for key in keepa_keys if key.get("ok"))
    return {
        "as_of": db_snapshot.get("as_of"),
        "summary": summary,
        "app": {
            **app_health,
            "keepa": {
                **keepa,
                "ok_keys": keepa_ok,
                "pool_size": keepa.get("pool_size") or len(keepa_keys),
            },
        },
        "tools": tools,
        "audit_available": db_snapshot.get("audit_available", True),
        "audit_sample_size": db_snapshot.get("audit_sample_size") or 0,
    }
