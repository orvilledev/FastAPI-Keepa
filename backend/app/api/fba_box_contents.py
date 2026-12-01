"""FBA Box Contents API — Tool #1, Tool #2, OBZ, OBZ #2, DNK, and carton label stamping."""
import logging

from fastapi import APIRouter, Depends, File, HTTPException, Request, UploadFile
from fastapi.responses import Response
from supabase import Client

from app.database import get_supabase
from app.dependencies import get_fba_box_contents_user
from app.middleware.rate_limiter import RateLimits, limiter
from app.repositories.catalog_old_skus_repository import CatalogOldSkusRepository
from app.services.fba_carton_numbers import (
    MAX_ARCHIVE_BYTES as CARTON_NUMBERS_MAX_ARCHIVE_BYTES,
    MAX_FILES as CARTON_NUMBERS_MAX_FILES,
    FbaCartonNumbersError,
    generate_carton_numbers,
)
from app.services.fba_box_contents import (
    DEFAULT_OUTPUT_FILENAME,
    FbaBoxContentsError,
    generate_fba_box_contents,
    sanitize_download_filename,
)
from app.services.fba_box_contents_dnk import (
    DEFAULT_OUTPUT_FILENAME as DNK_DEFAULT_OUTPUT_FILENAME,
    FbaBoxContentsDnkError,
    generate_fba_box_contents_dnk,
    sanitize_download_filename as sanitize_dnk_download_filename,
)
from app.services.fba_box_contents_dnk_compare import (
    FbaBoxContentsDnkCompareError,
    generate_dnk_box_contents_compare,
    parse_dnk_box_contents,
    parse_manifest,
    sanitize_download_filename as sanitize_dnk_compare_download_filename,
)
from app.services.fba_box_contents_obz import (
    DEFAULT_OUTPUT_FILENAME as OBZ_DEFAULT_OUTPUT_FILENAME,
    FbaBoxContentsObzError,
    generate_fba_box_contents_obz,
    sanitize_download_filename as sanitize_obz_download_filename,
)
from app.services.fba_box_contents_obz2 import (
    DEFAULT_OUTPUT_FILENAME as OBZ2_DEFAULT_OUTPUT_FILENAME,
    FbaBoxContentsObz2Error,
    generate_fba_box_contents_obz2,
    sanitize_download_filename as sanitize_obz2_download_filename,
)
from app.services.fba_box_contents_obz2_carton_numbers import (
    generate_obz2_carton_numbers,
)
from app.services.fba_box_contents_obz2_stamp_cartons import (
    MAX_ARCHIVE_BYTES as STAMP_MAX_ARCHIVE_BYTES,
    MAX_BATCH_FILES as STAMP_MAX_BATCH_FILES,
    MAX_EXCEL_BYTES as STAMP_MAX_EXCEL_BYTES,
    MAX_PDF_BYTES as STAMP_MAX_PDF_BYTES,
    FbaBoxContentsObz2StampCartonsError,
    stamp_carton_numbers_batch,
    stamp_carton_numbers_on_labels,
)
from app.services.fba_box_contents_obz2_compare import (
    FbaBoxContentsObz2CompareError,
    generate_obz2_manifest_compare,
    parse_manifest as parse_obz2_manifest,
    parse_pack_list_file as parse_obz2_pack_list,
)
from app.services.fba_box_contents_tool2 import (
    DEFAULT_OUTPUT_FILENAME as TOOL2_DEFAULT_OUTPUT_FILENAME,
    FbaBoxContentsTool2Error,
    generate_fba_box_contents_tool2,
    sanitize_download_filename as sanitize_tool2_download_filename,
)
from app.services.fba_box_contents_tool2_compare import (
    FbaBoxContentsTool2CompareError,
    generate_tool2_manifest_compare,
    parse_manifest as parse_tool2_manifest,
    parse_tool2_output,
)
from app.utils.error_handler import handle_api_errors

logger = logging.getLogger(__name__)

router = APIRouter()

_MAX_BYTES = 15 * 1024 * 1024


