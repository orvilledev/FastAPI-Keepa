"""Bin Counter API — parse Inventory-by-Bin uploads and download variance reports."""
import logging
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, File, HTTPException, Request, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field

from app.dependencies import get_bin_counter_user
from app.middleware.rate_limiter import RateLimits, limiter
from app.services.bin_counter import (
    BinCounterError,
    build_bin_counter_report,
    parse_adjustment_meta,
    parse_inventory_workbook,
)
from app.utils.error_handler import handle_api_errors

logger = logging.getLogger(__name__)

router = APIRouter()

_MAX_BYTES = 25 * 1024 * 1024


def _validate_xlsx_upload(file: UploadFile) -> None:
    name = (file.filename or "").lower()
    if not (name.endswith(".xlsx") or name.endswith(".xlsm")):
        raise HTTPException(status_code=400, detail="Only .xlsx Excel files are supported.")


class BinCounterReportRequest(BaseModel):
    counts: List[Dict[str, Any]] = Field(default_factory=list)
    employee: Optional[str] = ""
    department: Optional[str] = "Admin"
    memo: Optional[str] = ""
    external_id: Optional[str] = ""
    default_location: Optional[str] = "FULFILLMENT CENTER"


@router.post("/bin-counter/parse")
@limiter.limit(RateLimits.FILE_UPLOAD)
@handle_api_errors("parse Bin Counter inventory workbook")
async def parse_bin_counter_inventory(
    request: Request,
    file: UploadFile = File(...),
    current_user=Depends(get_bin_counter_user),
):
    """Parse an Inventory by Item and Bin export into JSON for the counting UI."""
    _ = current_user
    _validate_xlsx_upload(file)

    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")
    if len(raw) > _MAX_BYTES:
        raise HTTPException(status_code=400, detail="File is too large (max 25 MB).")

    try:
        result = parse_inventory_workbook(raw, file.filename or "inventory.xlsx")
    except BinCounterError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return result.to_dict()


@router.post("/bin-counter/report", response_model=None)
@limiter.limit(RateLimits.FILE_UPLOAD)
@handle_api_errors("generate Bin Counter report")
async def generate_bin_counter_report(
    request: Request,
    body: BinCounterReportRequest,
    current_user=Depends(get_bin_counter_user),
):
    """Build Differences + Adjustment workbook from completed bin counts."""
    _ = current_user
    meta = parse_adjustment_meta(
        {
            "employee": body.employee,
            "department": body.department,
            "memo": body.memo,
            "external_id": body.external_id,
            "default_location": body.default_location,
        }
    )
    try:
        result = build_bin_counter_report(body.counts, meta)
    except BinCounterError as exc:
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
