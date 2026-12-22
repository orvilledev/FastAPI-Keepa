"""Automatic API / Import mode selection for recurring scheduled Daily Runs.

The rules are stored apart from scheduler_settings.input_mode. Only the
recurring scheduled Daily Run consults them. Manual mode and Trigger Import
Run Now keep using their existing behavior.
"""
from __future__ import annotations

import logging
import re
from datetime import date, datetime
from typing import Any, Dict, List, Optional, Tuple

logger = logging.getLogger(__name__)

TABLE = "daily_run_mode_schedules"
STORAGE_BUCKET = "daily-run-mode-schedules"
WEEKDAYS = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
VALID_MODES = {"api", "uploaded"}
VALID_CATEGORIES = {"dnk", "clk", "obz", "ref", "bor", "sff", "tev", "cha", "jfs"}
MAX_DATE_OVERRIDES = 60
_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


class ModeScheduleValidationError(ValueError):
    pass


def default_weekday_modes(mode: str = "api") -> Dict[str, str]:
    normalized = mode if mode in VALID_MODES else "api"
    return {day: normalized for day in WEEKDAYS}


def default_schedule(category: str, manual_mode: str = "api") -> Dict[str, Any]:
    return {
        "category": category,
        "enabled": False,
        "weekday_modes": default_weekday_modes(manual_mode),
        "date_overrides": [],
        "weekday_recipients": default_weekday_recipients(),
        "weekday_times": default_weekday_times(),
        "storage_ready": True,
    }


def default_recipient_rule() -> Dict[str, Any]:
    return {
        "custom": False,
        "email_recipients": "",
        "email_bcc_recipients": "",
    }


def default_weekday_recipients() -> Dict[str, Dict[str, Any]]:
    return {day: default_recipient_rule() for day in WEEKDAYS}


def default_time_rule() -> Dict[str, Any]:
    return {"custom": False, "hour": None, "minute": None}


def default_weekday_times() -> Dict[str, Dict[str, Any]]:
    return {day: default_time_rule() for day in WEEKDAYS}


def _normalize_clock(value: Any, minimum: int, maximum: int) -> Optional[int]:
    try:
        number = int(value)
    except (TypeError, ValueError):
        return None
    if number < minimum or number > maximum:
        return None
    return number


def normalize_time_rule(raw: Any) -> Dict[str, Any]:
    source = raw if isinstance(raw, dict) else {}
    custom = bool(source.get("custom", source.get("custom_time", False)))
    hour = _normalize_clock(source.get("hour"), 0, 23)
    minute = _normalize_clock(source.get("minute"), 0, 59)
    if not custom or hour is None or minute is None:
        return default_time_rule()
    return {"custom": True, "hour": hour, "minute": minute}


def normalize_weekday_times(raw: Any) -> Dict[str, Dict[str, Any]]:
    source = raw if isinstance(raw, dict) else {}
    return {day: normalize_time_rule(source.get(day)) for day in WEEKDAYS}


def effective_weekday_time(
    weekday_times: Any,
    day: str,
    default_hour: int,
    default_minute: int,
) -> Tuple[int, int]:
    rule = normalize_time_rule((weekday_times or {}).get(day) if isinstance(weekday_times, dict) else None)
    if rule["custom"]:
        return int(rule["hour"]), int(rule["minute"])
    return int(default_hour), int(default_minute)


def active_run_days(run_mode: str, custom_days: Any = None) -> List[str]:
    if str(run_mode or "").strip().lower() == "every_other_day":
        return []
    if str(run_mode or "").strip().lower() == "custom_days":
        selected = {str(day).strip().lower() for day in (custom_days or [])}
        return [day for day in WEEKDAYS if day in selected]
    return list(WEEKDAYS)


def group_run_days_by_time(
    run_mode: str,
    custom_days: Any,
    weekday_times: Any,
    default_hour: int,
    default_minute: int,
) -> Dict[Tuple[int, int], List[str]]:
    groups: Dict[Tuple[int, int], List[str]] = {}
    for day in active_run_days(run_mode, custom_days):
        key = effective_weekday_time(weekday_times, day, default_hour, default_minute)
        groups.setdefault(key, []).append(day)
    return groups


def weekday_times_vary(
    run_mode: str,
    custom_days: Any,
    weekday_times: Any,
    default_hour: int,
    default_minute: int,
) -> bool:
    groups = group_run_days_by_time(
        run_mode, custom_days, weekday_times, default_hour, default_minute
    )
    return len(groups) > 1


