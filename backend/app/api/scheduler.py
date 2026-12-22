"""Scheduler API endpoints."""
from fastapi import APIRouter, Depends, HTTPException, Query, Request, UploadFile, File, BackgroundTasks
from app.dependencies import get_current_user
from app.middleware.rate_limiter import limiter, RateLimits
from app.scheduler import (
    scheduler,
    update_scheduler_settings,
    pause_scheduler,
    run_daily_job_for_category,
    remember_input_mode,
    next_daily_job,
)
from app.database import get_supabase
from app.services.audit_log_service import record_audit_event
from app.services.daily_run_completion import (
    fail_abandoned_uploaded_daily_jobs,
    uploaded_daily_run_in_progress,
)
from app.utils.error_handler import handle_api_errors
from app.services.uploaded_report_price_validation import validate_uploaded_price_coverage
from app.services.keepa_report_columns import (
    HEADER_SCAN_ROWS,
    KeepaHeaderLayout,
    column_letter,
    detect_keepa_header_layout,
)
from datetime import datetime, timedelta, timezone as dt_timezone
from decimal import Decimal, InvalidOperation
from io import BytesIO, StringIO
from itertools import islice
from pydantic import BaseModel
from typing import Optional, List
from supabase import Client
import asyncio
import csv
import logging
import re
import pandas as pd

logger = logging.getLogger(__name__)

router = APIRouter()

# Hard cap on uploaded scheduler reports. Keepa exports for any single category
# fit comfortably under this; larger payloads risk OOM during background parsing.
_MAX_SCHEDULER_UPLOAD_BYTES = 25 * 1024 * 1024

# Allowed file extensions and content types for scheduler report uploads.
# Content-type is validated permissively because browsers/clients vary; the
# extension check is the primary filter and the parser is the final guard.
_ALLOWED_SCHEDULER_UPLOAD_EXTS = (".csv", ".tsv", ".txt", ".xlsx", ".xls", ".xlsm", ".xlsb")
_ALLOWED_SCHEDULER_UPLOAD_CONTENT_TYPES = frozenset({
    "text/csv",
    "text/tab-separated-values",
    "text/plain",
    "application/vnd.ms-excel",  # some clients label .csv this way
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.ms-excel.sheet.macroenabled.12",
    "application/vnd.ms-excel.sheet.binary.macroenabled.12",
    "application/octet-stream",  # generic fallback some clients send
    "",  # missing header — we still rely on the extension check
})


class SchedulerSettingsUpdate(BaseModel):
    """Model for updating scheduler settings."""
    timezone: Optional[str] = None
    hour: Optional[int] = None
    minute: Optional[int] = None
    enabled: Optional[bool] = None
    run_mode: Optional[str] = None
    custom_days: Optional[List[str]] = None
    anchor_date: Optional[str] = None
    email_recipients: Optional[str] = None
    email_bcc_recipients: Optional[str] = None
    input_mode: Optional[str] = None
    uploaded_wait_timeout_seconds: Optional[int] = None
    # Optional per-vendor custom email wording. Blank string clears the
    # override and reverts that field to the built-in default at send time.
    email_subject_template: Optional[str] = None
    email_body_template: Optional[str] = None


class ModeScheduleDateOverride(BaseModel):
    date: str
    mode: str
    custom_recipients: bool = False
    email_recipients: Optional[str] = None
    email_bcc_recipients: Optional[str] = None


class ModeScheduleRecipientRule(BaseModel):
    custom: bool = False
    email_recipients: Optional[str] = None
    email_bcc_recipients: Optional[str] = None


class ModeScheduleUpdate(BaseModel):
    """Automatic mode rules for one vendor's recurring scheduled Daily Run."""
    enabled: bool = False
    weekday_modes: dict
    date_overrides: List[ModeScheduleDateOverride] = []
    weekday_recipients: Optional[dict[str, ModeScheduleRecipientRule]] = None
    weekday_times: Optional[dict] = None
    weekday_extra_runs: Optional[dict] = None


VALID_RUN_MODES = {"daily", "every_other_day", "custom_days"}
VALID_WEEKDAYS = {"mon", "tue", "wed", "thu", "fri", "sat", "sun"}
VALID_INPUT_MODES = {"api", "uploaded"}
MAX_EMAIL_SUBJECT_TEMPLATE_LENGTH = 300
MAX_EMAIL_BODY_TEMPLATE_LENGTH = 10000
DAILY_JOB_NAME_RE = re.compile(r"^Daily\s+([A-Za-z0-9_-]+)\s+", re.IGNORECASE)
UPC_RE = re.compile(r"\b\d{8,14}\b")
_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def _normalize_email(raw: str) -> str:
    return str(raw or "").strip().lower()


def _parse_recipients_csv(raw: Optional[str]) -> List[str]:
    if not raw:
        return []
    seen = set()
    out: List[str] = []
    for part in str(raw).split(","):
        email = _normalize_email(part)
        if not email or not _EMAIL_RE.match(email) or email in seen:
            continue
        seen.add(email)
        out.append(email)
    return out


def _load_allowed_pool_emails(db: Client, user_id: Optional[str] = None) -> set[str]:
    """Emails from the shared recipient pool (user_id kept for call-site compat; unused)."""
    del user_id  # shared directory — not scoped per user
    try:
        response = db.table("email_recipient_pool").select("email").execute()
    except Exception:
        return set()
    allowed = set()
    for row in response.data or []:
        email = _normalize_email(row.get("email"))
        if email and _EMAIL_RE.match(email):
            allowed.add(email)
    return allowed


def _parse_utc_naive_timestamp(value: Optional[str]) -> Optional[datetime]:
    """Parse ISO timestamp and normalize to UTC-naive datetime."""
    if not value:
        return None
    raw = str(value).strip()
    if raw.endswith("Z"):
        raw = f"{raw[:-1]}+00:00"
    try:
        parsed = datetime.fromisoformat(raw)
    except Exception:
        return None
    if parsed.tzinfo is not None:
        return parsed.astimezone(dt_timezone.utc).replace(tzinfo=None)
    return parsed




def _extract_category_from_daily_job_name(job_name: str) -> Optional[str]:
    """Extract vendor/category token from a daily job name."""
    if not job_name:
        return None
    match = DAILY_JOB_NAME_RE.match(job_name.strip())
    if not match:
        return None
    return match.group(1).lower()


def _normalize_upc_token(raw: str) -> Optional[str]:
    """Normalize one CSV/TXT token into a UPC string."""
    if raw is None:
        return None
    cleaned = str(raw).strip().strip('"').strip("'")
    if not cleaned:
        return None
    # Common spreadsheet export form, e.g. 012345678905.0
    if re.fullmatch(r"\d{8,14}\.0+", cleaned):
        cleaned = cleaned.split(".", 1)[0]
    # Scientific notation from spreadsheets, e.g. 1.23456789012E+11
    sci_match = re.fullmatch(r"[+-]?\d+(?:\.\d+)?[eE][+-]?\d+", cleaned)
    if sci_match:
        try:
            sci_decimal = Decimal(cleaned)
            if sci_decimal == sci_decimal.to_integral_value():
                cleaned = format(sci_decimal.quantize(Decimal("1")), "f")
        except (InvalidOperation, ValueError):
            pass
    digits = re.sub(r"\D", "", cleaned)
    if 8 <= len(digits) <= 14:
        return digits
    return None