def _validate_upload(file: UploadFile) -> None:
    name = (file.filename or "").lower()
    if not (name.endswith(".xls") or name.endswith(".xlsx") or name.endswith(".xlsm")):
        raise HTTPException(
            status_code=400,
            detail="Only FBA Carton Detail .xls or .xlsx Excel files are supported.",
        )


def _response_headers(safe_name: str, result) -> dict[str, str]:
    return {
        "Content-Disposition": f'attachment; filename="{safe_name}"',
        "X-Fba-Filename": safe_name,
        "X-Fba-Row-Count": str(result.row_count),
        "X-Fba-Box-Count": str(result.box_count),
        "X-Fba-Upc-Count": str(result.upc_count),
        "X-Fba-Total-Qty": str(result.total_qty),
        "X-Fba-Shipment-Id": result.shipment_id,
    }


@router.post("/fba-box-contents/generate", response_model=None)
@limiter.limit(RateLimits.FILE_UPLOAD)
@handle_api_errors("generate FBA Box Contents workbook")
async def generate_fba_box_contents_file(
    request: Request,
    file: UploadFile = File(...),
    current_user=Depends(get_fba_box_contents_user),
):
    """Tool #1 — FBA Carton Detail dump into Box Contents + Dimensions Excel."""
    _ = current_user
    _validate_upload(file)

    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")
    if len(raw) > _MAX_BYTES:
        raise HTTPException(status_code=400, detail="File is too large (max 15 MB).")

    try:
        result = generate_fba_box_contents(raw, file.filename or DEFAULT_OUTPUT_FILENAME)
    except FbaBoxContentsError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    safe_name = sanitize_download_filename(result.filename, DEFAULT_OUTPUT_FILENAME)
    return Response(
        content=result.file_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers=_response_headers(safe_name, result),
    )


@router.post("/fba-box-contents/generate-tool2", response_model=None)
@limiter.limit(RateLimits.FILE_UPLOAD)
@handle_api_errors("generate FBA Box Contents Tool #2 workbook")
async def generate_fba_box_contents_tool2_file(
    request: Request,
    file: UploadFile = File(...),
    current_user=Depends(get_fba_box_contents_user),
):
    """Tool #2 — spaced PO# carton dump into Box Number + Total-weight Dimensions."""
    _ = current_user
    _validate_upload(file)

    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")
    if len(raw) > _MAX_BYTES:
        raise HTTPException(status_code=400, detail="File is too large (max 15 MB).")

    try:
        result = generate_fba_box_contents_tool2(
            raw, file.filename or TOOL2_DEFAULT_OUTPUT_FILENAME
        )
    except FbaBoxContentsTool2Error as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    safe_name = sanitize_tool2_download_filename(
        result.filename, TOOL2_DEFAULT_OUTPUT_FILENAME
    )
    return Response(
        content=result.file_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={
            **_response_headers(safe_name, result),
            "X-Fba-Zero-Corrected-Count": str(result.zero_corrected_count),
        },
    )


def _carton_numbers_summary(shipments) -> str:
    """``FBA19AAA:46,FBA19BBB:52`` — ASCII-only so it is safe in a response header."""
    parts = []
    for shipment in shipments:
        shipment_id = shipment.shipment_id.encode("ascii", "replace").decode("ascii")
        shipment_id = shipment_id.replace(",", " ").replace(":", " ").strip()
        parts.append(f"{shipment_id}:{len(shipment.carton_ids)}")
    return ",".join(parts)


