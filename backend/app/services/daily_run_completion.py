"""Helpers to finalize daily/import runs without duplicate completion emails per job."""
from __future__ import annotations

import asyncio
import logging
import re
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from typing import AsyncIterator, Optional
from uuid import UUID

from supabase import Client

from app.repositories.job_repository import JobRepository
from app.services.email_service import EmailService
from app.services.report_service import ReportService
from app.utils.email_recipient_utils import parse_recipient_csv

logger = logging.getLogger(__name__)

API_KEEPA_RUN_BLOCKED_MESSAGE = (
    "You are not allowed to use this feature as there is an API run ongoing. "
    "Wait until the current Express Job or API Mode Daily Run finishes."
)

_category_daily_run_locks: dict[str, asyncio.Lock] = {}
_api_keepa_start_lock = asyncio.Lock()
_JOB_DATE_RE = re.compile(r"(20\d{2}-\d{2}-\d{2})\s*$")
_JOB_SLOT_RE = re.compile(r"(?:Uploaded Report|Off Price Report)\s+(\d{2}:\d{2})\s+-\s+20\d{2}-\d{2}-\d{2}\s*$")
PRIMARY_RUN_SLOT = "daily"
_START_CLAIM_TABLE = "daily_run_start_claims"
# Import Mode waits up to 15 minutes for a file, then finishes in about a minute.
# Anything still pending with zero batches after this is a dead row, not a live run.
ABANDONED_UPLOADED_RUN_MINUTES = 30


def _uploaded_daily_job_name_prefix(category: str, run_slot: Optional[str] = None) -> str:
    prefix = f"Daily {category.strip().upper()} Uploaded Report"
    slot = normalize_run_slot(run_slot)
    if slot != PRIMARY_RUN_SLOT:
        prefix = f"{prefix} {slot[:2]}:{slot[2:]}"
    return prefix


def normalize_run_slot(run_slot: Optional[str] = None) -> str:
    text = str(run_slot or "").strip().lower()
    if not text or text == PRIMARY_RUN_SLOT:
        return PRIMARY_RUN_SLOT
    digits = "".join(ch for ch in text if ch.isdigit())
    if len(digits) == 4:
        hour = int(digits[:2])
        minute = int(digits[2:])
        if 0 <= hour <= 23 and 0 <= minute <= 59:
            return digits
    if len(text) == 5 and text[2] == ":":
        try:
            hour = int(text[:2])
            minute = int(text[3:])
        except ValueError:
            return PRIMARY_RUN_SLOT
        if 0 <= hour <= 23 and 0 <= minute <= 59:
            return f"{hour:02d}{minute:02d}"
    return PRIMARY_RUN_SLOT


def run_slot_from_clock(hour: Optional[int], minute: Optional[int], *, primary: bool = False) -> str:
    if primary or hour is None or minute is None:
        return PRIMARY_RUN_SLOT
    return normalize_run_slot(f"{int(hour):02d}{int(minute):02d}")


def daily_job_name(
    category: str,
    run_date: str,
    *,
    uploaded: bool,
    run_slot: Optional[str] = None,
) -> str:
    kind = "Uploaded Report" if uploaded else "Off Price Report"
    slot = normalize_run_slot(run_slot)
    if slot == PRIMARY_RUN_SLOT:
        return f"Daily {category.strip().upper()} {kind} - {run_date}"
    return f"Daily {category.strip().upper()} {kind} {slot[:2]}:{slot[2:]} - {run_date}"


def run_slot_from_job_name(job_name: Optional[str]) -> str:
    match = _JOB_SLOT_RE.search(str(job_name or "").strip())
    if not match:
        return PRIMARY_RUN_SLOT
    return normalize_run_slot(match.group(1))


def _normalize_vendor(category: Optional[str]) -> str:
    return (category or "").strip().lower()


def daily_run_kind_from_job_name(job_name: Optional[str]) -> str:
    name = (job_name or "").strip()
    if "Uploaded Report" in name:
        return "uploaded"
    return "api"