def _extract_upcs_from_text(text: str) -> List[str]:
    """Extract unique UPCs from delimited/plain text content."""
    found: List[str] = []
    seen = set()
    for line in text.splitlines():
        for token in re.split(r"[,;\t|]", line):
            normalized = _normalize_upc_token(token)
            if normalized and normalized not in seen:
                seen.add(normalized)
                found.append(normalized)
        for match in UPC_RE.findall(line):
            if match not in seen:
                seen.add(match)
                found.append(match)
    return found


def _parse_price_token(raw: str) -> Optional[float]:
    cleaned = (raw or "").strip().replace("$", "").replace(",", "")
    if not cleaned:
        return None
    try:
        value = float(cleaned)
        return value if value > 0 else None
    except Exception:
        return None


# Original Excel column positions for the uploaded Keepa schema:
#   A=UPC, C=Product Title, L=ASIN, F=Seller, H=Price, U=Amazon Link
_FULL_COLUMN_INDICES = (0, 2, 11, 5, 7, 20)
# When a reader is given an explicit usecols subset (Excel/CSV fast paths) the
# resulting DataFrame is compacted to one column per requested field. Pandas
# always returns those compact columns in ascending source order regardless of
# the order specified, so the mapping must reflect the sorted order:
#   sorted source columns: A(0)=UPC, C(2)=Title, F(5)=Seller, H(7)=Price,
#                          L(11)=ASIN, U(20)=Link
# Compact tuple order is (idx_upc, idx_title, idx_asin, idx_seller, idx_price, idx_link).
_COMPACT_COLUMN_INDICES = (0, 1, 4, 2, 3, 5)


def _extract_rows_from_dataframe(
    df: pd.DataFrame,
    indices: tuple = _FULL_COLUMN_INDICES,
) -> List[dict]:
    """
    Fixed uploaded schema (1-based columns):
      A=UPC, C=Product Title, L=ASIN, F=Seller, H=Price, U=Amazon Link

    Uploaded daily runs ignore buy-box semantics. The price in column H is used
    as the uploaded comparison price vs system MAP per UPC.
    """
    rows: List[dict] = []
    idx_upc, idx_title, idx_asin, idx_seller, idx_price, idx_link = indices

    for raw_row in df.itertuples(index=False):
        cells = list(raw_row)
        if len(cells) <= idx_upc:
            continue
        upc = _normalize_upc_token("" if cells[idx_upc] is None else str(cells[idx_upc]))
        if not upc:
            continue
        title = str(cells[idx_title]).strip() if len(cells) > idx_title and cells[idx_title] is not None else ""
        asin = str(cells[idx_asin]).strip() if len(cells) > idx_asin and cells[idx_asin] is not None else ""
        seller = str(cells[idx_seller]).strip() if len(cells) > idx_seller and cells[idx_seller] is not None else ""
        price_raw = str(cells[idx_price]).strip() if len(cells) > idx_price and cells[idx_price] is not None else ""
        uploaded_price = _parse_price_token(price_raw)
        amazon_link = str(cells[idx_link]).strip() if len(cells) > idx_link and cells[idx_link] is not None else ""
        rows.append({
            "upc": upc,
            "product_title": title,
            "asin": asin,
            "uploaded_seller": seller,
            "uploaded_price": uploaded_price,
            "amazon_link": amazon_link,
        })
    return rows


def _compress_rows_by_upc(rows: List[dict]) -> List[dict]:
    """
    Collapse parsed rows to one entry per UPC for uploaded-mode comparison.

    Output shape per UPC:
      {
        "upc": "...",
        "product_title": "...",
        "asin": "...",
        "amazon_link": "...",
        "uploaded_price": 12.34 | None,
        "uploaded_seller": "..."
      }

    Duplicate-UPC policy: retain all duplicate rows as ordered candidates so
    runtime comparison can fall back to later rows when the first candidate
    cannot be used for off-price detection.
    """
    compact_by_upc: dict = {}

    for row in rows:
        upc = str(row.get("upc") or "").strip()
        if not upc:
            continue

        price_value = row.get("uploaded_price")
        try:
            price_num = float(price_value) if price_value is not None else None
            if price_num is not None and price_num <= 0:
                price_num = None
        except (TypeError, ValueError):
            price_num = None

        title = str(row.get("product_title") or "").strip()
        asin = str(row.get("asin") or "").strip()
        amazon_link = str(row.get("amazon_link") or "").strip()
        seller = str(row.get("uploaded_seller") or "").strip()
        candidate = {
            "uploaded_price": price_num,
            "uploaded_seller": seller,
            "product_title": title,
            "asin": asin,
            "amazon_link": amazon_link,
        }

        if upc not in compact_by_upc:
            compact_by_upc[upc] = {
                "upc": upc,
                "product_title": title,
                "asin": asin,
                "amazon_link": amazon_link,
                "uploaded_price": price_num,
                "uploaded_seller": seller if price_num is not None else "",
                "uploaded_candidates": [candidate],
            }
            continue

        existing = compact_by_upc[upc]
        existing.setdefault("uploaded_candidates", []).append(candidate)
        if existing.get("uploaded_price") is None and price_num is not None:
            existing["uploaded_price"] = price_num
            existing["uploaded_seller"] = seller
        if not existing.get("product_title") and title:
            existing["product_title"] = title
        if not existing.get("asin") and asin:
            existing["asin"] = asin
        if not existing.get("amazon_link") and amazon_link:
            existing["amazon_link"] = amazon_link

    return list(compact_by_upc.values())


# Field order expected by ``_extract_rows_from_dataframe`` for a remapped frame.
_LAYOUT_FIELD_ORDER = ("upc", "product_title", "asin", "uploaded_seller", "uploaded_price", "amazon_link")
_LAYOUT_COLUMN_INDICES = (0, 1, 2, 3, 4, 5)
_TEXT_UPLOAD_EXTS = (".csv", ".txt", ".tsv")
_EXCEL_UPLOAD_EXTS = (".xlsx", ".xls", ".xlsm", ".xlsb")
_TEXT_UPLOAD_ENCODINGS = ("utf-8-sig", "utf-16", "latin-1", "cp1252")


def _dataframe_for_layout(df: pd.DataFrame, layout: KeepaHeaderLayout) -> pd.DataFrame:
    """Rows below the header, reordered to ``_LAYOUT_FIELD_ORDER``; unmapped fields are blank."""
    body = df.iloc[layout.header_row_index + 1:]
    width = body.shape[1]
    data = {}
    for out_idx, name in enumerate(_LAYOUT_FIELD_ORDER):
        src = layout.columns.get(name)
        if src is not None and src < width:
            data[out_idx] = body.iloc[:, src].tolist()
        else:
            data[out_idx] = [""] * len(body)
    return pd.DataFrame(data, columns=list(_LAYOUT_COLUMN_INDICES))


def _remap_summary(layout: KeepaHeaderLayout, sheet: Optional[str] = None) -> dict:
    summary = {
        "header_row": layout.header_row_index + 1,
        "columns": {
            name: (column_letter(pos) if pos is not None else None)
            for name, pos in layout.columns.items()
        },
    }
    if sheet is not None:
        summary["sheet"] = sheet
    return summary