def normalize_recipient_csv(raw: Any, allowed: Optional[set] = None) -> str:
    if raw is None:
        return ""
    if isinstance(raw, (list, tuple)):
        parts = [str(item) for item in raw]
    else:
        parts = str(raw).split(",")
    seen = set()
    emails: List[str] = []
    for part in parts:
        email = part.strip().lower()
        if not email or not _EMAIL_RE.match(email) or email in seen:
            continue
        if allowed is not None and email not in allowed:
            continue
        seen.add(email)
        emails.append(email)
    return ",".join(emails)


def normalize_recipient_rule(raw: Any, allowed: Optional[set] = None) -> Dict[str, Any]:
    source = raw if isinstance(raw, dict) else {}
    to_emails = normalize_recipient_csv(source.get("email_recipients"), allowed)
    bcc_emails = normalize_recipient_csv(source.get("email_bcc_recipients"), allowed)
    bcc_set = {email for email in bcc_emails.split(",") if email}
    to_emails = ",".join(email for email in to_emails.split(",") if email and email not in bcc_set)
    custom = bool(source.get("custom", source.get("custom_recipients", False)))
    return {
        "custom": custom,
        "email_recipients": to_emails,
        "email_bcc_recipients": bcc_emails,
    }


def normalize_weekday_recipients(raw: Any, allowed: Optional[set] = None) -> Dict[str, Dict[str, Any]]:
    source = raw if isinstance(raw, dict) else {}
    return {day: normalize_recipient_rule(source.get(day), allowed) for day in WEEKDAYS}


def _normalize_mode(value: Any) -> Optional[str]:
    mode = str(value or "").strip().lower()
    return mode if mode in VALID_MODES else None


def normalize_weekday_modes(raw: Any, fallback: str = "api") -> Dict[str, str]:
    source = raw if isinstance(raw, dict) else {}
    fallback_mode = fallback if fallback in VALID_MODES else "api"
    result: Dict[str, str] = {}
    for day in WEEKDAYS:
        result[day] = _normalize_mode(source.get(day)) or fallback_mode
    return result


def normalize_date_overrides(raw: Any, allowed: Optional[set] = None) -> List[Dict[str, Any]]:
    if not isinstance(raw, list):
        return []
    by_date: Dict[str, Dict[str, Any]] = {}
    for item in raw:
        if not isinstance(item, dict):
            continue
        raw_date = str(item.get("date") or "").strip()
        mode = _normalize_mode(item.get("mode"))
        if not mode:
            continue
        try:
            parsed = datetime.strptime(raw_date, "%Y-%m-%d").date()
        except ValueError:
            continue
        recipients = normalize_recipient_rule(
            {
                "custom": item.get("custom_recipients", False),
                "email_recipients": item.get("email_recipients"),
                "email_bcc_recipients": item.get("email_bcc_recipients"),
            },
            allowed,
        )
        by_date[parsed.isoformat()] = {
            "date": parsed.isoformat(),
            "mode": mode,
            "custom_recipients": recipients["custom"],
            "email_recipients": recipients["email_recipients"],
            "email_bcc_recipients": recipients["email_bcc_recipients"],
        }
    return [by_date[key] for key in sorted(by_date)]


