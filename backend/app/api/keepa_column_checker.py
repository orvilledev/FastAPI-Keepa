"""Keepa Column Checker API — validate Keepa export columns and correct mismatches."""
# NOTE: do not add ``from __future__ import annotations`` here — with the decorators below it
# turns ``UploadFile`` into a ForwardRef and FastAPI crashes on boot (see commit 9a23c05).
import json
import logging
from typing import List, Optional
from urllib.parse import quote

from fastapi import APIRouter, File, Form, HTTPException, Request, Response, UploadFile
from starlette.concurrency import run_in_threadpool

from app.middleware.rate_limiter import RateLimits, limiter
from app.services.keepa_column_checker import (
    ACCEPTED_SUFFIXES,
    MAX_UPLOAD_BYTES,
    KeepaColumnCheckerError,
    check_uploads,
    correct_uploads,
    expected_columns_payload,
)
from app.utils.error_handler import handle_api_errors

logger = logging.getLogger(__name__)

router = APIRouter()


def _validate_uploads(files: List[UploadFile], payloads: List[tuple[str, bytes]]) -> None:
    if not files:
        raise HTTPException(status_code=400, detail="No files were uploaded.")
    for upload, (name, raw) in zip(files, payloads):
        if not name.lower().endswith(ACCEPTED_SUFFIXES):
            raise HTTPException(
                status_code=400,
                detail=(
                    f'"{name}" is not supported. Upload Keepa .xlsx, .xlsm, .xls, .csv files '
                    "or .zip archives of them."
                ),
            )
        if not raw:
            raise HTTPException(status_code=400, detail=f'"{name}" is empty.')
        if len(raw) > MAX_UPLOAD_BYTES:
            raise HTTPException(
                status_code=400,
                detail=f'"{name}" is too large (max {MAX_UPLOAD_BYTES // (1024 * 1024)} MB).',
            )


async def _read_uploads(files: List[UploadFile]) -> List[tuple[str, bytes]]:
    items: List[tuple[str, bytes]] = []
    for upload in files:
        name = upload.filename or "upload"
        raw = await upload.read()
        items.append((name, raw))
    _validate_uploads(files, items)
    return items


@router.get("/keepa-column-checker/expected", response_model=None)
@handle_api_errors("load Keepa column format")
async def get_expected_keepa_columns():
    """Return the 63 reference Keepa columns, in order."""
    return expected_columns_payload()


@router.post("/keepa-column-checker/check", response_model=None)
@limiter.limit(RateLimits.FILE_UPLOAD)
@handle_api_errors("check Keepa columns")
async def check_keepa_columns(
    request: Request,
    files: List[UploadFile] = File(
        ...,
        description="One or more Keepa spreadsheets and/or .zip archives of them",
    ),
):
    """Check uploaded Keepa files against the 63-column reference layout."""
    items = await _read_uploads(files)
    try:
        run = await run_in_threadpool(check_uploads, items)
    except KeepaColumnCheckerError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return run.to_dict()


@router.post("/keepa-column-checker/correct", response_model=None)
@limiter.limit(RateLimits.FILE_UPLOAD)
@handle_api_errors("correct Keepa columns")
async def correct_keepa_columns(
    request: Request,
    files: List[UploadFile] = File(
        ...,
        description="The same Keepa files or ZIP archives that were checked",
    ),
    paths: Optional[str] = Form(
        None,
        description="Optional JSON array of file paths to correct. Omit to correct every uploaded Keepa file.",
    ),
):
    """Rewrite Keepa files so the 63 reference columns come first, in order.

    Extra columns are kept and moved to the end. Missing reference columns are
    inserted as empty columns. One corrected file is returned as-is; several
    files are returned as a ZIP.
    """
    items = await _read_uploads(files)
    selected: Optional[List[str]] = None
    if paths:
        try:
            parsed = json.loads(paths)
        except json.JSONDecodeError as exc:
            raise HTTPException(status_code=400, detail="The selected file list is invalid.") from exc
        if not isinstance(parsed, list) or not all(isinstance(item, str) for item in parsed):
            raise HTTPException(status_code=400, detail="The selected file list is invalid.")
        selected = parsed
    try:
        result = await run_in_threadpool(correct_uploads, items, selected)
    except KeepaColumnCheckerError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    ascii_name = result.filename.encode("ascii", "replace").decode("ascii").replace("?", "_").replace('"', "")
    return Response(
        content=result.content,
        media_type=result.media_type,
        headers={
            "Content-Disposition": (
                f'attachment; filename="{ascii_name}"; filename*=UTF-8\'\'{quote(result.filename)}'
            ),
            "X-Keepa-Column-Checker-Filename": quote(result.filename),
        },
    )