@router.post("/fba-box-contents/generate-carton-numbers", response_model=None)
@limiter.limit(RateLimits.FILE_UPLOAD)
@handle_api_errors("generate NFA and SMW Carton Numbers workbook")
async def generate_carton_numbers_file(
    request: Request,
    files: list[UploadFile] = File(..., description="FBA carton dumps (.xls/.xlsx) or .zip archives"),
    current_user=Depends(get_fba_box_contents_user),
):
    """NFA and SMW Tool — carton dumps into a Carton Numbers workbook (one sheet per shipment)."""
    _ = current_user
    if not files:
        raise HTTPException(status_code=400, detail="No files were uploaded.")
    if len(files) > CARTON_NUMBERS_MAX_FILES:
        raise HTTPException(
            status_code=400,
            detail=f"Upload at most {CARTON_NUMBERS_MAX_FILES} files at a time.",
        )

    uploads: list[tuple[str, bytes]] = []
    for file in files:
        name = file.filename or "upload"
        limit = CARTON_NUMBERS_MAX_ARCHIVE_BYTES if name.lower().endswith(".zip") else _MAX_BYTES
        if file.size is not None and file.size > limit:
            raise HTTPException(
                status_code=400,
                detail=f'"{name}" is too large (max {limit // (1024 * 1024)} MB).',
            )
        raw = await file.read()
        if not raw:
            raise HTTPException(status_code=400, detail=f'"{name}" is empty.')
        if len(raw) > limit:
            raise HTTPException(
                status_code=400,
                detail=f'"{name}" is too large (max {limit // (1024 * 1024)} MB).',
            )
        uploads.append((name, raw))

    try:
        result = generate_carton_numbers(uploads)
    except FbaCartonNumbersError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return Response(
        content=result.file_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={
            "Content-Disposition": f'attachment; filename="{result.filename}"',
            "X-Fba-Filename": result.filename,
            "X-Fba-Box-Count": str(result.box_count),
            "X-Fba-Shipment-Count": str(result.shipment_count),
            "X-Fba-Skipped-Count": str(result.skipped_count),
            "X-Fba-Shipment-Summary": _carton_numbers_summary(result.shipments),
        },
    )


@router.post("/fba-box-contents/compare-tool2", response_model=None)
@limiter.limit(RateLimits.FILE_UPLOAD)
@handle_api_errors("compare NFA and SMW Output to manifest")
async def compare_tool2_output_to_manifest(
    request: Request,
    output_file: UploadFile = File(..., description="NFA and SMW Tool Output.xlsx"),
    manifest_file: UploadFile = File(..., description="Amazon Seller Central manifest.xlsx"),
    current_user=Depends(get_fba_box_contents_user),
    db: Client = Depends(get_supabase),
):
    """NFA and SMW Tool — compare the Output to the manifest and download the corrected workbook."""
    _ = current_user
    _validate_upload(output_file)
    _validate_upload(manifest_file)

    output_raw = await output_file.read()
    if not output_raw:
        raise HTTPException(status_code=400, detail="Output file is empty.")
    if len(output_raw) > _MAX_BYTES:
        raise HTTPException(status_code=400, detail="Output file is too large (max 15 MB).")

    manifest_raw = await manifest_file.read()
    if not manifest_raw:
        raise HTTPException(status_code=400, detail="Manifest file is empty.")
    if len(manifest_raw) > _MAX_BYTES:
        raise HTTPException(status_code=400, detail="Manifest file is too large (max 15 MB).")

    try:
        parsed_output = parse_tool2_output(output_raw)
        parsed_manifest = parse_tool2_manifest(manifest_raw)
    except FbaBoxContentsTool2CompareError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    output_upcs = sorted({row.identifier for row in parsed_output.rows})
    amz_ids = sorted({row.sku_id for row in parsed_manifest.skus})
    repo = CatalogOldSkusRepository(db)
    try:
        catalog_rows = repo.lookup_by_upcs_and_old_skus(output_upcs, amz_ids)
    except Exception as exc:
        logger.error("Old SKUs lookup failed for NFA and SMW compare: %s", exc, exc_info=True)
        raise HTTPException(
            status_code=500,
            detail="Failed to look up Old SKUs catalog mappings.",
        ) from exc

    try:
        result = generate_tool2_manifest_compare(
            output_raw,
            manifest_raw,
            catalog_rows,
            output_filename=output_file.filename,
        )
    except FbaBoxContentsTool2CompareError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return Response(
        content=result.file_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={
            **_response_headers(result.filename, result),
            "X-Fba-Remapped-Count": str(result.remapped_count),
            "X-Fba-Added-Count": str(result.added_count),
            "X-Fba-Added-Qty": str(result.added_qty),
            "X-Fba-Removed-Count": str(result.removed_count),
            "X-Fba-Removed-Qty": str(result.removed_qty),
            "X-Fba-Last-Box": str(result.last_box),
            "X-Fba-Zero-Corrected-Count": str(result.zero_corrected_count),
        },
    )