def _extract_text_rows_by_headers(raw: bytes, lower_name: str) -> Optional[tuple[List[dict], dict]]:
    sep_candidates = ["\t"] if lower_name.endswith(".tsv") else [",", "\t", ";", "|"]
    for enc in _TEXT_UPLOAD_ENCODINGS:
        try:
            text = raw.decode(enc)
        except (UnicodeDecodeError, LookupError):
            continue
        for sep in sep_candidates:
            try:
                head = list(islice(csv.reader(StringIO(text), delimiter=sep), HEADER_SCAN_ROWS))
            except csv.Error:
                continue
            layout = detect_keepa_header_layout(head)
            if layout is None:
                continue
            if not layout.needs_remap:
                return None
            all_rows = list(csv.reader(StringIO(text), delimiter=sep))
            width = max((len(r) for r in all_rows), default=0)
            df = pd.DataFrame([r + [""] * (width - len(r)) for r in all_rows])
            rows = _extract_rows_from_dataframe(_dataframe_for_layout(df, layout), _LAYOUT_COLUMN_INDICES)
            return rows, {
                "file_kind": "text",
                "sheet_count": 1,
                "column_remap": [_remap_summary(layout)],
            }
    return None


def _extract_excel_rows_by_headers(raw: bytes) -> Optional[tuple[List[dict], dict]]:
    head_sheets = pd.read_excel(
        BytesIO(raw),
        sheet_name=None,
        header=None,
        dtype=str,
        nrows=HEADER_SCAN_ROWS,
    )
    head_layouts = [detect_keepa_header_layout(df.itertuples(index=False)) for df in head_sheets.values()]
    if not any(layout is not None and layout.needs_remap for layout in head_layouts):
        return None

    sheets = pd.read_excel(BytesIO(raw), sheet_name=None, header=None, dtype=str)
    found_rows: List[dict] = []
    remaps: List[dict] = []
    for sheet_name, df in sheets.items():
        layout = detect_keepa_header_layout(df.head(HEADER_SCAN_ROWS).itertuples(index=False))
        if layout is not None and layout.needs_remap:
            found_rows.extend(
                _extract_rows_from_dataframe(_dataframe_for_layout(df, layout), _LAYOUT_COLUMN_INDICES)
            )
            remaps.append(_remap_summary(layout, sheet=str(sheet_name)))
        else:
            found_rows.extend(_extract_rows_from_dataframe(df, _FULL_COLUMN_INDICES))
    if not remaps:
        return None
    return found_rows, {"file_kind": "excel", "sheet_count": len(sheets), "column_remap": remaps}


def _extract_uploaded_rows_by_headers(filename: str, raw: bytes) -> Optional[tuple[List[dict], dict]]:
    """Parse by Keepa header positions; None when the fixed layout should be used."""
    lower_name = (filename or "").lower()
    if lower_name.endswith(_TEXT_UPLOAD_EXTS):
        return _extract_text_rows_by_headers(raw, lower_name)
    if lower_name.endswith(_EXCEL_UPLOAD_EXTS):
        return _extract_excel_rows_by_headers(raw)
    return None


def _extract_uploaded_rows(filename: str, raw: bytes) -> tuple[List[dict], dict]:
    """Parse uploads, reading columns by Keepa header name when they are out of place."""
    try:
        remapped = _extract_uploaded_rows_by_headers(filename, raw)
    except Exception:
        logger.warning(
            "Keepa header detection failed for %s; using fixed columns",
            filename,
            exc_info=True,
        )
        remapped = None
    if remapped is not None and remapped[0]:
        logger.info(
            "Uploaded report %s: columns matched by Keepa header: %s",
            filename,
            remapped[1].get("column_remap"),
        )
        return remapped
    return _extract_uploaded_rows_fixed(filename, raw)


def _extract_uploaded_rows_fixed(filename: str, raw: bytes) -> tuple[List[dict], dict]:
    """Parse fixed-schema rows from CSV/TXT/Excel-like uploads."""
    lower_name = (filename or "").lower()

    if lower_name.endswith((".csv", ".txt", ".tsv")):
        # Fast path: parse bytes directly with pandas C engine + known delimiters.
        csv_usecols = [0, 2, 11, 5, 7, 20]
        sep_candidates = ["\t"] if lower_name.endswith(".tsv") else [",", "\t", ";", "|"]
        for enc in ("utf-8-sig", "utf-16", "latin-1", "cp1252"):
            for sep in sep_candidates:
                try:
                    df = pd.read_csv(
                        BytesIO(raw),
                        header=None,
                        dtype=str,
                        sep=sep,
                        engine="c",
                        encoding=enc,
                        usecols=csv_usecols,
                        na_filter=False,
                    )
                    rows = _extract_rows_from_dataframe(df, _COMPACT_COLUMN_INDICES)
                    if rows:
                        return rows, {"file_kind": "text", "sheet_count": 1}
                except Exception:
                    continue

        # Fallback: decode text and use python parser only if fast path failed.
        text = None
        for enc in ("utf-8-sig", "utf-16", "latin-1", "cp1252"):
            try:
                text = raw.decode(enc)
                break
            except Exception:
                continue
        if text is None:
            text = raw.decode("utf-8", errors="ignore")
        # Parse as delimited table (header unknown/ignored) and map by column index.
        try:
            df = pd.read_csv(BytesIO(text.encode("utf-8")), header=None, dtype=str, sep=None, engine="python")
        except Exception:
            # Fallback: one-column text, still interpreted as col A UPCs.
            df = pd.DataFrame(text.splitlines(), columns=[0], dtype=str)
        rows = _extract_rows_from_dataframe(df, _FULL_COLUMN_INDICES)
        return rows, {"file_kind": "text", "sheet_count": 1}

    # Excel-like files: read all sheets without assuming headers.
    excel_exts = (".xlsx", ".xls", ".xlsm", ".xlsb")
    if lower_name.endswith(excel_exts):
        buffer = BytesIO(raw)
        try:
            # Read only needed columns to reduce parse time/memory.
            sheets = pd.read_excel(
                buffer,
                sheet_name=None,
                header=None,
                dtype=str,
                usecols="A,C,L,F,H,U",
            )
        except Exception as first_err:
            # Some files masquerade as Excel but are csv-ish; fallback to text parse.
            try:
                text_fallback = raw.decode("utf-8", errors="ignore")
                df_fallback = pd.DataFrame(text_fallback.splitlines(), columns=[0], dtype=str)
                rows_fallback = _extract_rows_from_dataframe(df_fallback)
                return rows_fallback, {"file_kind": "text_fallback", "sheet_count": 1}
            except Exception:
                raise HTTPException(
                    status_code=400,
                    detail=f"Could not read Excel file: {first_err}",
                ) from first_err

        found_rows: List[dict] = []
        for _, df in sheets.items():
            found_rows.extend(_extract_rows_from_dataframe(df, _COMPACT_COLUMN_INDICES))
        return found_rows, {"file_kind": "excel", "sheet_count": len(sheets)}

    # Unknown extension: best effort text decode.
    fallback_text = raw.decode("utf-8", errors="ignore")
    df_fallback = pd.DataFrame(fallback_text.splitlines(), columns=[0], dtype=str)
    rows_fallback = _extract_rows_from_dataframe(df_fallback)
    return rows_fallback, {"file_kind": "text_fallback", "sheet_count": 1}


