"""Purchase Price Catalog — list, import (full replace), and Excel template download."""
import logging
from typing import Optional

from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile
from fastapi.responses import Response
from supabase import Client

from app.database import get_supabase
from app.dependencies import get_purchase_price_catalog_user
from app.middleware.rate_limiter import RateLimits, limiter
from app.models.purchase_price_catalog import (
    PurchasePriceCatalogImportResult,
    PurchasePriceCatalogListResponse,
    PurchasePriceCatalogPriceUpdate,
    PurchasePriceCatalogRecordResponse,
)
from app.repositories.purchase_price_catalog_repository import PurchasePriceCatalogRepository
from app.services.purchase_price_catalog_import import (
    HEADERS,
    TEMPLATE_FILENAME,
    build_purchase_price_template,
    dedupe_by_item,
    parse_purchase_price_spreadsheet,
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
            detail="Upload an .xlsx file with Item and Purchase Price columns.",
        )


async def _read_upload(file: UploadFile) -> bytes:
    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")
    if len(raw) > _MAX_IMPORT_BYTES:
        raise HTTPException(status_code=400, detail="File exceeds 25 MB limit.")
    return raw


@router.get("/purchase-price-catalog/template")
@handle_api_errors("download Purchase Price Catalog template")
def download_purchase_price_template(
    current_user: dict = Depends(get_purchase_price_catalog_user),
):
    _ = current_user
    content = build_purchase_price_template()
    return Response(
        content=content,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={
            "Content-Disposition": f'attachment; filename="{TEMPLATE_FILENAME}"',
        },
    )


@router.get("/purchase-price-catalog", response_model=PurchasePriceCatalogListResponse)
@handle_api_errors("list Purchase Price Catalog")
def list_purchase_price_catalog(
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    search: Optional[str] = Query(None),
    current_user: dict = Depends(get_purchase_price_catalog_user),
    db: Client = Depends(get_supabase),
):
    _ = current_user
    repo = PurchasePriceCatalogRepository(db)
    items, total = repo.list_records(limit=limit, offset=offset, search=search)
    return PurchasePriceCatalogListResponse(
        items=[PurchasePriceCatalogRecordResponse(**row) for row in items],
        total=total,
        limit=limit,
        offset=offset,
        columns=list(HEADERS),
    )


@router.patch(
    "/purchase-price-catalog/{record_id}",
    response_model=PurchasePriceCatalogRecordResponse,
)
@limiter.limit(RateLimits.WRITE_OPERATIONS)
@handle_api_errors("update Purchase Price Catalog price")
async def update_purchase_price_catalog_price(
    request: Request,
    record_id: str,
    body: PurchasePriceCatalogPriceUpdate,
    current_user: dict = Depends(get_purchase_price_catalog_user),
    db: Client = Depends(get_supabase),
):
    """Update Purchase Price for one catalog Item row."""
    _ = request
    repo = PurchasePriceCatalogRepository(db)
    existing = repo.get_record(record_id)
    if not existing:
        raise HTTPException(status_code=404, detail="Purchase Price Catalog row not found.")
    try:
        updated = repo.update_price(record_id, body.purchase_price)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    logger.info(
        "Purchase Price Catalog price update by %s: item=%s price=%s",
        current_user.get("email"),
        updated.get("item"),
        updated.get("purchase_price"),
    )
    return PurchasePriceCatalogRecordResponse(**updated)


@router.post("/purchase-price-catalog/import", response_model=PurchasePriceCatalogImportResult)
@limiter.limit(RateLimits.FILE_UPLOAD)
@handle_api_errors("import Purchase Price Catalog")
async def import_purchase_price_catalog(
    request: Request,
    file: UploadFile = File(...),
    current_user: dict = Depends(get_purchase_price_catalog_user),
    db: Client = Depends(get_supabase),
):
    """Replace the Purchase Price Catalog with the uploaded workbook contents."""
    _validate_xlsx(file)
    raw = await _read_upload(file)
    try:
        parsed, invalid = parse_purchase_price_spreadsheet(file.filename or "upload.xlsx", raw)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    unique = dedupe_by_item(parsed)
    if not unique:
        raise HTTPException(status_code=400, detail="No valid Item / Purchase Price rows found.")

    repo = PurchasePriceCatalogRepository(db)
    try:
        result = repo.replace_all(unique)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    logger.info(
        "Purchase Price Catalog import by %s: %s rows (%s invalid)",
        current_user.get("email"),
        result["imported"],
        invalid,
    )
    return PurchasePriceCatalogImportResult(
        imported=result["imported"],
        invalid=invalid,
        total_in_file=len(unique) + invalid,
        replaced=True,
    )