def _is_uploaded_daily_job_name(job_name: Optional[str]) -> bool:
    return "uploaded report" in (job_name or "").lower()


def find_active_api_keepa_job(
    db: Client,
    *,
    exclude_job_id: Optional[str] = None,
) -> Optional[dict]:
    """Return the first pending/processing Keepa API job (Express or API Daily Run).

    Import Mode daily jobs (Uploaded Report) are ignored so they can overlap.
    """
    exclude = str(exclude_job_id).strip() if exclude_job_id else ""
    try:
        resp = (
            db.table("batch_jobs")
            .select("id, job_name, status")
            .in_("status", ["pending", "processing"])
            .order("created_at")
            .limit(200)
            .execute()
        )
    except Exception as exc:
        logger.warning("Could not check active API Keepa jobs: %s", exc)
        return None

    for row in resp.data or []:
        if not isinstance(row, dict):
            continue
        if exclude and str(row.get("id") or "") == exclude:
            continue
        if _is_uploaded_daily_job_name(row.get("job_name")):
            continue
        return row
    return None


@asynccontextmanager
async def api_keepa_exclusive_start(
    db: Client,
    *,
    exclude_job_id: Optional[str] = None,
) -> AsyncIterator[Optional[dict]]:
    """Hold the start lock while checking (and, for callers, creating) an API Keepa job."""
    async with _api_keepa_start_lock:
        conflict = await asyncio.to_thread(
            find_active_api_keepa_job,
            db,
            exclude_job_id=exclude_job_id,
        )
        yield conflict


async def api_keepa_job_conflict(
    db: Client,
    *,
    exclude_job_id: Optional[str] = None,
) -> Optional[dict]:
    """Serialize start checks so two API Keepa jobs cannot slip through together."""
    async with api_keepa_exclusive_start(db, exclude_job_id=exclude_job_id) as conflict:
        return conflict


def resolve_daily_run_date(job_data: dict) -> Optional[str]:
    """YYYY-MM-DD for the daily run, from job_name or completed_at/created_at."""
    name = str(job_data.get("job_name") or "")
    match = _JOB_DATE_RE.search(name)
    if match:
        return match.group(1)
    for key in ("completed_at", "created_at"):
        raw = job_data.get(key)
        if not raw:
            continue
        try:
            return str(raw)[:10]
        except Exception:
            continue
    return None


def _category_daily_run_lock(category: str) -> asyncio.Lock:
    normalized = _normalize_vendor(category)
    return _category_daily_run_locks.setdefault(normalized, asyncio.Lock())


async def try_acquire_category_daily_run_lock(category: str) -> bool:
    """Return False when another daily run for this vendor is already executing."""
    lock = _category_daily_run_lock(category)
    if lock.locked():
        return False
    await lock.acquire()
    return True


async def acquire_category_daily_run_lock(category: str) -> None:
    """Wait until this vendor is free (Trigger Import / forced rerun)."""
    lock = _category_daily_run_lock(category)
    if lock.locked():
        logger.info(
            "%s daily run already in progress; waiting to start queued import/trigger",
            _normalize_vendor(category).upper(),
        )
    await lock.acquire()


def release_category_daily_run_lock(category: str) -> None:
    normalized = _normalize_vendor(category)
    lock = _category_daily_run_locks.get(normalized)
    if lock and lock.locked():
        lock.release()


def scheduled_uploaded_run_completed_today(
    db: Client,
    category: str,
    run_date: str,
    run_slot: Optional[str] = None,
) -> bool:
    """True if this uploaded-mode slot already finished successfully today."""
    prefix = f"{_uploaded_daily_job_name_prefix(category, run_slot)} - {run_date}"
    try:
        resp = (
            db.table("batch_jobs")
            .select("id")
            .eq("status", "completed")
            .ilike("job_name", f"{prefix}%")
            .limit(1)
            .execute()
        )
        return bool(resp.data)
    except Exception as exc:
        logger.warning("Could not check uploaded daily completion for %s: %s", category, exc)
        return False