def validate_schedule_payload(
    enabled: bool,
    weekday_modes: Any,
    date_overrides: Any,
    weekday_recipients: Any = None,
    allowed_emails: Optional[set] = None,
    weekday_times: Any = None,
) -> Dict[str, Any]:
    if not isinstance(weekday_modes, dict):
        raise ModeScheduleValidationError("weekday_modes must list a mode for each weekday")
    cleaned_days: Dict[str, str] = {}
    for day in WEEKDAYS:
        if day not in weekday_modes:
            raise ModeScheduleValidationError(f"weekday_modes is missing {day}")
        mode = _normalize_mode(weekday_modes.get(day))
        if not mode:
            raise ModeScheduleValidationError(
                f"weekday_modes.{day} must be api or uploaded"
            )
        cleaned_days[day] = mode
    unknown_days = [str(key) for key in weekday_modes if str(key) not in WEEKDAYS]
    if unknown_days:
        raise ModeScheduleValidationError(
            f"Unknown weekday_modes keys: {', '.join(unknown_days)}"
        )

    if date_overrides is None:
        date_overrides = []
    if not isinstance(date_overrides, list):
        raise ModeScheduleValidationError("date_overrides must be a list")
    if len(date_overrides) > MAX_DATE_OVERRIDES:
        raise ModeScheduleValidationError(
            f"date_overrides can contain at most {MAX_DATE_OVERRIDES} dates"
        )

    cleaned_overrides: List[Dict[str, str]] = []
    seen_dates = set()
    for item in date_overrides:
        if not isinstance(item, dict):
            raise ModeScheduleValidationError("Each date override must include date and mode")
        raw_date = str(item.get("date") or "").strip()
        try:
            parsed = datetime.strptime(raw_date, "%Y-%m-%d").date()
        except ValueError as exc:
            raise ModeScheduleValidationError(
                f"Date override must use YYYY-MM-DD: {raw_date or '(blank)'}"
            ) from exc
        mode = _normalize_mode(item.get("mode"))
        if not mode:
            raise ModeScheduleValidationError(
                f"Date override for {parsed.isoformat()} must be api or uploaded"
            )
        iso = parsed.isoformat()
        if iso in seen_dates:
            raise ModeScheduleValidationError(f"Date override {iso} is listed more than once")
        seen_dates.add(iso)
        recipients = normalize_recipient_rule(
            {
                "custom": item.get("custom_recipients", False),
                "email_recipients": item.get("email_recipients"),
                "email_bcc_recipients": item.get("email_bcc_recipients"),
            },
            allowed_emails,
        )
        cleaned_overrides.append({
            "date": iso,
            "mode": mode,
            "custom_recipients": recipients["custom"],
            "email_recipients": recipients["email_recipients"],
            "email_bcc_recipients": recipients["email_bcc_recipients"],
        })

    cleaned_overrides.sort(key=lambda item: item["date"])

    if weekday_recipients is not None and not isinstance(weekday_recipients, dict):
        raise ModeScheduleValidationError("weekday_recipients must list recipient settings by weekday")
    if isinstance(weekday_recipients, dict):
        unknown_recipient_days = [str(key) for key in weekday_recipients if str(key) not in WEEKDAYS]
        if unknown_recipient_days:
            raise ModeScheduleValidationError(
                f"Unknown weekday_recipients keys: {', '.join(unknown_recipient_days)}"
            )

    cleaned_times = None
    if weekday_times is not None:
        if not isinstance(weekday_times, dict):
            raise ModeScheduleValidationError("weekday_times must list a run time for each weekday")
        unknown_time_days = [str(key) for key in weekday_times if str(key) not in WEEKDAYS]
        if unknown_time_days:
            raise ModeScheduleValidationError(
                f"Unknown weekday_times keys: {', '.join(unknown_time_days)}"
            )
        cleaned_times = {}
        for day in WEEKDAYS:
            if day not in weekday_times:
                raise ModeScheduleValidationError(f"weekday_times is missing {day}")
            raw_rule = weekday_times.get(day)
            if not isinstance(raw_rule, dict):
                raise ModeScheduleValidationError(f"weekday_times.{day} must include a run time")
            custom = bool(raw_rule.get("custom", raw_rule.get("custom_time", False)))
            if not custom:
                cleaned_times[day] = default_time_rule()
                continue
            hour = _normalize_clock(raw_rule.get("hour"), 0, 23)
            minute = _normalize_clock(raw_rule.get("minute"), 0, 59)
            if hour is None or minute is None:
                raise ModeScheduleValidationError(
                    f"weekday_times.{day} needs an hour from 0 to 23 and a minute from 0 to 59"
                )
            cleaned_times[day] = {"custom": True, "hour": hour, "minute": minute}

    return {
        "enabled": bool(enabled),
        "weekday_modes": cleaned_days,
        "date_overrides": cleaned_overrides,
        "weekday_recipients": (
            normalize_weekday_recipients(weekday_recipients, allowed_emails)
            if weekday_recipients is not None
            else None
        ),
        "weekday_times": cleaned_times,
    }


def resolve_mode_for_date(
    schedule: Optional[Dict[str, Any]],
    local_date: date,
    manual_mode: str,
) -> str:
    """Return the mode for a local calendar date. Disabled rules keep manual mode."""
    fallback = manual_mode if manual_mode in VALID_MODES else "api"
    if not schedule or not schedule.get("enabled"):
        return fallback

    iso = local_date.isoformat()
    for item in normalize_date_overrides(schedule.get("date_overrides")):
        if item["date"] == iso:
            return item["mode"]

    weekday = WEEKDAYS[local_date.weekday()]
    modes = normalize_weekday_modes(schedule.get("weekday_modes"), fallback)
    return modes.get(weekday) or fallback


def schedule_uses_import_mode(schedule: Optional[Dict[str, Any]]) -> bool:
    if not schedule or not schedule.get("enabled"):
        return False
    modes = normalize_weekday_modes(schedule.get("weekday_modes"))
    if "uploaded" in modes.values():
        return True
    return any(
        item["mode"] == "uploaded"
        for item in normalize_date_overrides(schedule.get("date_overrides"))
    )


