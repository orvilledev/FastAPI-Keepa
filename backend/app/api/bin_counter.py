"""Bin Counter API — persistent sessions for inventory cycle counts."""
import logging
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile
from fastapi.responses import Response
from supabase import Client

from app.database import get_supabase
from app.dependencies import get_bin_counter_user
from app.middleware.rate_limiter import RateLimits, limiter
from app.models.bin_counter import (
    BinCounterBinRequest,
    BinCounterBinResponse,
    BinCounterLineCountUpdate,
    BinCounterLineResponse,
    BinCounterMetaUpdate,
    BinCounterNameUpdate,
    BinCounterScanRequest,
    BinCounterScanResult,
    BinCounterSessionDetailResponse,
    BinCounterSessionListResponse,
    BinCounterSessionSummary,
)
from app.repositories.bin_counter_repository import BinCounterRepository
from app.repositories.purchase_price_catalog_repository import PurchasePriceCatalogRepository
from app.services.bin_counter import (
    AdjustmentMeta,
    BinCounterError,
    build_bin_counter_report,
    parse_inventory_workbook,
)
from app.utils.error_handler import handle_api_errors
from app.utils.user_display_name import given_name, profile_display_name

logger = logging.getLogger(__name__)

router = APIRouter()

_MAX_BYTES = 25 * 1024 * 1024


def _validate_xlsx_upload(file: UploadFile) -> None:
    name = (file.filename or "").lower()
    if not (name.endswith(".xlsx") or name.endswith(".xlsm")):
        raise HTTPException(status_code=400, detail="Only .xlsx Excel files are supported.")


def _creator_snapshot(db: Client, current_user: dict) -> tuple[str, str, str]:
    profile: dict = {}
    try:
        response = (
            db.table("profiles")
            .select("display_name, email")
            .eq("id", current_user["id"])
            .limit(1)
            .execute()
        )
        if response.data:
            profile = response.data[0]
    except Exception:
        logger.debug("Bin Counter profile lookup failed", exc_info=True)
    email = (current_user.get("email") or profile.get("email") or "").strip().lower()
    name = given_name(profile_display_name(profile, current_user)) or ""
    return str(current_user["id"]), email, name


def _session_summary(row: dict) -> BinCounterSessionSummary:
    return BinCounterSessionSummary(
        id=str(row.get("id") or ""),
        source_filename=row.get("source_filename") or "",
        line_count=int(row.get("line_count") or 0),
        bin_count=int(row.get("bin_count") or 0),
        bins_completed=int(row.get("bins_completed") or 0),
        progress_status=row.get("progress_status") or "Not Started",
        employee=row.get("employee") or "",
        department=row.get("department") or "Admin",
        memo=row.get("memo") or "",
        external_id=row.get("external_id") or "",
        default_location=row.get("default_location") or "FULFILLMENT CENTER",
        created_by_email=row.get("created_by_email") or "",
        created_by_name=row.get("created_by_name") or "",
        created_at=row.get("created_at"),
        updated_at=row.get("updated_at"),
        archived_at=row.get("archived_at"),
    )


def _line_response(row: dict) -> BinCounterLineResponse:
    return BinCounterLineResponse(
        id=str(row.get("id") or ""),
        line_number=int(row.get("line_number") or 0),
        item=row.get("item") or "",
        upc=row.get("upc") or "",
        bin_number=row.get("bin_number") or "",
        pick_zone=row.get("pick_zone") or "",
        location=row.get("location") or "",
        expected_qty=int(row.get("expected_qty") or 0),
        counted_qty=int(row.get("counted_qty") or 0),
        is_unexpected=bool(row.get("is_unexpected") or False),
    )


def _bin_response(row: dict) -> BinCounterBinResponse:
    return BinCounterBinResponse(
        bin_number=row.get("bin_number") or "",
        completed=bool(row.get("completed") or False),
        completed_at=row.get("completed_at"),
    )