def _process_uploaded_report_in_background(report_id: str, filename: str, raw: bytes) -> None:
    """Parse uploaded file after request returns, then update stored report row."""
    db = get_supabase()
    try:
        db.table("scheduler_uploaded_reports").update({
            "parse_status": "processing",
            "parse_error": None,
        }).eq("id", report_id).execute()

        parsed_rows, _ = _extract_uploaded_rows(filename, raw)
        if not parsed_rows:
            raise ValueError("No valid UPC values found in uploaded file")

        compact_rows = _compress_rows_by_upc(parsed_rows)
        seen_upcs = set()
        upcs: List[str] = []
        for row in compact_rows:
            u = str(row.get("upc") or "").strip()
            if not u or u in seen_upcs:
                continue
            seen_upcs.add(u)
            upcs.append(u)

        try:
            validate_uploaded_price_coverage(compact_rows)
        except ValueError as price_err:
            # Keep counts so the Daily Run UI can show what was found, but do not
            # store unusable parsed_rows (scheduler only runs completed parses).
            logger.warning(
                "Uploaded report %s failed price-coverage validation: %s",
                report_id,
                price_err,
            )
            db.table("scheduler_uploaded_reports").update({
                "upcs": upcs,
                "parsed_rows": [],
                "upc_count": len(upcs),
                "row_count": len(parsed_rows),
                "parse_status": "failed",
                "parse_error": str(price_err),
                "parsed_at": datetime.utcnow().isoformat(),
            }).eq("id", report_id).execute()
            return

        db.table("scheduler_uploaded_reports").update({
            "upcs": upcs,
            "parsed_rows": compact_rows,
            "upc_count": len(upcs),
            "row_count": len(parsed_rows),
            "parse_status": "completed",
            "parse_error": None,
            "parsed_at": datetime.utcnow().isoformat(),
        }).eq("id", report_id).execute()
    except Exception as e:
        logger.exception("Failed to parse uploaded report %s", report_id)
        db.table("scheduler_uploaded_reports").update({
            "parse_status": "failed",
            "parse_error": str(e),
            "parsed_at": datetime.utcnow().isoformat(),
        }).eq("id", report_id).execute()


@router.get("/scheduler/next-run")
def get_next_scheduled_run(
    category: str = Query(default='dnk', regex='^(dnk|clk|obz|ref|bor|sff|tev|cha|jfs)$'),
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase)
):
    """Get the next scheduled run time for the daily job for a specific category."""
    try:
        # Get scheduler settings for the specified category
        try:
            settings_response = db.table("scheduler_settings").select("*").eq("category", category).execute()
            if settings_response.data:
                settings = settings_response.data[0]
                tz_str = settings.get("timezone", "America/Chicago")
                hour = settings.get("hour", 6)
                minute = settings.get("minute", 0)
                run_mode = settings.get("run_mode", "daily")
                custom_days = settings.get("custom_days", [])
            else:
                tz_str = "America/Chicago"
                hour = 6
                minute = 0
                run_mode = "daily"
                custom_days = []
        except Exception:
            tz_str = "America/Chicago"
            hour = 6
            minute = 0
            run_mode = "daily"
            custom_days = []

        from pytz import timezone as pytz_timezone
        current_tz = pytz_timezone(tz_str)

        # Get scheduler running status safely
        try:
            is_running = scheduler.running
        except (AttributeError, RuntimeError):
            is_running = False

        # Get the scheduled job for this category
        try:
            job = next_daily_job(category)
        except Exception:
            job = None
        
        schedule_label = {
            "daily": "Daily",
            "every_other_day": "Every other day",
            "custom_days": f"Custom days ({', '.join(custom_days)})" if custom_days else "Custom days",
        }.get(run_mode, "Daily")
        scheduled_time_str = _scheduled_time_label(db, category, hour, minute, tz_str, run_mode, custom_days, schedule_label)
        
        if not job or not job.next_run_time:
            return {
                "next_run_time": None,
                "next_run_time_taipei": None,
                "scheduled_time": scheduled_time_str,
                "timezone": tz_str,
                "run_mode": run_mode,
                "custom_days": custom_days,
                "message": "Scheduler not configured",
                "seconds_until": None,
                "is_running": is_running
            }
        
        # Convert to current timezone
        next_run = job.next_run_time.astimezone(current_tz)
        now = datetime.now(current_tz)
        
        # Calculate time difference
        time_diff = next_run - now
        
        # If next run is in the past, calculate next day
        if time_diff.total_seconds() < 0:
            # Add 24 hours for next day
            next_run = next_run + timedelta(days=1)
            time_diff = next_run - now
        
        return {
            "next_run_time": next_run.isoformat(),
            "next_run_time_taipei": next_run.strftime("%Y-%m-%d %H:%M:%S %Z"),
            "scheduled_time": scheduled_time_str,
            "timezone": tz_str,
            "run_mode": run_mode,
            "custom_days": custom_days,
            "seconds_until": int(time_diff.total_seconds()),
            "is_running": is_running
        }
    except Exception as e:
        # Return a safe response even if there's an error
        return {
            "next_run_time": None,
            "next_run_time_taipei": None,
            "scheduled_time": "20:00 Asia/Taipei",
            "timezone": "Asia/Taipei",
            "run_mode": "daily",
            "custom_days": [],
            "message": f"Scheduler error: {str(e)}",
            "seconds_until": None,
            "is_running": False
        }


@router.get("/scheduler/settings")
@handle_api_errors("get scheduler settings")
def get_scheduler_settings(
    category: str = Query(default='dnk', regex='^(dnk|clk|obz|ref|bor|sff|tev|cha|jfs)$'),
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase)
):
    """Get current scheduler settings for a specific category."""
    try:
        response = db.table("scheduler_settings").select("*").eq("category", category).execute()
        if not response.data:
            # Return default settings if not found
            return {
                "timezone": "America/Chicago",
                "hour": 6,
                "minute": 0,
                "enabled": True,
                "run_mode": "daily",
                "custom_days": [],
                "anchor_date": None,
                "email_recipients": None,
                "email_bcc_recipients": None,
                "input_mode": "api",
                "uploaded_wait_timeout_seconds": 90,
                "email_subject_template": None,
                "email_body_template": None,
                "category": category
            }
        settings = response.data[0]
        return {
            "timezone": settings.get("timezone", "America/Chicago"),
            "hour": settings.get("hour", 6),
            "minute": settings.get("minute", 0),
            "enabled": settings.get("enabled", True),
            "run_mode": settings.get("run_mode", "daily"),
            "custom_days": settings.get("custom_days", []),
            "anchor_date": settings.get("anchor_date"),
            "email_recipients": settings.get("email_recipients"),
            "email_bcc_recipients": settings.get("email_bcc_recipients"),
            "input_mode": settings.get("input_mode", "api"),
            "uploaded_wait_timeout_seconds": settings.get("uploaded_wait_timeout_seconds", 90),
            "email_subject_template": settings.get("email_subject_template"),
            "email_body_template": settings.get("email_body_template"),
            "category": settings.get("category", category)
        }
    except Exception as e:
        # Return default settings on error
        return {
            "timezone": "America/Chicago",
            "hour": 6,
            "minute": 0,
            "enabled": True,
            "run_mode": "daily",
            "custom_days": [],
            "anchor_date": None,
            "email_recipients": None,
            "email_bcc_recipients": None,
            "input_mode": "api",
            "uploaded_wait_timeout_seconds": 90,
            "email_subject_template": None,
            "email_body_template": None,
            "category": category
        }