@router.post("/fba-box-contents/generate-obz", response_model=None)
@limiter.limit(RateLimits.FILE_UPLOAD)
@handle_api_errors("generate FBA Box Contents OBZ workbook")
async def generate_fba_box_contents_obz_file(
    request: Request,
    file: UploadFile = File(...),
    current_user=Depends(get_fba_box_contents_user),
):
    """OBZ Tool — Oboz packing slip by carton into Box Number, UPC, Qty."""
    _ = current_user
    _validate_upload(file)

    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")
    if len(raw) > _MAX_BYTES:
        raise HTTPException(status_code=400, detail="File is too large (max 15 MB).")

    try:
        result = generate_fba_box_contents_obz(
            raw, file.filename or OBZ_DEFAULT_OUTPUT_FILENAME
        )
    except FbaBoxContentsObzError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    safe_name = sanitize_obz_download_filename(result.shipment_id)
    return Response(
        content=result.file_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers=_response_headers(safe_name, result),
    )


@router.post("/fba-box-contents/generate-obz2", response_model=None)
@limiter.limit(RateLimits.FILE_UPLOAD)
@handle_api_errors("generate FBA Box Contents OBZ #2 workbook")
async def generate_fba_box_contents_obz2_file(
    request: Request,
    file: UploadFile = File(...),
    current_user=Depends(get_fba_box_contents_user),
):
    """OBZ Tool #2 — Oboz Shipment Pack List by Carton into Box Contents + Dimension."""
    _ = current_user
    _validate_upload(file)

    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")
    if len(raw) > _MAX_BYTES:
        raise HTTPException(status_code=400, detail="File is too large (max 15 MB).")

    try:
        result = generate_fba_box_contents_obz2(
            raw, file.filename or OBZ2_DEFAULT_OUTPUT_FILENAME
        )
    except FbaBoxContentsObz2Error as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    safe_name = sanitize_obz2_download_filename(result.shipment_id)
    return Response(
        content=result.file_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers=_response_headers(safe_name, result),
    )


@router.post("/fba-box-contents/generate-obz2-carton-numbers", response_model=None)
@limiter.limit(RateLimits.FILE_UPLOAD)
@handle_api_errors("generate OBZ #2 Carton Numbers workbook")
async def generate_obz2_carton_numbers_file(
    request: Request,
    files: list[UploadFile] = File(..., description="Oboz pack lists (.xls/.xlsx) or .zip archives"),
    current_user=Depends(get_fba_box_contents_user),
):
    """OBZ Tool #2 — pack lists into a Carton Numbers workbook (one sheet per shipment)."""
    _ = current_user
    if not files:
        raise HTTPException(status_code=400, detail="No files were uploaded.")
    if len(files) > CARTON_NUMBERS_MAX_FILES:
        raise HTTPException(
            status_code=400,
            detail=f"Upload at most {CARTON_NUMBERS_MAX_FILES} files at a time.",
        )

    uploads: list[tuple[str, bytes]] = []
    for file in files:
        name = file.filename or "upload"
        limit = CARTON_NUMBERS_MAX_ARCHIVE_BYTES if name.lower().endswith(".zip") else _MAX_BYTES
        if file.size is not None and file.size > limit:
            raise HTTPException(
                status_code=400,
                detail=f'"{name}" is too large (max {limit // (1024 * 1024)} MB).',
            )
        raw = await file.read()
        if not raw and not name.startswith("~$"):
            raise HTTPException(status_code=400, detail=f'"{name}" is empty.')
        if len(raw) > limit:
            raise HTTPException(
                status_code=400,
                detail=f'"{name}" is too large (max {limit // (1024 * 1024)} MB).',
            )
        uploads.append((name, raw))

    try:
        result = generate_obz2_carton_numbers(uploads)
    except FbaCartonNumbersError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return Response(
        content=result.file_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={
            "Content-Disposition": f'attachment; filename="{result.filename}"',
            "X-Fba-Filename": result.filename,
            "X-Fba-Box-Count": str(result.box_count),
            "X-Fba-Shipment-Count": str(result.shipment_count),
            "X-Fba-Skipped-Count": str(result.skipped_count),
            "X-Fba-Shipment-Summary": _carton_numbers_summary(result.shipments),
        },
    )