def _is_missing_table(exc: Exception) -> bool:
    text = str(exc).lower()
    return (
        "daily_run_mode_schedules" in text
        and (
            "does not exist" in text
            or "could not find" in text
            or "pgrst205" in text
            or "42p01" in text
            or "schema cache" in text
        )
    )


def _schedule_from_record(category: str, row: Dict[str, Any], manual_mode: str) -> Dict[str, Any]:
    return {
        "category": category,
        "enabled": bool(row.get("enabled")),
        "weekday_modes": normalize_weekday_modes(row.get("weekday_modes"), manual_mode),
        "date_overrides": normalize_date_overrides(row.get("date_overrides")),
        "weekday_recipients": normalize_weekday_recipients(row.get("weekday_recipients")),
        "weekday_times": normalize_weekday_times(row.get("weekday_times")),
        "updated_at": row.get("updated_at"),
        "storage_ready": True,
    }


def _storage_path(category: str) -> str:
    return f"{category}.json"


def _ensure_storage_bucket(db) -> None:
    try:
        buckets = db.storage.list_buckets()
        for bucket in buckets:
            name = getattr(bucket, "name", None)
            bucket_id = getattr(bucket, "id", None)
            if isinstance(bucket, dict):
                name = bucket.get("name")
                bucket_id = bucket.get("id")
            if STORAGE_BUCKET in (name, bucket_id):
                return
    except Exception as exc:
        logger.warning("Could not list storage buckets for automatic mode schedule: %s", exc)

    try:
        db.storage.create_bucket(STORAGE_BUCKET, options={"public": False})
    except Exception as exc:
        text = str(exc).lower()
        if "already exists" in text or "duplicate" in text or "bucketalreadyexists" in text:
            return
        raise


def _load_from_storage(db, category: str, manual_mode: str) -> Dict[str, Any]:
    import json

    base = default_schedule(category, manual_mode)
    bucket = db.storage.from_(STORAGE_BUCKET)
    try:
        # Supabase can return a cached copy from download(). Read through a
        # signed URL with a unique query value so a saved change is visible
        # to the next scheduled run.
        import time
        import httpx

        signed = bucket.create_signed_url(_storage_path(category), 60)
        signed_url = signed.get("signedURL") or signed.get("signedUrl")
        if not signed_url:
            raise RuntimeError("Could not create signed URL for automatic mode schedule")
        separator = "&" if "?" in signed_url else "?"
        response = httpx.get(
            f"{signed_url}{separator}cachebust={time.time_ns()}",
            headers={"Cache-Control": "no-cache"},
            timeout=20,
        )
        if response.status_code in (400, 404):
            return base
        response.raise_for_status()
        raw = response.content
    except Exception as exc:
        text = str(exc).lower()
        if "not found" in text or "404" in text or "bucket" in text:
            return base
        raise
    if not raw:
        return base
    row = json.loads(raw.decode("utf-8") if isinstance(raw, (bytes, bytearray)) else raw)
    if not isinstance(row, dict):
        return base
    return _schedule_from_record(category, row, manual_mode)


def _save_to_storage(db, category: str, record: Dict[str, Any]) -> None:
    import json

    _ensure_storage_bucket(db)
    content = json.dumps(record).encode("utf-8")
    db.storage.from_(STORAGE_BUCKET).upload(
        _storage_path(category),
        content,
        file_options={
            "content-type": "application/json",
            "x-upsert": "true",
        },
    )


def load_mode_schedule(db, category: str, manual_mode: str = "api") -> Dict[str, Any]:
    category = str(category or "").strip().lower()
    base = default_schedule(category, manual_mode)
    try:
        response = (
            db.table(TABLE)
            .select(
                "category, enabled, weekday_modes, date_overrides, weekday_recipients, weekday_times, updated_at"
            )
            .eq("category", category)
            .limit(1)
            .execute()
        )
    except Exception as exc:
        if _is_missing_table(exc):
            # The table migration is optional. Until it is applied, keep the
            # schedule in a private storage bucket so saving still works.
            return _load_from_storage(db, category, manual_mode)
        if "weekday_times" in str(exc).lower():
            response = (
                db.table(TABLE)
                .select("category, enabled, weekday_modes, date_overrides, weekday_recipients, updated_at")
                .eq("category", category)
                .limit(1)
                .execute()
            )
        else:
            raise

    rows = response.data or []
    if not rows:
        # A schedule saved before the table existed remains available.
        try:
            return _load_from_storage(db, category, manual_mode)
        except Exception:
            return base
    return _schedule_from_record(category, rows[0], manual_mode)