@router.get("/scheduler/calendar")
@handle_api_errors("get scheduler calendar")
def get_scheduler_calendar(
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase)
):
    """Return an overview of scheduled/ongoing daily runs across vendors."""
    default_categories = ["dnk", "clk", "obz", "ref", "bor", "sff", "tev", "cha", "jfs"]
    categories = set(default_categories)
    settings_by_category = {}

    try:
        settings_response = db.table("scheduler_settings").select("*").execute()
        for row in settings_response.data or []:
            category = str(row.get("category", "")).strip().lower()
            if not category:
                continue
            categories.add(category)
            settings_by_category[category] = row
    except Exception:
        # Keep defaults if table lookup fails.
        pass

    latest_by_category = {}
    ongoing_runs = []
    try:
        jobs_response = (
            db.table("batch_jobs")
            .select("id, job_name, status, created_at, completed_at")
            .ilike("job_name", "Daily %")
            .order("created_at", desc=True)
            .limit(500)
            .execute()
        )
        for job in jobs_response.data or []:
            category = _extract_category_from_daily_job_name(job.get("job_name", ""))
            if not category:
                continue
            categories.add(category)
            if category not in latest_by_category:
                latest_by_category[category] = job
            if job.get("status") in {"pending", "processing"}:
                ongoing_runs.append({
                    "id": job.get("id"),
                    "job_name": job.get("job_name"),
                    "category": category,
                    "status": job.get("status"),
                    "created_at": job.get("created_at"),
                    "completed_at": job.get("completed_at"),
                })
    except Exception:
        pass

    vendors = []
    for category in sorted(categories):
        settings = settings_by_category.get(category, {})
        timezone_str = settings.get("timezone", "America/Chicago")
        hour = settings.get("hour", 6)
        minute = settings.get("minute", 0)
        enabled = settings.get("enabled", True)
        run_mode = settings.get("run_mode", "daily")
        custom_days = settings.get("custom_days", []) or []
        anchor_date = settings.get("anchor_date")
        input_mode = settings.get("input_mode", "api")

        schedule_label = {
            "daily": "Daily",
            "every_other_day": "Every other day",
            "custom_days": f"Custom days ({', '.join(custom_days)})" if custom_days else "Custom days",
        }.get(run_mode, "Daily")
        scheduled_time = _scheduled_time_label(
            db, category, hour, minute, timezone_str, run_mode, custom_days, schedule_label
        )

        scheduler_job_present = False
        next_run_time = None
        if enabled:
            try:
                job = next_daily_job(category)
                if job:
                    scheduler_job_present = True
                    if job.next_run_time:
                        next_run_time = job.next_run_time.isoformat()
            except Exception:
                pass

        latest_job = latest_by_category.get(category)

        vendors.append({
            "category": category,
            "enabled": enabled,
            "timezone": timezone_str,
            "hour": hour,
            "minute": minute,
            "run_mode": run_mode,
            "custom_days": custom_days,
            "anchor_date": anchor_date,
            "input_mode": input_mode,
            "scheduled_time": scheduled_time,
            "next_run_time": next_run_time,
            "scheduler_job_present": scheduler_job_present,
            "latest_job": latest_job,
            "is_ongoing": any(run.get("category") == category for run in ongoing_runs),
        })

    return {
        "generated_at": datetime.utcnow().isoformat() + "Z",
        "vendors": vendors,
        "ongoing_runs": ongoing_runs,
    }