def uploaded_daily_run_in_progress(db: Client, category: str) -> bool:
    """True when a pending/processing uploaded daily job exists for this vendor."""
    prefix = _uploaded_daily_job_name_prefix(category)
    try:
        resp = (
            db.table("batch_jobs")
            .select("id")
            .in_("status", ["pending", "processing"])
            .ilike("job_name", f"{prefix}%")
            .limit(1)
            .execute()
        )
        return bool(resp.data)
    except Exception as exc:
        logger.warning("Could not check in-progress uploaded daily run for %s: %s", category, exc)
        return False


def _is_unique_violation(exc: Exception) -> bool:
    msg = str(exc).lower()
    return "duplicate" in msg or "unique" in msg or "23505" in msg


def _parse_utc_naive(value) -> Optional[datetime]:
    if not value:
        return None
    text = str(value).strip().replace("Z", "+00:00")
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is not None:
        parsed = parsed.astimezone(timezone.utc).replace(tzinfo=None)
    return parsed


def try_claim_scheduled_uploaded_run(
    db: Client,
    category: str,
    run_date: str,
    run_slot: Optional[str] = None,
) -> bool:
    """Claim a scheduled Import Mode slot. False only when another worker owns it.

    A missing table or other unexpected error fails open so a daily run and its
    completion email still happen. Unique violations are the lost race.
    """
    vendor = _normalize_vendor(category)
    slot = normalize_run_slot(run_slot)
    if not vendor or not run_date:
        return True
    payload = {
        "vendor_code": vendor,
        "run_date": run_date,
        "run_kind": "uploaded",
        "run_slot": slot,
        "claimed_at": datetime.utcnow().isoformat(),
    }
    try:
        resp = db.table(_START_CLAIM_TABLE).insert(payload).execute()
    except Exception as exc:
        if _is_unique_violation(exc):
            logger.info(
                "Scheduled %s import run for %s %s already claimed by another worker",
                vendor.upper(),
                run_date,
                slot,
            )
            return False
        if "run_slot" in str(exc).lower():
            if slot != PRIMARY_RUN_SLOT:
                logger.warning(
                    "daily_run_start_claims.run_slot is missing; extra %s import run for %s continues without a slot lock",
                    vendor.upper(),
                    run_date,
                )
                return True
            return _try_claim_scheduled_uploaded_run_legacy(db, vendor, run_date)
        logger.warning(
            "Could not claim scheduled %s import run for %s (%s); continuing without the lock",
            vendor.upper(),
            run_date,
            exc,
        )
        return True
    if not getattr(resp, "data", None):
        # Insert did not raise. Treat that as ownership so a client that omits
        # the returned row cannot skip the run and its completion email.
        return True
    return True


def _try_claim_scheduled_uploaded_run_legacy(db: Client, vendor: str, run_date: str) -> bool:
    payload = {
        "vendor_code": vendor,
        "run_date": run_date,
        "run_kind": "uploaded",
        "claimed_at": datetime.utcnow().isoformat(),
    }
    try:
        db.table(_START_CLAIM_TABLE).insert(payload).execute()
        return True
    except Exception as exc:
        if _is_unique_violation(exc):
            logger.info(
                "Scheduled %s import run for %s already claimed by another worker",
                vendor.upper(),
                run_date,
            )
            return False
        logger.warning(
            "Could not claim scheduled %s import run for %s (%s); continuing without the lock",
            vendor.upper(),
            run_date,
            exc,
        )
        return True