def save_mode_schedule(
    db,
    category: str,
    payload: Dict[str, Any],
    updated_by: Optional[str],
) -> Dict[str, Any]:
    category = str(category or "").strip().lower()
    existing = load_mode_schedule(db, category)
    weekday_recipients = payload.get("weekday_recipients")
    if weekday_recipients is None:
        weekday_recipients = existing.get("weekday_recipients") or default_weekday_recipients()
    weekday_times = payload.get("weekday_times")
    if weekday_times is None:
        weekday_times = existing.get("weekday_times") or default_weekday_times()

    record = {
        "category": category,
        "enabled": payload["enabled"],
        "weekday_modes": payload["weekday_modes"],
        "date_overrides": payload["date_overrides"],
        "weekday_recipients": weekday_recipients,
        "weekday_times": weekday_times,
        "updated_by": updated_by,
        "updated_at": datetime.utcnow().isoformat(),
    }
    try:
        db.table(TABLE).upsert(record, on_conflict="category").execute()
    except Exception as exc:
        if _is_missing_table(exc) or "weekday_times" in str(exc).lower():
            _save_to_storage(db, category, record)
        else:
            raise
    return load_mode_schedule(db, category)


def resolve_recurring_run_mode(
    db,
    category: str,
    manual_mode: str,
    local_now: datetime,
) -> str:
    """Mode for the recurring scheduled run. Read failures keep the manual mode."""
    fallback = manual_mode if manual_mode in VALID_MODES else "api"
    try:
        schedule = load_mode_schedule(db, category, fallback)
    except Exception as exc:
        logger.warning(
            "Could not load automatic mode schedule for %s; using manual mode=%s: %s",
            str(category).upper(),
            fallback,
            exc,
        )
        return fallback
    if not schedule.get("storage_ready", True):
        return fallback
    chosen = resolve_mode_for_date(schedule, local_now.date(), fallback)
    if schedule.get("enabled") and chosen != fallback:
        logger.info(
            "%s recurring Daily Run uses automatic mode %s for %s (manual mode %s unchanged)",
            str(category).upper(),
            chosen,
            local_now.date().isoformat(),
            fallback,
        )
    elif schedule.get("enabled"):
        logger.info(
            "%s recurring Daily Run automatic mode schedule selected %s for %s",
            str(category).upper(),
            chosen,
            local_now.date().isoformat(),
        )
    return chosen


def resolve_recipients_for_date(
    schedule: Optional[Dict[str, Any]],
    local_date: date,
    default_to: Optional[str],
    default_bcc: Optional[str],
) -> Tuple[Optional[str], Optional[str], str]:
    """Recipients for a recurring scheduled run on a local calendar date.

    A custom recipient list on a specific date wins over a custom list for that
    weekday. Days without a custom list keep the vendor's saved recipients.
    Returns (to, bcc, source).
    """
    if not schedule:
        return default_to, default_bcc, "vendor"

    iso = local_date.isoformat()
    for item in normalize_date_overrides(schedule.get("date_overrides")):
        if item["date"] == iso and item.get("custom_recipients"):
            return (
                item.get("email_recipients") or None,
                item.get("email_bcc_recipients") or None,
                "date",
            )

    weekday = WEEKDAYS[local_date.weekday()]
    rule = normalize_weekday_recipients(schedule.get("weekday_recipients")).get(weekday)
    if rule and rule.get("custom"):
        return (
            rule.get("email_recipients") or None,
            rule.get("email_bcc_recipients") or None,
            "weekday",
        )
    return default_to, default_bcc, "vendor"


def resolve_recurring_run_recipients(
    db,
    category: str,
    default_to: Optional[str],
    default_bcc: Optional[str],
    local_now: datetime,
) -> Tuple[Optional[str], Optional[str]]:
    """Recipients for the recurring scheduled run. Read failures keep vendor recipients."""
    try:
        schedule = load_mode_schedule(db, category)
    except Exception as exc:
        logger.warning(
            "Could not load scheduled recipients for %s; using vendor recipients: %s",
            str(category).upper(),
            exc,
        )
        return default_to, default_bcc
    to_recipients, bcc_recipients, source = resolve_recipients_for_date(
        schedule,
        local_now.date(),
        default_to,
        default_bcc,
    )
    if source != "vendor":
        logger.info(
            "%s recurring Daily Run uses custom %s recipients for %s",
            str(category).upper(),
            source,
            local_now.date().isoformat(),
        )
    return to_recipients, bcc_recipients