@router.put("/scheduler/settings")
@handle_api_errors("update scheduler settings")
def update_scheduler_settings_endpoint(
    request: Request,
    settings_data: SchedulerSettingsUpdate,
    category: str = Query(default='dnk', regex='^(dnk|clk|obz|ref|bor|sff|tev|cha|jfs)$'),
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase)
):
    """Update scheduler settings for a specific category."""
    # Get current settings for this category
    current_response = db.table("scheduler_settings").select("*").eq("category", category).execute()
    
    update_data = {}
    if settings_data.timezone is not None:
        update_data["timezone"] = settings_data.timezone
    if settings_data.hour is not None:
        if settings_data.hour < 0 or settings_data.hour > 23:
            raise HTTPException(status_code=400, detail="Hour must be between 0 and 23")
        update_data["hour"] = settings_data.hour
    if settings_data.minute is not None:
        if settings_data.minute < 0 or settings_data.minute > 59:
            raise HTTPException(status_code=400, detail="Minute must be between 0 and 59")
        update_data["minute"] = settings_data.minute
    if settings_data.enabled is not None:
        update_data["enabled"] = settings_data.enabled
    if settings_data.run_mode is not None:
        if settings_data.run_mode not in VALID_RUN_MODES:
            raise HTTPException(status_code=400, detail="Invalid run_mode. Use daily, every_other_day, or custom_days")
        update_data["run_mode"] = settings_data.run_mode
    if settings_data.custom_days is not None:
        normalized_days = [day.lower().strip() for day in settings_data.custom_days if isinstance(day, str)]
        invalid_days = [day for day in normalized_days if day not in VALID_WEEKDAYS]
        if invalid_days:
            raise HTTPException(status_code=400, detail=f"Invalid custom_days values: {', '.join(invalid_days)}")
        # Keep stable order for cron readability.
        ordered_days = [d for d in ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] if d in normalized_days]
        update_data["custom_days"] = ordered_days
    if settings_data.anchor_date is not None:
        if settings_data.anchor_date:
            try:
                datetime.strptime(settings_data.anchor_date, "%Y-%m-%d")
            except ValueError:
                raise HTTPException(status_code=400, detail="anchor_date must be YYYY-MM-DD")
        update_data["anchor_date"] = settings_data.anchor_date
    if "email_recipients" in settings_data.model_fields_set:
        # Explicit null/"" clears To recipients (do not leave the previous DB value).
        allowed = _load_allowed_pool_emails(db, str(current_user["id"]))
        requested = _parse_recipients_csv(settings_data.email_recipients or "")
        filtered = [email for email in requested if email in allowed]
        update_data["email_recipients"] = ",".join(filtered) if filtered else None
    if "email_bcc_recipients" in settings_data.model_fields_set:
        allowed = _load_allowed_pool_emails(db, str(current_user["id"]))
        requested_bcc = _parse_recipients_csv(settings_data.email_bcc_recipients or "")
        filtered_bcc = [email for email in requested_bcc if email in allowed]
        update_data["email_bcc_recipients"] = ",".join(filtered_bcc) if filtered_bcc else None
    if settings_data.input_mode is not None:
        normalized_input_mode = settings_data.input_mode.strip().lower()
        if normalized_input_mode not in VALID_INPUT_MODES:
            raise HTTPException(status_code=400, detail="Invalid input_mode. Use api or uploaded")
        update_data["input_mode"] = normalized_input_mode
    if settings_data.uploaded_wait_timeout_seconds is not None:
        if settings_data.uploaded_wait_timeout_seconds < 0 or settings_data.uploaded_wait_timeout_seconds > 900:
            raise HTTPException(status_code=400, detail="uploaded_wait_timeout_seconds must be between 0 and 900")
        update_data["uploaded_wait_timeout_seconds"] = settings_data.uploaded_wait_timeout_seconds
    if settings_data.email_subject_template is not None:
        # Blank string explicitly clears the override (back to default subject).
        raw_subject = settings_data.email_subject_template
        normalized_subject = raw_subject.strip() if isinstance(raw_subject, str) else ""
        if len(normalized_subject) > MAX_EMAIL_SUBJECT_TEMPLATE_LENGTH:
            raise HTTPException(
                status_code=400,
                detail=(
                    f"email_subject_template must be at most {MAX_EMAIL_SUBJECT_TEMPLATE_LENGTH} characters"
                ),
            )
        update_data["email_subject_template"] = normalized_subject or None
    if settings_data.email_body_template is not None:
        raw_body = settings_data.email_body_template
        # Strip only trailing whitespace; preserve internal newlines/spaces
        # so user's formatting (blank lines, indents) is sent as-is.
        normalized_body = raw_body.rstrip() if isinstance(raw_body, str) else ""
        if len(normalized_body) > MAX_EMAIL_BODY_TEMPLATE_LENGTH:
            raise HTTPException(
                status_code=400,
                detail=(
                    f"email_body_template must be at most {MAX_EMAIL_BODY_TEMPLATE_LENGTH} characters"
                ),
            )
        update_data["email_body_template"] = normalized_body or None

    if not update_data:
        raise HTTPException(status_code=400, detail="No fields to update")

    # Validate mode-dependent required fields using pending values + current settings fallback.
    pending_run_mode = update_data.get("run_mode")
    if pending_run_mode is None and current_response.data:
        pending_run_mode = current_response.data[0].get("run_mode", "daily")
    if pending_run_mode is None:
        pending_run_mode = "daily"

    pending_custom_days = update_data.get("custom_days")
    if pending_custom_days is None and current_response.data:
        pending_custom_days = current_response.data[0].get("custom_days", [])
    if pending_custom_days is None:
        pending_custom_days = []

    if pending_run_mode == "custom_days" and len(pending_custom_days) == 0:
        raise HTTPException(status_code=400, detail="custom_days must contain at least one weekday when run_mode is custom_days")
    
    update_data["updated_by"] = current_user["id"]
    update_data["updated_at"] = "now()"
    update_data["category"] = category

    # Update or insert settings
    if current_response.data:
        response = db.table("scheduler_settings").update(update_data).eq("category", category).execute()
    else:
        response = db.table("scheduler_settings").insert(update_data).execute()

    # Get updated settings
    updated_settings = response.data[0] if response.data else update_data

    # Update the actual scheduler
    try:
        is_enabled = updated_settings.get("enabled", True)
        remember_input_mode(category, updated_settings.get("input_mode", "api"))
        update_scheduler_settings(
            timezone_str=updated_settings.get("timezone", "America/Chicago"),
            hour=updated_settings.get("hour", 6),
            minute=updated_settings.get("minute", 0),
            category=category,
            enabled=is_enabled,
            run_mode=updated_settings.get("run_mode", "daily"),
            custom_days=updated_settings.get("custom_days", []),
            anchor_date=updated_settings.get("anchor_date"),
        )
    except Exception as e:
        logger.error(f"Failed to update {category.upper()} scheduler: {e}")
        raise HTTPException(status_code=500, detail=f"Failed to update scheduler: {str(e)}")

    changed_fields = [
        key for key in update_data.keys()
        if key not in ("updated_by", "updated_at", "category")
    ]
    cat = category.upper()
    if changed_fields:
        detail = f"Updated {cat} Daily Run scheduler settings ({', '.join(changed_fields)})"
    else:
        detail = f"Updated {cat} Daily Run scheduler settings"
    record_audit_event(
        db,
        action="scheduler.settings_update",
        category="settings",
        current_user=current_user,
        request=request,
        detail=detail,
        metadata={
            "category": category,
            "changed_fields": changed_fields,
            **{
                key: update_data[key]
                for key in changed_fields
                if key in (
                    "timezone",
                    "hour",
                    "minute",
                    "enabled",
                    "run_mode",
                    "input_mode",
                    "anchor_date",
                    "uploaded_wait_timeout_seconds",
                )
            },
        },
    )

    return {
        "timezone": updated_settings.get("timezone", "America/Chicago"),
        "hour": updated_settings.get("hour", 6),
        "minute": updated_settings.get("minute", 0),
        "enabled": updated_settings.get("enabled", True),
        "run_mode": updated_settings.get("run_mode", "daily"),
        "custom_days": updated_settings.get("custom_days", []),
        "anchor_date": updated_settings.get("anchor_date"),
        "email_recipients": updated_settings.get("email_recipients"),
        "email_bcc_recipients": updated_settings.get("email_bcc_recipients"),
        "input_mode": updated_settings.get("input_mode", "api"),
        "uploaded_wait_timeout_seconds": updated_settings.get("uploaded_wait_timeout_seconds", 90),
        "email_subject_template": updated_settings.get("email_subject_template"),
        "email_body_template": updated_settings.get("email_body_template"),
        "category": category,
        "message": f"{category.upper()} scheduler settings updated successfully"
    }


@router.post("/scheduler/uploaded-report")
@limiter.limit(RateLimits.FILE_UPLOAD)
@handle_api_errors("upload scheduler report")
async def upload_scheduler_report(
    request: Request,
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    category: str = Query(default='dnk', regex='^(dnk|clk|obz|ref|bor|sff|tev|cha|jfs)$'),
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase),
):
    """Upload a Keepa report file used by uploaded daily run mode."""
    filename = (file.filename or "").strip()

    lower_name = filename.lower()
    if not any(lower_name.endswith(ext) for ext in _ALLOWED_SCHEDULER_UPLOAD_EXTS):
        raise HTTPException(
            status_code=400,
            detail=(
                "Unsupported file type. Allowed extensions: "
                + ", ".join(_ALLOWED_SCHEDULER_UPLOAD_EXTS)
            ),
        )
    content_type = (file.content_type or "").lower()
    if content_type not in _ALLOWED_SCHEDULER_UPLOAD_CONTENT_TYPES:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported content type: {file.content_type or 'unknown'}",
        )

    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")
    if len(raw) > _MAX_SCHEDULER_UPLOAD_BYTES:
        raise HTTPException(
            status_code=413,
            detail=(
                f"Uploaded file exceeds {_MAX_SCHEDULER_UPLOAD_BYTES // (1024 * 1024)} MB size limit."
            ),
        )

    today = datetime.utcnow().date().isoformat()
    # Keep exactly one uploaded report per category; a new upload replaces older ones.
    await asyncio.to_thread(
        lambda: db.table("scheduler_uploaded_reports").delete().eq("category", category).execute()
    )
    insert_resp = await asyncio.to_thread(
        lambda: db.table("scheduler_uploaded_reports").insert({
            "category": category,
            "filename": filename,
            "content_type": file.content_type,
            "uploaded_for_date": today,
            "upcs": [],
            "parsed_rows": [],
            "upc_count": 0,
            "row_count": 0,
            "parse_status": "pending",
            "parse_error": None,
            "uploaded_by": current_user["id"],
        }).execute()
    )
    report = insert_resp.data[0] if insert_resp.data else None
    report_id = str(report["id"]) if report and report.get("id") else None
    if not report_id:
        raise HTTPException(status_code=500, detail="Failed to create uploaded report record")

    background_tasks.add_task(_process_uploaded_report_in_background, report_id, filename, raw)

    record_audit_event(
        db,
        action="keepa.upload",
        category="upload",
        current_user=current_user,
        request=request,
        detail=f"Uploaded Keepa report for {category.upper()}: {filename}",
        metadata={
            "category": category,
            "filename": filename,
            "report_id": report_id,
            "bytes": len(raw),
        },
    )

    return {
        "message": "Uploaded report accepted. Parsing in progress.",
        "report_id": report_id,
        "category": category,
        "filename": filename,
        "uploaded_for_date": today,
        "upc_count": 0,
        "parse_status": "pending",
    }