@router.post("/fba-box-contents/stamp-obz2-carton-numbers", response_model=None)
@limiter.limit(RateLimits.FILE_UPLOAD)
@handle_api_errors("stamp OBZ #2 Carton Numbers onto box labels")
async def stamp_obz2_carton_numbers_on_labels(
    request: Request,
    carton_file: UploadFile = File(..., description="Carton Numbers.xlsx"),
    labels_file: UploadFile = File(..., description="Amazon LTL box labels.pdf"),
    current_user=Depends(get_fba_box_contents_user),
):
    """OBZ Tool #2 — stamp Carton#: SSCC onto each Amazon box label page by B number."""
    _ = current_user

    carton_name = carton_file.filename or "Carton Numbers.xlsx"
    labels_name = labels_file.filename or "labels.pdf"

    if carton_file.size is not None and carton_file.size > STAMP_MAX_EXCEL_BYTES:
        raise HTTPException(
            status_code=400,
            detail=f'"{carton_name}" is too large (max {STAMP_MAX_EXCEL_BYTES // (1024 * 1024)} MB).',
        )
    if labels_file.size is not None and labels_file.size > STAMP_MAX_PDF_BYTES:
        raise HTTPException(
            status_code=400,
            detail=f'"{labels_name}" is too large (max {STAMP_MAX_PDF_BYTES // (1024 * 1024)} MB).',
        )

    carton_raw = await carton_file.read()
    if not carton_raw:
        raise HTTPException(status_code=400, detail=f'"{carton_name}" is empty.')
    if len(carton_raw) > STAMP_MAX_EXCEL_BYTES:
        raise HTTPException(
            status_code=400,
            detail=f'"{carton_name}" is too large (max {STAMP_MAX_EXCEL_BYTES // (1024 * 1024)} MB).',
        )

    labels_raw = await labels_file.read()
    if not labels_raw:
        raise HTTPException(status_code=400, detail=f'"{labels_name}" is empty.')
    if len(labels_raw) > STAMP_MAX_PDF_BYTES:
        raise HTTPException(
            status_code=400,
            detail=f'"{labels_name}" is too large (max {STAMP_MAX_PDF_BYTES // (1024 * 1024)} MB).',
        )

    try:
        result = stamp_carton_numbers_on_labels(
            carton_name,
            carton_raw,
            labels_name,
            labels_raw,
        )
    except FbaBoxContentsObz2StampCartonsError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return Response(
        content=result.pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="{result.filename}"',
            "X-Fba-Filename": result.filename,
            "X-Fba-Box-Count": str(result.box_count),
            "X-Fba-Stamped-Count": str(result.stamped_count),
            "X-Fba-Shipment-Id": result.shipment_id,
        },
    )


def _ascii_header(value: str) -> str:
    cleaned = value.encode("ascii", "replace").decode("ascii")
    return cleaned.replace('"', "'").replace("\r", " ").replace("\n", " ")


def _header_list_item(value: str) -> str:
    return _ascii_header(value).replace(",", " ").replace(":", " ").strip()