def release_scheduled_uploaded_run_claim(
    db: Client,
    category: str,
    run_date: str,
    run_slot: Optional[str] = None,
) -> None:
    """Drop a scheduled Import Mode claim after a failed or abandoned attempt."""
    vendor = _normalize_vendor(category)
    slot = normalize_run_slot(run_slot)
    if not vendor or not run_date:
        return
    try:
        query = (
            db.table(_START_CLAIM_TABLE)
            .delete()
            .eq("vendor_code", vendor)
            .eq("run_date", run_date)
            .eq("run_kind", "uploaded")
        )
        try:
            query.eq("run_slot", slot).execute()
        except Exception as slot_exc:
            if "run_slot" not in str(slot_exc).lower():
                raise
            (
                db.table(_START_CLAIM_TABLE)
                .delete()
                .eq("vendor_code", vendor)
                .eq("run_date", run_date)
                .eq("run_kind", "uploaded")
                .execute()
            )
    except Exception as exc:
        logger.warning(
            "Could not release scheduled import claim for %s %s: %s",
            vendor,
            run_date,
            exc,
        )


def fail_pending_uploaded_job(db: Client, job_id: str, error_message: str) -> bool:
    """Mark one still-pending import job failed. Does not send email."""
    message = (error_message or "Import run stopped before it finished.").strip()
    if len(message) > 500:
        message = message[:497] + "..."
    try:
        resp = (
            db.table("batch_jobs")
            .update({
                "status": "failed",
                "completed_at": datetime.utcnow().isoformat(),
                "error_message": message,
            })
            .eq("id", str(job_id))
            .eq("status", "pending")
            .execute()
        )
        return bool(getattr(resp, "data", None))
    except Exception as exc:
        logger.warning("Could not fail pending import job %s: %s", job_id, exc)
        return False


def fail_abandoned_uploaded_daily_jobs(
    db: Client,
    *,
    older_than_minutes: int = ABANDONED_UPLOADED_RUN_MINUTES,
) -> int:
    """Fail Import Mode daily jobs left pending with no finished batches.

    API Mode jobs and any import job that already completed a batch are left
    alone. Releasing the start claim lets the next scheduled run or Trigger
    Import proceed. No completion email is sent for these rows.
    """
    cutoff = datetime.utcnow() - timedelta(minutes=max(1, int(older_than_minutes)))
    try:
        resp = (
            db.table("batch_jobs")
            .select("id, job_name, status, created_at, completed_batches, map_vendor_type")
            .eq("status", "pending")
            .ilike("job_name", "Daily %Uploaded Report%")
            .limit(200)
            .execute()
        )
    except Exception as exc:
        logger.warning("Could not list abandoned import runs: %s", exc)
        return 0

    failed = 0
    for row in resp.data or []:
        if not isinstance(row, dict):
            continue
        name = str(row.get("job_name") or "")
        if "uploaded report" not in name.lower():
            continue
        if int(row.get("completed_batches") or 0) > 0:
            continue
        created = _parse_utc_naive(row.get("created_at"))
        if created is None or created > cutoff:
            continue
        job_id = str(row.get("id") or "").strip()
        if not job_id:
            continue
        if not fail_pending_uploaded_job(
            db,
            job_id,
            "Import run was abandoned before it finished (no batches completed).",
        ):
            continue
        failed += 1
        run_date = resolve_daily_run_date(row)
        vendor = (row.get("map_vendor_type") or "").strip().lower() or _vendor_from_daily_job_name(name)
        if vendor and run_date:
            release_scheduled_uploaded_run_claim(
                db, vendor, run_date, run_slot_from_job_name(name)
            )
    if failed:
        logger.info("Marked %s abandoned import run(s) as failed", failed)
    return failed


def daily_run_email_already_claimed(
    db: Client,
    category: str,
    run_date: str,
    *,
    run_kind: str = "uploaded",
) -> bool:
    """True when a completion email claim already exists for this vendor/day/kind."""
    vendor = _normalize_vendor(category)
    kind = (run_kind or "uploaded").strip().lower()
    if kind not in {"uploaded", "api"}:
        kind = "uploaded"
    try:
        resp = (
            db.table("daily_run_email_claims")
            .select("vendor_code")
            .eq("vendor_code", vendor)
            .eq("run_date", run_date)
            .eq("run_kind", kind)
            .limit(1)
            .execute()
        )
        return bool(resp.data)
    except Exception as exc:
        logger.warning(
            "Could not check daily_run_email_claims for %s %s %s: %s",
            vendor,
            run_date,
            kind,
            exc,
        )
        # Fallback: any sibling job already marked emailed
        return _sibling_completion_email_sent(db, vendor, run_date, kind)