@router.get("/scheduler/uploaded-report/latest")
@handle_api_errors("get latest uploaded scheduler report")
def get_latest_uploaded_report(
    category: str = Query(default='dnk', regex='^(dnk|clk|obz|ref|bor|sff|tev|cha|jfs)$'),
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase),
):
    """Get latest uploaded scheduler report metadata for a category."""
    response = (
        db.table("scheduler_uploaded_reports")
        .select("id, category, filename, uploaded_for_date, upc_count, row_count, parse_status, parse_error, parsed_at, created_at")
        .eq("category", category)
        .order("created_at", desc=True)
        .limit(1)
        .execute()
    )
    report = response.data[0] if response.data else None
    return {"report": report}


@router.get("/scheduler/uploaded-report/status")
@handle_api_errors("get uploaded scheduler report status")
def get_uploaded_report_status(
    category: str = Query(default='dnk', regex='^(dnk|clk|obz|ref|bor|sff|tev|cha|jfs)$'),
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase),
):
    """Get lightweight parse status for latest uploaded scheduler report."""
    response = (
        db.table("scheduler_uploaded_reports")
        .select("id, parse_status, parse_error, upc_count, row_count, parsed_at, created_at")
        .eq("category", category)
        .order("created_at", desc=True)
        .limit(1)
        .execute()
    )
    report = response.data[0] if response.data else None
    return {"report": report}


@router.delete("/scheduler/uploaded-report/{report_id}")
@handle_api_errors("delete uploaded scheduler report")
def delete_uploaded_report(
    request: Request,
    report_id: str,
    category: str = Query(default='dnk', regex='^(dnk|clk|obz|ref|bor|sff|tev|cha|jfs)$'),
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase),
):
    """Delete one uploaded scheduler report by id for a category."""
    lookup = (
        db.table("scheduler_uploaded_reports")
        .select("id, filename, category")
        .eq("id", report_id)
        .eq("category", category)
        .limit(1)
        .execute()
    )
    if not lookup.data:
        raise HTTPException(status_code=404, detail="Uploaded report not found for this category")

    report = lookup.data[0]
    filename = (report.get("filename") or "").strip() or "unknown file"
    db.table("scheduler_uploaded_reports").delete().eq("id", report_id).eq("category", category).execute()
    cat = category.upper()
    record_audit_event(
        db,
        action="scheduler.upload_delete",
        category="data",
        current_user=current_user,
        request=request,
        detail=f"Deleted uploaded Keepa report for {cat}: {filename}",
        metadata={
            "category": category,
            "filename": filename,
            "report_id": report_id,
        },
    )
    return {"message": "Uploaded report deleted", "id": report_id, "category": category}


@router.post("/scheduler/uploaded-report/rerun")
@handle_api_errors("rerun uploaded scheduler report")
async def rerun_uploaded_report(
    request: Request,
    category: str = Query(default='dnk', regex='^(dnk|clk|obz|ref|bor|sff|tev|cha|jfs)$'),
    current_user: dict = Depends(get_current_user),
):
    """Trigger an immediate uploaded-mode run for a category."""
    db = get_supabase()
    latest = await asyncio.to_thread(
        lambda: db.table("scheduler_uploaded_reports")
        .select("id, filename, parse_status, created_at")
        .eq("category", category)
        .order("created_at", desc=True)
        .limit(1)
        .execute()
    )
    report = latest.data[0] if latest.data else None
    if not report:
        raise HTTPException(status_code=400, detail="No uploaded report found for this category.")
    parse_status = (report.get("parse_status") or "").strip().lower()
    if parse_status != "completed":
        raise HTTPException(status_code=409, detail=f"Uploaded report is not ready yet (status: {parse_status or 'pending'}).")

    await asyncio.to_thread(fail_abandoned_uploaded_daily_jobs, db)
    if await asyncio.to_thread(uploaded_daily_run_in_progress, db, category):
        raise HTTPException(
            status_code=409,
            detail=f"A {category.upper()} import run is already in progress. Please wait until it finishes.",
        )

    asyncio.create_task(run_daily_job_for_category(category, forced_input_mode="uploaded"))
    cat = category.upper()
    filename = (report.get("filename") or "").strip()
    detail = (
        f"Re-ran {cat} Import Mode Daily Run from uploaded Keepa report: {filename}"
        if filename
        else f"Re-ran {cat} Import Mode Daily Run from the uploaded Keepa report"
    )
    record_audit_event(
        db,
        action="scheduler.upload_rerun",
        category="tool",
        current_user=current_user,
        request=request,
        detail=detail,
        metadata={
            "category": category,
            "filename": filename or None,
            "report_id": report.get("id"),
        },
    )
    return {"message": f"{category.upper()} import run queued"}


def _manual_input_mode_and_timezone(db: Client, category: str) -> tuple[str, str]:
    details = _vendor_schedule_display(db, category)
    return details["manual_mode"], details["timezone"]


def _scheduled_time_label(
    db: Client,
    category: str,
    hour: int,
    minute: int,
    timezone_str: str,
    run_mode: str,
    custom_days: list,
    schedule_label: str,
) -> str:
    """Describe the recurring schedule, noting when weekday run times differ."""
    try:
        from app.services.daily_run_mode_schedule import load_mode_schedule, weekday_times_vary

        schedule = load_mode_schedule(db, category)
        if weekday_times_vary(
            run_mode,
            custom_days,
            schedule.get("weekday_times"),
            int(hour),
            int(minute),
            schedule.get("weekday_extra_runs"),
        ):
            return f"Weekday times {timezone_str} - {schedule_label}"
    except Exception as exc:
        logger.warning("Could not describe weekday run times for %s: %s", category.upper(), exc)
    return f"{int(hour):02d}:{int(minute):02d} {timezone_str} - {schedule_label}"


def _vendor_schedule_display(db: Client, category: str) -> dict:
    details = {
        "manual_mode": "api",
        "timezone": "America/Chicago",
        "hour": None,
        "minute": None,
        "run_mode": "daily",
        "custom_days": [],
        "email_recipients": None,
        "email_bcc_recipients": None,
    }
    try:
        response = (
            db.table("scheduler_settings")
            .select("input_mode, timezone, hour, minute, run_mode, custom_days, email_recipients, email_bcc_recipients")
            .eq("category", category)
            .limit(1)
            .execute()
        )
        if response.data:
            row = response.data[0]
            raw_mode = str(row.get("input_mode") or "").strip().lower()
            if raw_mode in VALID_INPUT_MODES:
                details["manual_mode"] = raw_mode
            details["timezone"] = str(row.get("timezone") or details["timezone"])
            details["hour"] = row.get("hour")
            details["minute"] = row.get("minute")
            details["run_mode"] = row.get("run_mode") or "daily"
            details["custom_days"] = row.get("custom_days") or []
            details["email_recipients"] = row.get("email_recipients")
            details["email_bcc_recipients"] = row.get("email_bcc_recipients")
    except Exception as exc:
        logger.warning("Could not load manual input mode for %s: %s", category.upper(), exc)
    return details