@router.post("/fba-box-contents/stamp-obz2-carton-numbers-batch", response_model=None)
@limiter.limit(RateLimits.FILE_UPLOAD)
@handle_api_errors("stamp OBZ #2 Carton Numbers onto box labels (batch)")
async def stamp_obz2_carton_numbers_on_labels_batch(
    request: Request,
    files: list[UploadFile] = File(
        ..., description="Carton Numbers .xlsx + box label .pdf files, loose or in .zip archives"
    ),
    current_user=Depends(get_fba_box_contents_user),
):
    """Stamp every box label PDF from the Carton Numbers tab named for its shipment."""
    _ = current_user
    if not files:
        raise HTTPException(status_code=400, detail="No files were uploaded.")
    if len(files) > STAMP_MAX_BATCH_FILES:
        raise HTTPException(
            status_code=400,
            detail=f"Upload at most {STAMP_MAX_BATCH_FILES} files at a time.",
        )

    uploads: list[tuple[str, bytes]] = []
    for file in files:
        name = file.filename or "upload"
        lower = name.lower()
        if lower.endswith(".zip"):
            limit = STAMP_MAX_ARCHIVE_BYTES
        elif lower.endswith(".pdf"):
            limit = STAMP_MAX_PDF_BYTES
        else:
            limit = STAMP_MAX_EXCEL_BYTES
        if file.size is not None and file.size > limit:
            raise HTTPException(
                status_code=400,
                detail=f'"{name}" is too large (max {limit // (1024 * 1024)} MB).',
            )
        raw = await file.read()
        if len(raw) > limit:
            raise HTTPException(
                status_code=400,
                detail=f'"{name}" is too large (max {limit // (1024 * 1024)} MB).',
            )
        uploads.append((name, raw))

    try:
        result = stamp_carton_numbers_batch(uploads)
    except FbaBoxContentsObz2StampCartonsError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    filename = _ascii_header(result.filename)
    summary = ",".join(
        f"{_header_list_item(item.shipment_id)}:{item.stamped_count}" for item in result.files
    )
    return Response(
        content=result.file_bytes,
        media_type=result.media_type,
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "X-Fba-Filename": filename,
            "X-Fba-Shipment-Count": str(len(result.files)),
            "X-Fba-Box-Count": str(result.box_count),
            "X-Fba-Stamped-Count": str(result.stamped_count),
            "X-Fba-Shipment-Summary": summary,
            "X-Fba-Unmatched-Sheets": ",".join(
                _header_list_item(sheet) for sheet in result.unmatched_sheets
            ),
        },
    )


@router.post("/fba-box-contents/compare-obz2", response_model=None)
@limiter.limit(RateLimits.FILE_UPLOAD)
@handle_api_errors("compare OBZ #2 pack list to manifest")
async def compare_obz2_pack_list_to_manifest(
    request: Request,
    pack_list_file: UploadFile = File(..., description="Oboz Shipment Pack List by Carton"),
    manifest_file: UploadFile = File(..., description="Amazon Seller Central manifest.xlsx"),
    current_user=Depends(get_fba_box_contents_user),
    db: Client = Depends(get_supabase),
):
    """OBZ Tool #2 — compare the pack list to the manifest and download the corrected workbook."""
    _ = current_user
    _validate_upload(pack_list_file)
    _validate_upload(manifest_file)

    pack_list_raw = await pack_list_file.read()
    if not pack_list_raw:
        raise HTTPException(status_code=400, detail="Pack list file is empty.")
    if len(pack_list_raw) > _MAX_BYTES:
        raise HTTPException(status_code=400, detail="Pack list file is too large (max 15 MB).")

    manifest_raw = await manifest_file.read()
    if not manifest_raw:
        raise HTTPException(status_code=400, detail="Manifest file is empty.")
    if len(manifest_raw) > _MAX_BYTES:
        raise HTTPException(status_code=400, detail="Manifest file is too large (max 15 MB).")

    try:
        parsed_pack_list = parse_obz2_pack_list(pack_list_raw)
        parsed_manifest = parse_obz2_manifest(manifest_raw)
    except FbaBoxContentsObz2CompareError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    pack_list_upcs = sorted({row.upc for row in parsed_pack_list.rows})
    amz_ids = sorted({row.sku_id for row in parsed_manifest.skus})
    repo = CatalogOldSkusRepository(db)
    try:
        catalog_rows = repo.lookup_by_upcs_and_old_skus(pack_list_upcs, amz_ids)
    except Exception as exc:
        logger.error("Old SKUs lookup failed for OBZ #2 compare: %s", exc, exc_info=True)
        raise HTTPException(
            status_code=500,
            detail="Failed to look up Old SKUs catalog mappings.",
        ) from exc

    try:
        result = generate_obz2_manifest_compare(pack_list_raw, manifest_raw, catalog_rows)
    except FbaBoxContentsObz2CompareError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return Response(
        content=result.file_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={
            **_response_headers(result.filename, result),
            "X-Fba-Remapped-Count": str(result.remapped_count),
            "X-Fba-Added-Count": str(result.added_count),
            "X-Fba-Added-Qty": str(result.added_qty),
            "X-Fba-Removed-Count": str(result.removed_count),
            "X-Fba-Removed-Qty": str(result.removed_qty),
            "X-Fba-Last-Box": str(result.last_box),
        },
    )