def _sibling_completion_email_sent(
    db: Client,
    vendor: str,
    run_date: str,
    run_kind: str,
) -> bool:
    """Best-effort fallback when the claims table is missing."""
    if run_kind == "uploaded":
        prefix = f"Daily {vendor.upper()} Uploaded Report - {run_date}"
    else:
        prefix = f"Daily {vendor.upper()} Off Price Report - {run_date}"
    try:
        resp = (
            db.table("batch_jobs")
            .select("id")
            .ilike("job_name", f"{prefix}%")
            .not_.is_("completion_email_sent_at", "null")
            .limit(1)
            .execute()
        )
        return bool(resp.data)
    except Exception as exc:
        logger.warning("Sibling email check failed for %s: %s", vendor, exc)
        return False


def claim_completion_email_send(db: Client, job_id: str) -> bool:
    """Atomically reserve a job so only one worker sends its completion email."""
    now = datetime.utcnow().isoformat()
    try:
        resp = (
            db.table("batch_jobs")
            .update({"completion_email_sent_at": now})
            .eq("id", job_id)
            .is_("completion_email_sent_at", "null")
            .execute()
        )
        return bool(resp.data)
    except Exception as exc:
        logger.warning("Could not claim completion email for job %s: %s", job_id, exc)
        return False


def release_completion_email_claim(db: Client, job_id: str) -> None:
    """Clear the send reservation so a later retry can email this job."""
    try:
        db.table("batch_jobs").update({"completion_email_sent_at": None}).eq("id", job_id).execute()
    except Exception as exc:
        logger.warning("Could not release completion email claim for job %s: %s", job_id, exc)


def claim_daily_run_email_for_vendor_day(
    db: Client,
    *,
    vendor: str,
    run_date: str,
    run_kind: str,
    job_id: str,
) -> bool:
    """
    Record that a vendor/day/kind completion email was attempted.

    Historically this gated "one email per vendor per day". Sending is now once
    per job only (see ``claim_completion_email_send``), so callers should not
    skip mail based on this return value. Kept for compatibility / optional audit.
    """
    vendor_code = _normalize_vendor(vendor)
    kind = (run_kind or "uploaded").strip().lower()
    if kind not in {"uploaded", "api"}:
        kind = "uploaded"
    if not vendor_code or not run_date:
        return True

    payload = {
        "vendor_code": vendor_code,
        "run_date": run_date,
        "run_kind": kind,
        "job_id": job_id,
        "claimed_at": datetime.utcnow().isoformat(),
    }
    try:
        resp = db.table("daily_run_email_claims").insert(payload).execute()
        return bool(resp.data)
    except Exception as exc:
        msg = str(exc).lower()
        if "duplicate" in msg or "unique" in msg or "23505" in msg:
            logger.info(
                "daily_run_email_claims already has %s %s (%s); newer job %s may still email",
                vendor_code.upper(),
                run_date,
                kind,
                job_id,
            )
            return False
        logger.warning(
            "daily_run_email_claims insert failed for %s %s: %s",
            vendor_code,
            run_date,
            exc,
        )
        if _sibling_completion_email_sent(db, vendor_code, run_date, kind):
            return False
        return True