def _mode_schedule_response(db: Client, category: str) -> dict:
    from pytz import timezone as pytz_timezone
    from app.services.daily_run_mode_schedule import (
        load_mode_schedule,
        resolve_mode_for_date,
        resolve_mode_for_slot,
        resolve_recipients_for_date,
        resolve_recipients_for_slot,
        schedule_uses_import_mode,
    )

    vendor_display = _vendor_schedule_display(db, category)
    manual_mode = vendor_display["manual_mode"]
    timezone_name = vendor_display["timezone"]
    schedule = load_mode_schedule(db, category, manual_mode)
    try:
        tz = pytz_timezone(timezone_name)
    except Exception:
        timezone_name = "America/Chicago"
        tz = pytz_timezone(timezone_name)
    today = datetime.now(tz).date()

    next_run_date = None
    next_run_local = None
    next_hour = None
    next_minute = None
    try:
        job = next_daily_job(category)
        if job and job.next_run_time:
            next_local = job.next_run_time.astimezone(tz)
            next_run_date = next_local.date()
            next_run_local = next_local.strftime("%Y-%m-%d %H:%M:%S %Z")
            job_kwargs = getattr(job, "kwargs", None) or {}
            next_hour = job_kwargs.get("scheduled_hour", next_local.hour)
            next_minute = job_kwargs.get("scheduled_minute", next_local.minute)
    except Exception:
        next_run_date = None

    target_date = next_run_date or today
    next_to, next_bcc, next_recipient_source = resolve_recipients_for_slot(
        schedule,
        target_date,
        vendor_display["email_recipients"],
        vendor_display["email_bcc_recipients"],
        next_hour,
        next_minute,
    )
    run_time = None
    try:
        if vendor_display["hour"] is not None and vendor_display["minute"] is not None:
            run_time = f"{int(vendor_display['hour']):02d}:{int(vendor_display['minute']):02d}"
    except (TypeError, ValueError):
        run_time = None

    return {
        **schedule,
        "run_time": run_time,
        "run_mode": vendor_display.get("run_mode") or "daily",
        "weekday_times": schedule.get("weekday_times") or {},
        "weekday_extra_runs": schedule.get("weekday_extra_runs") or {},
        "default_email_recipients": vendor_display["email_recipients"] or "",
        "default_email_bcc_recipients": vendor_display["email_bcc_recipients"] or "",
        "next_run_email_recipients": next_to or "",
        "next_run_email_bcc_recipients": next_bcc or "",
        "next_run_recipient_source": next_recipient_source,
        "category": category,
        "manual_input_mode": manual_mode,
        "timezone": timezone_name,
        "today": today.isoformat(),
        "today_mode": resolve_mode_for_slot(schedule, today, manual_mode, next_hour, next_minute)
        if target_date == today
        else resolve_mode_for_date(schedule, today, manual_mode),
        "next_run_date": target_date.isoformat(),
        "next_run_local": next_run_local,
        "next_run_mode": resolve_mode_for_slot(
            schedule, target_date, manual_mode, next_hour, next_minute
        ),
        "uses_import_mode": schedule_uses_import_mode(schedule),
    }


@router.get("/scheduler/mode-schedule")
@handle_api_errors("get automatic mode schedule")
def get_mode_schedule(
    category: str = Query(default="dnk", regex="^(dnk|clk|obz|ref|bor|sff|tev|cha|jfs)$"),
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase),
):
    """Return the automatic mode schedule for a vendor's recurring Daily Run."""
    return _mode_schedule_response(db, category)


@router.put("/scheduler/mode-schedule")
@handle_api_errors("update automatic mode schedule")
def update_mode_schedule(
    body: ModeScheduleUpdate,
    category: str = Query(default="dnk", regex="^(dnk|clk|obz|ref|bor|sff|tev|cha|jfs)$"),
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase),
):
    """Save automatic mode rules. Does not change scheduler_settings.input_mode."""
    from app.services.daily_run_mode_schedule import (
        ModeScheduleValidationError,
        save_mode_schedule,
        validate_schedule_payload,
    )

    weekday_recipients = None
    if body.weekday_recipients is not None:
        weekday_recipients = {
            day: rule.model_dump() for day, rule in body.weekday_recipients.items()
        }
    allowed_emails = _load_allowed_pool_emails(db, str(current_user.get("id") or ""))

    try:
        payload = validate_schedule_payload(
            body.enabled,
            body.weekday_modes,
            [item.model_dump() for item in body.date_overrides],
            weekday_recipients,
            allowed_emails,
            body.weekday_times,
            body.weekday_extra_runs,
        )
    except ModeScheduleValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    from app.services.daily_run_mode_schedule import (
        WEEKDAYS,
        effective_weekday_time,
        load_mode_schedule,
    )

    existing_schedule = load_mode_schedule(db, category)
    extra_runs = payload.get("weekday_extra_runs")
    if extra_runs is None:
        extra_runs = existing_schedule.get("weekday_extra_runs") or {}
    weekday_times = payload.get("weekday_times")
    if weekday_times is None:
        weekday_times = existing_schedule.get("weekday_times") or {}
    if any(extra_runs.get(day) for day in WEEKDAYS):
        settings_resp = (
            db.table("scheduler_settings")
            .select("hour, minute")
            .eq("category", category)
            .limit(1)
            .execute()
        )
        settings_row = (settings_resp.data or [{}])[0]
        default_hour = int(settings_row.get("hour") or 0)
        default_minute = int(settings_row.get("minute") or 0)
        for day in WEEKDAYS:
            primary = effective_weekday_time(
                weekday_times, day, default_hour, default_minute
            )
            for extra in extra_runs.get(day) or []:
                if (int(extra["hour"]), int(extra["minute"])) == primary:
                    raise HTTPException(
                        status_code=400,
                        detail=(
                            f"{day} extra run {int(extra['hour']):02d}:{int(extra['minute']):02d} "
                            "matches that weekday's first run time"
                        ),
                    )

    try:
        save_mode_schedule(db, category, payload, str(current_user.get("id") or "") or None)
    except Exception as exc:
        text = str(exc).lower()
        if "daily_run_mode_schedules" in text and (
            "does not exist" in text
            or "could not find" in text
            or "pgrst205" in text
            or "schema cache" in text
        ):
            raise HTTPException(
                status_code=503,
                detail=(
                    "Automatic mode schedule storage is not set up yet. "
                    "Run backend/database/migrations/create_daily_run_mode_schedules.sql in Supabase."
                ),
            ) from exc
        raise

    try:
        settings_resp = (
            db.table("scheduler_settings")
            .select("timezone, hour, minute, enabled, run_mode, custom_days, anchor_date")
            .eq("category", category)
            .limit(1)
            .execute()
        )
        settings_row = (settings_resp.data or [{}])[0]
        update_scheduler_settings(
            timezone_str=settings_row.get("timezone", "America/Chicago"),
            hour=settings_row.get("hour", 6),
            minute=settings_row.get("minute", 0),
            category=category,
            enabled=settings_row.get("enabled", True),
            run_mode=settings_row.get("run_mode", "daily"),
            custom_days=settings_row.get("custom_days", []),
            anchor_date=settings_row.get("anchor_date"),
        )
    except Exception as exc:
        logger.error("Saved %s mode schedule but could not reschedule Daily Run: %s", category.upper(), exc)
        raise HTTPException(
            status_code=500,
            detail=f"{category.upper()} mode schedule was saved, but the Daily Run times could not be updated.",
        ) from exc

    result = _mode_schedule_response(db, category)
    result["message"] = f"{category.upper()} automatic mode schedule saved"
    return result