@router.post("/fba-box-contents/generate-dnk", response_model=None)
@limiter.limit(RateLimits.FILE_UPLOAD)
@handle_api_errors("generate FBA Box Contents DNK workbook")
async def generate_fba_box_contents_dnk_file(
    request: Request,
    file: UploadFile = File(...),
    current_user=Depends(get_fba_box_contents_user),
):
    """DNK Tool — DNK Carton Contents List into Contents + Dimensions."""
    _ = current_user
    _validate_upload(file)

    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")
    if len(raw) > _MAX_BYTES:
        raise HTTPException(status_code=400, detail="File is too large (max 15 MB).")

    try:
        result = generate_fba_box_contents_dnk(
            raw, file.filename or DNK_DEFAULT_OUTPUT_FILENAME
        )
    except FbaBoxContentsDnkError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    safe_name = sanitize_dnk_download_filename(result.shipment_id)
    return Response(
        content=result.file_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers=_response_headers(safe_name, result),
    )


@router.post("/fba-box-contents/compare-dnk", response_model=None)
@limiter.limit(RateLimits.FILE_UPLOAD)
@handle_api_errors("compare DNK Box Contents to manifest")
async def compare_dnk_box_contents_to_manifest(
    request: Request,
    box_contents_file: UploadFile = File(..., description="DNK Box Contents.xlsx"),
    manifest_file: UploadFile = File(..., description="Amazon Seller Central manifest.xlsx"),
    current_user=Depends(get_fba_box_contents_user),
    db: Client = Depends(get_supabase),
):
    """DNK Tool — compare Box Contents to the manifest and download a corrected workbook."""
    _ = current_user
    _validate_upload(box_contents_file)
    _validate_upload(manifest_file)

    box_raw = await box_contents_file.read()
    if not box_raw:
        raise HTTPException(status_code=400, detail="Box Contents file is empty.")
    if len(box_raw) > _MAX_BYTES:
        raise HTTPException(status_code=400, detail="Box Contents file is too large (max 15 MB).")

    manifest_raw = await manifest_file.read()
    if not manifest_raw:
        raise HTTPException(status_code=400, detail="Manifest file is empty.")
    if len(manifest_raw) > _MAX_BYTES:
        raise HTTPException(status_code=400, detail="Manifest file is too large (max 15 MB).")

    try:
        parsed_box = parse_dnk_box_contents(
            box_raw, filename=box_contents_file.filename
        )
        parsed_manifest = parse_manifest(manifest_raw)
    except FbaBoxContentsDnkCompareError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    output_upcs = sorted({row.identifier for row in parsed_box.rows})
    amz_ids = sorted({row.sku_id for row in parsed_manifest.skus})
    repo = CatalogOldSkusRepository(db)
    try:
        catalog_rows = repo.lookup_by_upcs_and_old_skus(output_upcs, amz_ids)
    except Exception as exc:
        logger.error("Old SKUs lookup failed for DNK compare: %s", exc, exc_info=True)
        raise HTTPException(
            status_code=500,
            detail="Failed to look up Old SKUs catalog mappings.",
        ) from exc

    try:
        result = generate_dnk_box_contents_compare(
            box_raw,
            manifest_raw,
            catalog_rows,
            box_contents_filename=box_contents_file.filename,
            manifest_filename=manifest_file.filename,
        )
    except FbaBoxContentsDnkCompareError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    safe_name = sanitize_dnk_compare_download_filename(result.shipment_id)
    return Response(
        content=result.file_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={
            **_response_headers(safe_name, result),
            "X-Fba-Remapped-Count": str(result.remapped_count),
            "X-Fba-Added-Count": str(result.added_count),
            "X-Fba-Added-Qty": str(result.added_qty),
            "X-Fba-Removed-Count": str(result.removed_count),
            "X-Fba-Removed-Qty": str(result.removed_qty),
            "X-Fba-Last-Box": str(result.last_box),
        },
    )