def send_daily_run_completion_email_for_job(
    db: Client,
    job_id: UUID,
    *,
    email_subject_template: Optional[str] = None,
    email_body_template: Optional[str] = None,
) -> bool:
    """
    Generate the off-price CSV and email it once per job.

    A new Import / Trigger run gets its own job id, so it can email again the same
    calendar day. Successful sends keep ``completion_email_sent_at``. Failed or
    skipped sends release that reservation so the job can be retried.
    """
    job_id_str = str(job_id)
    if not claim_completion_email_send(db, job_id_str):
        logger.info("Completion email already sent for job %s; skipping duplicate", job_id_str)
        return False

    is_daily_run = False
    try:
        job_resp = db.table("batch_jobs").select("*").eq("id", job_id_str).limit(1).execute()
        if not job_resp.data:
            logger.warning("Cannot send completion email — job %s not found", job_id_str)
            release_completion_email_claim(db, job_id_str)
            return False

        job_data = job_resp.data[0]
        if (job_data.get("status") or "").strip().lower() != "completed":
            logger.info(
                "Skipping completion email for job %s — status is %r",
                job_id_str,
                job_data.get("status"),
            )
            release_completion_email_claim(db, job_id_str)
            return False

        job_name = job_data.get("job_name") or "Express Job"
        vendor = (job_data.get("map_vendor_type") or "").strip().lower() or None
        off_price_scope = job_data.get("off_price_scope") or "buybox_only"
        recipient_csv = job_data.get("email_recipients")
        bcc_csv = job_data.get("email_bcc_recipients")
        is_daily_run = JobRepository._is_daily_run_job(job_name)

        recipient_csv = recipient_csv if recipient_csv and str(recipient_csv).strip() else None
        bcc_list = parse_recipient_csv(
            bcc_csv if bcc_csv and str(bcc_csv).strip() else None
        )
        has_recipients = bool(parse_recipient_csv(recipient_csv)) or bool(bcc_list)
        if is_daily_run and not has_recipients:
            logger.info("Daily run job %s has no recipients configured; skipping email", job_id_str)
            release_completion_email_claim(db, job_id_str)
            refresh_live_analytics_snapshots(db)
            return False

        report_service = ReportService(db)
        csv_bytes, filename, alerts_count = report_service.generate_csv_for_job(
            job_id,
            job_name,
            map_vendor_type=vendor,
            off_price_scope=off_price_scope,
        )
        total_upcs = report_service.get_total_upcs_for_job(job_id)

        mailer = EmailService()
        send_kwargs = dict(
            csv_bytes=csv_bytes,
            filename=filename,
            job_name=job_name,
            total_upcs=total_upcs,
            alerts_count=alerts_count,
            recipient_email=recipient_csv,
            vendor=vendor,
            bcc_emails=bcc_list,
            use_default_recipients=not is_daily_run,
            email_subject_template=email_subject_template,
            email_body_template=email_body_template,
        )
        sent = mailer.send_csv_report(**send_kwargs)
        if not sent:
            logger.warning("Retrying completion email for job %s", job_id_str)
            sent = mailer.send_csv_report(**send_kwargs)
        if sent:
            logger.info("Completion email sent for job %s", job_id_str)
        else:
            logger.error("Failed to send completion email for job %s", job_id_str)
            release_completion_email_claim(db, job_id_str)

        if is_daily_run:
            refresh_live_analytics_snapshots(db)

        return sent
    except Exception:
        logger.exception("Completion email step failed for job %s", job_id_str)
        release_completion_email_claim(db, job_id_str)
        if is_daily_run:
            refresh_live_analytics_snapshots(db)
        return False


def refresh_live_analytics_snapshots(db: Client) -> None:
    """Recompute and persist daily/week/month/year archives after a Daily Run."""
    try:
        from app.services.off_price_analytics_service import OffPriceAnalyticsService

        svc = OffPriceAnalyticsService(db)
        for period in ("daily", "weekly", "monthly", "yearly"):
            svc.get_off_price_summary(
                period,  # type: ignore[arg-type]
                offset=0,
                persist=True,
                force_persist=True,
                user_id=None,
            )
        logger.info("Live analytics snapshots refreshed after Daily Run")
    except Exception as exc:
        logger.warning("Live analytics snapshot refresh failed: %s", exc)


def _vendor_from_daily_job_name(job_name: str) -> Optional[str]:
    # "Daily CLK Uploaded Report - 2026-07-02" / "Daily BOR Off Price Report - ..."
    parts = (job_name or "").split()
    if len(parts) >= 2 and parts[0].lower() == "daily":
        return parts[1].strip().lower() or None
    return None
