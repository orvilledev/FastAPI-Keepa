"""Pack List and Manifest Generator API — packing sheet in, STA manifests zip out."""
import logging

from fastapi import APIRouter, Depends, File, HTTPException, Request, UploadFile
from fastapi.responses import Response

from app.dependencies import get_pack_list_manifest_user
from app.middleware.rate_limiter import RateLimits, limiter
from app.services.netsuite_transfer_order_generator import (
    NetsuiteTransferOrderError,
    build_netsuite_transfer_order,
)
from app.services.pack_list_manifest_generator import (
    PackListManifestGeneratorError,
    build_pack_list_manifest_zip,
)
from app.utils.error_handler import handle_api_errors

logger = logging.getLogger(__name__)

router = APIRouter()

_MAX_BYTES = 15 * 1024 * 1024


def _validate_xlsx_upload(file: UploadFile) -> None:
    name = (file.filename or "").lower()
    if not (name.endswith(".xlsx") or name.endswith(".xlsm")):
        raise HTTPException(status_code=400, detail="Only .xlsx Excel files are supported.")


@router.post("/pack-list-manifest-generator/generate", response_model=None)
@limiter.limit(RateLimits.FILE_UPLOAD)
@handle_api_errors("generate pack list manifests")
async def generate_pack_list_manifests(
    request: Request,
    file: UploadFile = File(...),
    current_user=Depends(get_pack_list_manifest_user),
):
    """Convert a pack-list packing sheet into Amazon STA workbooks split by Opt/Plc and pack group."""
    _ = current_user
    _validate_xlsx_upload(file)

    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")
    if len(raw) > _MAX_BYTES:
        raise HTTPException(status_code=400, detail="File is too large (max 15 MB).")

    try:
        result = build_pack_list_manifest_zip(raw)
    except PackListManifestGeneratorError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    headers = {
        "Content-Disposition": f'attachment; filename="{result.zip_filename}"',
        "X-Manifest-File-Count": str(result.file_count),
        "X-Manifest-Primary-Vendor": result.primary_vendor,
        "X-Manifest-Sku-Count": str(result.sku_count),
        "X-Manifest-Total-Units": str(result.total_units),
        "X-Manifest-Zip-Filename": result.zip_filename,
    }
    return Response(
        content=result.zip_bytes,
        media_type="application/zip",
        headers=headers,
    )


@router.post("/pack-list-manifest-generator/generate-transfer-order", response_model=None)
@limiter.limit(RateLimits.FILE_UPLOAD)
@handle_api_errors("generate netsuite transfer order")
async def generate_netsuite_transfer_order(
    request: Request,
    file: UploadFile = File(...),
    current_user=Depends(get_pack_list_manifest_user),
):
    """Convert a pack-list packing sheet into a NetSuite Transfer Order import workbook."""
    _ = current_user
    _validate_xlsx_upload(file)

    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")
    if len(raw) > _MAX_BYTES:
        raise HTTPException(status_code=400, detail="File is too large (max 15 MB).")

    try:
        result = build_netsuite_transfer_order(raw)
    except NetsuiteTransferOrderError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    headers = {
        "Content-Disposition": f'attachment; filename="{result.filename}"',
        "X-Transfer-Order-Filename": result.filename,
        "X-Transfer-Order-Count": str(result.order_count),
        "X-Transfer-Order-Row-Count": str(result.row_count),
        "X-Transfer-Order-Sku-Count": str(result.sku_count),
        "X-Transfer-Order-Primary-Vendor": result.primary_vendor,
    }
    return Response(
        content=result.workbook_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers=headers,
    )
