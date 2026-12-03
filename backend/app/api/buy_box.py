"""Buy Box API — upload the listing sheet, download the colored Buy Box workbook."""
import logging

from fastapi import APIRouter, File, HTTPException, Request, UploadFile
from fastapi.responses import Response
from starlette.concurrency import run_in_threadpool

from app.middleware.rate_limiter import RateLimits, limiter
from app.services.buy_box import BuyBoxError, process_buy_box_workbook
from app.utils.error_handler import handle_api_errors

logger = logging.getLogger(__name__)

router = APIRouter()

_MAX_BYTES = 10 * 1024 * 1024


@router.post("/buy-box/check", response_model=None)
@limiter.limit(RateLimits.FILE_UPLOAD)
@handle_api_errors("check Buy Box listings")
async def check_buy_box(
    request: Request,
    file: UploadFile = File(..., description="Buy Box upload workbook (.xlsx)"),
):
    """Check each Amazon link for the High price notice and return Buy Box.xlsx."""
    name = (file.filename or "").lower()
    if not name.endswith(".xlsx"):
        raise HTTPException(status_code=400, detail="Only .xlsx Excel files are supported.")

    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")
    if len(raw) > _MAX_BYTES:
        raise HTTPException(status_code=400, detail="File is too large (max 10 MB).")

    try:
        result = await run_in_threadpool(process_buy_box_workbook, raw)
    except BuyBoxError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    headers = {
        "Content-Disposition": 'attachment; filename="Buy Box.xlsx"',
        "X-Buy-Box-Filename": result.filename,
        "X-Buy-Box-Row-Count": str(result.row_count),
        "X-Buy-Box-High-Price-Count": str(result.high_price_count),
        "X-Buy-Box-Clear-Count": str(result.clear_count),
        "X-Buy-Box-Unchecked-Count": str(result.unchecked_count),
    }
    return Response(
        content=result.xlsx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers=headers,
    )