def _require_session(repo: BinCounterRepository, session_id: str) -> dict:
    session = repo.get_session(session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Bin Counter session not found.")
    return session


def _reject_archived_for_edits(session: dict) -> None:
    if session.get("archived_at"):
        raise HTTPException(
            status_code=400,
            detail="This session is archived. Unarchive it before continuing the count.",
        )


@router.get("/bin-counter/sessions", response_model=BinCounterSessionListResponse)
@limiter.limit(RateLimits.READ_OPERATIONS)
@handle_api_errors("list Bin Counter sessions")
async def list_bin_counter_sessions(
    request: Request,
    archived: bool = Query(False),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    search: str = Query(""),
    progress_status: str = Query(""),
    sort_by: str = Query("updated_at"),
    sort_dir: str = Query("desc"),
    current_user=Depends(get_bin_counter_user),
    db: Client = Depends(get_supabase),
):
    _ = current_user
    repo = BinCounterRepository(db)
    try:
        rows, total = repo.list_sessions(
            archived=archived,
            limit=limit,
            offset=offset,
            search=search,
            progress_status=progress_status,
            sort_by=sort_by,
            sort_dir=sort_dir,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return BinCounterSessionListResponse(
        sessions=[_session_summary(row) for row in rows],
        total=total,
    )


@router.post("/bin-counter/sessions/import", response_model=BinCounterSessionDetailResponse)
@limiter.limit(RateLimits.FILE_UPLOAD)
@handle_api_errors("import Bin Counter session")
async def import_bin_counter_session(
    request: Request,
    file: UploadFile = File(...),
    current_user=Depends(get_bin_counter_user),
    db: Client = Depends(get_supabase),
):
    _validate_xlsx_upload(file)
    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")
    if len(raw) > _MAX_BYTES:
        raise HTTPException(status_code=400, detail="File is too large (max 25 MB).")

    try:
        parsed = parse_inventory_workbook(raw, file.filename or "inventory.xlsx")
    except BinCounterError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    user_id, email, name = _creator_snapshot(db, current_user)
    default_location = next(
        (line.location for line in parsed.lines if line.location),
        "FULFILLMENT CENTER",
    )
    line_payloads: List[Dict[str, Any]] = []
    for idx, line in enumerate(parsed.lines, start=1):
        line_payloads.append(
            {
                "line_number": idx,
                "item": line.item,
                "upc": line.upc,
                "bin_number": line.bin_number,
                "pick_zone": line.pick_zone,
                "location": line.location,
                "expected_qty": line.qty_on_hand,
                "counted_qty": 0,
                "is_unexpected": False,
            }
        )

    repo = BinCounterRepository(db)
    try:
        session = repo.create_session(
            source_filename=parsed.source_filename,
            line_count=parsed.line_count,
            bin_count=parsed.bin_count,
            created_by=user_id,
            created_by_email=email,
            created_by_name=name,
            default_location=default_location,
            lines=line_payloads,
            bins=parsed.bins,
        )
        session_id = str(session["id"])
        lines = repo.list_lines(session_id)
        bins = repo.list_bins(session_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return BinCounterSessionDetailResponse(
        session=_session_summary(session),
        lines=[_line_response(row) for row in lines],
        bins=[_bin_response(row) for row in bins],
    )


@router.get("/bin-counter/sessions/{session_id}", response_model=BinCounterSessionDetailResponse)
@limiter.limit(RateLimits.READ_OPERATIONS)
@handle_api_errors("get Bin Counter session")
async def get_bin_counter_session(
    request: Request,
    session_id: str,
    bin_number: Optional[str] = Query(None),
    current_user=Depends(get_bin_counter_user),
    db: Client = Depends(get_supabase),
):
    _ = current_user
    repo = BinCounterRepository(db)
    try:
        session = _require_session(repo, session_id)
        lines = repo.list_lines(session_id, bin_number=bin_number)
        bins = repo.list_bins(session_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return BinCounterSessionDetailResponse(
        session=_session_summary(session),
        lines=[_line_response(row) for row in lines],
        bins=[_bin_response(row) for row in bins],
    )


@router.patch("/bin-counter/sessions/{session_id}/meta", response_model=BinCounterSessionSummary)
@limiter.limit(RateLimits.WRITE_OPERATIONS)
@handle_api_errors("update Bin Counter session meta")
async def update_bin_counter_meta(
    request: Request,
    session_id: str,
    body: BinCounterMetaUpdate,
    current_user=Depends(get_bin_counter_user),
    db: Client = Depends(get_supabase),
):
    _ = current_user
    repo = BinCounterRepository(db)
    session = _require_session(repo, session_id)
    _reject_archived_for_edits(session)
    fields = body.model_dump(exclude_unset=True)
    try:
        updated = repo.update_meta(session_id, fields)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return _session_summary(updated)


@router.patch("/bin-counter/sessions/{session_id}/name", response_model=BinCounterSessionSummary)
@limiter.limit(RateLimits.WRITE_OPERATIONS)
@handle_api_errors("rename Bin Counter session")
async def rename_bin_counter_session(
    request: Request,
    session_id: str,
    body: BinCounterNameUpdate,
    current_user=Depends(get_bin_counter_user),
    db: Client = Depends(get_supabase),
):
    _ = current_user
    repo = BinCounterRepository(db)
    _require_session(repo, session_id)
    try:
        updated = repo.set_session_name(session_id, body.name)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return _session_summary(updated)


@router.post("/bin-counter/sessions/{session_id}/scan", response_model=BinCounterScanResult)
@limiter.limit(RateLimits.WRITE_OPERATIONS)
@handle_api_errors("scan Bin Counter item")
async def scan_bin_counter_item(
    request: Request,
    session_id: str,
    body: BinCounterScanRequest,
    current_user=Depends(get_bin_counter_user),
    db: Client = Depends(get_supabase),
):
    repo = BinCounterRepository(db)
    session = _require_session(repo, session_id)
    _reject_archived_for_edits(session)

    bin_number = (body.bin_number or "").strip()
    code = (body.code or "").strip()
    if not bin_number:
        raise HTTPException(status_code=400, detail="Bin # is required.")
    if not code:
        raise HTTPException(status_code=400, detail="UPC / Item # is required.")

    bins = {row.get("bin_number") for row in repo.list_bins(session_id)}
    if bin_number not in bins:
        # case-insensitive match
        match = next((b for b in bins if str(b).lower() == bin_number.lower()), None)
        if not match:
            raise HTTPException(status_code=400, detail=f'Bin "{bin_number}" is not in this session.')
        bin_number = str(match)

    try:
        existing = repo.find_line_in_bin(session_id, bin_number, code)
        created = False
        if existing:
            line = repo.increment_line_counted(str(existing["id"]), amount=body.amount)
        else:
            sample = next(
                (row for row in repo.list_lines(session_id, bin_number=bin_number)),
                {},
            )
            line = repo.add_unexpected_line(
                session_id,
                bin_number=bin_number,
                scan=code,
                pick_zone=str(sample.get("pick_zone") or ""),
                location=str(sample.get("location") or session.get("default_location") or ""),
            )
            if body.amount > 1:
                line = repo.set_line_counted(str(line["id"]), body.amount)
            created = True
        # Reopen bin if it was marked complete
        bin_row = next(
            (row for row in repo.list_bins(session_id) if row.get("bin_number") == bin_number),
            None,
        )
        if bin_row and bin_row.get("completed"):
            repo.set_bin_completed(
                session_id, bin_number, completed=False, user_id=str(current_user["id"])
            )
        else:
            repo.refresh_progress(session_id)
            repo.touch_session(session_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    counted = int(line.get("counted_qty") or 0)
    expected = int(line.get("expected_qty") or 0)
    diff = counted - expected
    if diff > 0:
        status = f"over by {diff}"
    elif diff < 0:
        status = f"short by {abs(diff)}"
    else:
        status = "matched"
    message = (
        f"{line.get('upc') or line.get('item')}: counted {counted} "
        f"(expected {expected}) — {status}"
    )
    return BinCounterScanResult(line=_line_response(line), created=created, message=message)


@router.patch(
    "/bin-counter/sessions/{session_id}/lines/{line_id}",
    response_model=BinCounterLineResponse,
)
@limiter.limit(RateLimits.WRITE_OPERATIONS)
@handle_api_errors("update Bin Counter line count")
async def update_bin_counter_line_count(
    request: Request,
    session_id: str,
    line_id: str,
    body: BinCounterLineCountUpdate,
    current_user=Depends(get_bin_counter_user),
    db: Client = Depends(get_supabase),
):
    _ = current_user
    repo = BinCounterRepository(db)
    session = _require_session(repo, session_id)
    _reject_archived_for_edits(session)
    line = repo.get_line(line_id)
    if not line or str(line.get("session_id")) != session_id:
        raise HTTPException(status_code=404, detail="Line not found.")
    try:
        updated = repo.set_line_counted(line_id, body.counted_qty)
        repo.refresh_progress(session_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return _line_response(updated)


@router.post("/bin-counter/sessions/{session_id}/bins/complete", response_model=BinCounterBinResponse)
@limiter.limit(RateLimits.WRITE_OPERATIONS)
@handle_api_errors("complete Bin Counter bin")
async def complete_bin_counter_bin(
    request: Request,
    session_id: str,
    body: BinCounterBinRequest,
    current_user=Depends(get_bin_counter_user),
    db: Client = Depends(get_supabase),
):
    repo = BinCounterRepository(db)
    session = _require_session(repo, session_id)
    _reject_archived_for_edits(session)
    try:
        row = repo.set_bin_completed(
            session_id,
            body.bin_number.strip(),
            completed=True,
            user_id=str(current_user["id"]),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return _bin_response(row)


@router.post("/bin-counter/sessions/{session_id}/bins/reopen", response_model=BinCounterBinResponse)
@limiter.limit(RateLimits.WRITE_OPERATIONS)
@handle_api_errors("reopen Bin Counter bin")
async def reopen_bin_counter_bin(
    request: Request,
    session_id: str,
    body: BinCounterBinRequest,
    current_user=Depends(get_bin_counter_user),
    db: Client = Depends(get_supabase),
):
    repo = BinCounterRepository(db)
    session = _require_session(repo, session_id)
    _reject_archived_for_edits(session)
    try:
        row = repo.set_bin_completed(
            session_id,
            body.bin_number.strip(),
            completed=False,
            user_id=str(current_user["id"]),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return _bin_response(row)


@router.post("/bin-counter/sessions/{session_id}/archive", response_model=BinCounterSessionSummary)
@limiter.limit(RateLimits.WRITE_OPERATIONS)
@handle_api_errors("archive Bin Counter session")
async def archive_bin_counter_session(
    request: Request,
    session_id: str,
    current_user=Depends(get_bin_counter_user),
    db: Client = Depends(get_supabase),
):
    repo = BinCounterRepository(db)
    _require_session(repo, session_id)
    try:
        row = repo.archive_session(session_id, str(current_user["id"]))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return _session_summary(row)


@router.post("/bin-counter/sessions/{session_id}/unarchive", response_model=BinCounterSessionSummary)
@limiter.limit(RateLimits.WRITE_OPERATIONS)
@handle_api_errors("unarchive Bin Counter session")
async def unarchive_bin_counter_session(
    request: Request,
    session_id: str,
    current_user=Depends(get_bin_counter_user),
    db: Client = Depends(get_supabase),
):
    _ = current_user
    repo = BinCounterRepository(db)
    _require_session(repo, session_id)
    try:
        row = repo.unarchive_session(session_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return _session_summary(row)


@router.delete("/bin-counter/sessions/{session_id}")
@limiter.limit(RateLimits.WRITE_OPERATIONS)
@handle_api_errors("delete Bin Counter session")
async def delete_bin_counter_session(
    request: Request,
    session_id: str,
    current_user=Depends(get_bin_counter_user),
    db: Client = Depends(get_supabase),
):
    _ = current_user
    repo = BinCounterRepository(db)
    _require_session(repo, session_id)
    try:
        repo.delete_session(session_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"ok": True, "deleted": True}


@router.get("/bin-counter/sessions/{session_id}/report", response_model=None)
@limiter.limit(RateLimits.FILE_UPLOAD)
@handle_api_errors("download Bin Counter report")
async def download_bin_counter_session_report(
    request: Request,
    session_id: str,
    current_user=Depends(get_bin_counter_user),
    db: Client = Depends(get_supabase),
):
    _ = current_user
    repo = BinCounterRepository(db)
    try:
        session = _require_session(repo, session_id)
        bins = repo.list_bins(session_id)
        incomplete = [row.get("bin_number") for row in bins if not row.get("completed")]
        if incomplete:
            raise HTTPException(
                status_code=400,
                detail=(
                    f"Complete all bins before downloading the report "
                    f"({len(incomplete)} remaining)."
                ),
            )
        lines = repo.list_lines(session_id)
        counts = [
            {
                "item": row.get("item") or "",
                "upc": row.get("upc") or "",
                "bin_number": row.get("bin_number") or "",
                "location": row.get("location") or session.get("default_location") or "",
                "pick_zone": row.get("pick_zone") or "",
                "expected_qty": int(row.get("expected_qty") or 0),
                "counted_qty": int(row.get("counted_qty") or 0),
            }
            for row in lines
        ]
        meta = AdjustmentMeta(
            employee=session.get("employee") or "",
            department=session.get("department") or "Admin",
            memo=session.get("memo") or "",
            external_id=session.get("external_id") or "",
            default_location=session.get("default_location") or "FULFILLMENT CENTER",
        )
        # Est. Unit Cost ← Purchase Price Catalog (Item col A → Purchase Price col B).
        # Only difference rows need a price; look up by Item and UPC against catalog Item.
        lookup_keys: List[str] = []
        for row in counts:
            expected = int(row.get("expected_qty") or 0)
            counted = int(row.get("counted_qty") or 0)
            if counted == expected:
                continue
            item = (row.get("item") or "").strip()
            upc = (row.get("upc") or "").strip()
            if item:
                lookup_keys.append(item)
            if upc and upc != item:
                lookup_keys.append(upc)
        unit_costs: Dict[str, float] = {}
        if lookup_keys:
            try:
                unit_costs = PurchasePriceCatalogRepository(db).lookup_prices_by_items(
                    lookup_keys
                )
            except ValueError as exc:
                # Catalog missing/unreadable must not block the report download.
                logger.warning(
                    "Purchase Price Catalog lookup skipped for Bin Counter report: %s",
                    exc,
                )
        result = build_bin_counter_report(counts, meta, unit_costs=unit_costs)
    except HTTPException:
        raise
    except (ValueError, BinCounterError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    headers = {
        "Content-Disposition": f'attachment; filename="{result.filename}"',
        "X-Bin-Counter-Filename": result.filename,
        "X-Bin-Counter-Difference-Count": str(result.difference_count),
        "X-Bin-Counter-Overage-Count": str(result.overage_count),
        "X-Bin-Counter-Shortage-Count": str(result.shortage_count),
        "X-Bin-Counter-Adjustment-Rows": str(result.adjustment_row_count),
        "X-Bin-Counter-Bins-Counted": str(result.bins_counted),
    }
    return Response(
        content=result.file_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers=headers,
    )
