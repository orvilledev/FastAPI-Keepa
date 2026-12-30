"""GRS Catalog — list, import (add or update), delete all, template, and full download."""
import io
import logging
from typing import Optional

from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, StreamingResponse
from supabase import Client

from app.database import get_supabase
from app.dependencies import get_gr_catalog_user
from app.middleware.rate_limiter import RateLimits, limiter
from app.models.gr_catalog import (
    GrCatalogDeleteResult,
    GrCatalogImportResult,
    GrCatalogListResponse,
    GrCatalogRecordResponse,
)
from app.repositories.gr_catalog_repository import GrCatalogRepository
from app.services.gr_catalog_import import (
    EXPORT_FILENAME,
    HEADERS,
    TEMPLATE_FILENAME,
    TEMPLATE_PATH,
    build_gr_catalog_export,
    dedupe_by_external_id,
    parse_gr_catalog_spreadsheet,
)
from app.utils.error_handler import handle_api_errors

logger = logging.getLogger(__name__)

router = APIRouter()

_MAX_IMPORT_BYTES = 25 * 1024 * 1024


def _validate_xlsx(file: UploadFile) -> None:
    name = (file.filename or "").lower()
    if not name.endswith((".xlsx", ".xlsm", ".xls")):
        raise HTTPException(
            status_code=400,
            detail="Upload an .xlsx file. Use the GRS workbook or the GRS Catalog template.",
        )


async def _read_upload(file: UploadFile) -> bytes:
    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")
    if len(raw) > _MAX_IMPORT_BYTES:
        raise HTTPException(status_code=400, detail="File exceeds 25 MB limit.")
    return raw


@router.get("/gr-catalog/template")
@handle_api_errors("download GRS Catalog template")
def download_gr_catalog_template(
    current_user: dict = Depends(get_gr_catalog_user),
):
    _ = current_user
    if not TEMPLATE_PATH.is_file():
        raise HTTPException(status_code=404, detail="GRS Catalog template file is missing.")
    return FileResponse(
        TEMPLATE_PATH,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        filename=TEMPLATE_FILENAME,
    )


@router.get("/gr-catalog/export")
@handle_api_errors("download all GRS Catalog entries")
def export_gr_catalog(
    current_user: dict = Depends(get_gr_catalog_user),
    db: Client = Depends(get_supabase),
):
    """Download every saved GRS Catalog row as an Excel file."""
    _ = current_user
    repo = GrCatalogRepository(db)
    try:
        rows = repo.list_all_records()
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return StreamingResponse(
        io.BytesIO(build_gr_catalog_export(rows)),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{EXPORT_FILENAME}"'},
    )


@router.get("/gr-catalog", response_model=GrCatalogListResponse)
@handle_api_errors("list GRS Catalog")
def list_gr_catalog(
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    search: Optional[str] = Query(None),
    current_user: dict = Depends(get_gr_catalog_user),
    db: Client = Depends(get_supabase),
):
    _ = current_user
    repo = GrCatalogRepository(db)
    items, total = repo.list_records(limit=limit, offset=offset, search=search)
    return GrCatalogListResponse(
        items=[GrCatalogRecordResponse(**row) for row in items],
        total=total,
        limit=limit,
        offset=offset,
        columns=list(HEADERS),
    )


@router.post("/gr-catalog/import", response_model=GrCatalogImportResult)
@limiter.limit(RateLimits.FILE_UPLOAD)
@handle_api_errors("import GRS Catalog")
async def import_gr_catalog(
    request: Request,
    file: UploadFile = File(...),
    current_user: dict = Depends(get_gr_catalog_user),
    db: Client = Depends(get_supabase),
):
    """Add the workbook's rows, updating any External ID already saved. Other rows stay."""
    _validate_xlsx(file)
    raw = await _read_upload(file)
    try:
        parsed, invalid = parse_gr_catalog_spreadsheet(file.filename or "upload.xlsx", raw)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    unique = dedupe_by_external_id(parsed)
    if not unique:
        raise HTTPException(
            status_code=400,
            detail="No valid External ID / UPC Code / Price rows found.",
        )

    repo = GrCatalogRepository(db)
    try:
        result = repo.upsert_all(unique)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    logger.info(
        "GRS Catalog import by %s: %s added, %s updated (%s invalid)",
        current_user.get("email"),
        result["added"],
        result["updated"],
        invalid,
    )
    return GrCatalogImportResult(
        imported=result["imported"],
        invalid=invalid,
        total_in_file=len(unique) + invalid,
        added=result["added"],
        updated=result["updated"],
        shared_upcs=result["shared_upcs"],
        label_details_saved=result["label_details_saved"],
    )


@router.delete("/gr-catalog", response_model=GrCatalogDeleteResult)
@handle_api_errors("delete all GRS Catalog rows")
def delete_gr_catalog(
    current_user: dict = Depends(get_gr_catalog_user),
    db: Client = Depends(get_supabase),
):
    """Remove every GRS Catalog row. Labels cannot print until the workbook is uploaded again."""
    repo = GrCatalogRepository(db)
    try:
        deleted = repo.delete_all()
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    logger.info(
        "GRS Catalog delete-all by %s: %s rows",
        current_user.get("email"),
        deleted,
    )
    return GrCatalogDeleteResult(deleted=deleted)
