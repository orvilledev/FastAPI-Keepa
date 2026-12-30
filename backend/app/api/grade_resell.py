"""Grade & Resell SKUs: resolve a scanned UPC to label fields from the GRS Catalog."""
import logging

from fastapi import APIRouter, Depends, HTTPException, Query
from supabase import Client

from app.database import get_supabase
from app.dependencies import get_grade_resell_user
from app.models.grade_resell import GradeResellLookupResponse
from app.repositories.gr_catalog_repository import GrCatalogRepository
from app.services.gr_label_details import extract_label_details
from app.utils.error_handler import handle_api_errors

logger = logging.getLogger(__name__)

router = APIRouter()


@router.get("/grade-resell/lookup", response_model=GradeResellLookupResponse)
@handle_api_errors("look up Grade & Resell SKU")
def lookup_grade_resell_sku(
    upc: str = Query(..., min_length=1, max_length=64),
    current_user: dict = Depends(get_grade_resell_user),
    db: Client = Depends(get_supabase),
):
    """Label fields for one UPC. Refuses to guess when the catalog is unclear."""
    _ = current_user
    scan = upc.strip()
    try:
        rows = GrCatalogRepository(db).find_by_upc(scan)
    except ValueError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc

    if not rows:
        raise HTTPException(status_code=404, detail=f"UPC {scan} is not in the GRS Catalog.")
    if len(rows) > 1:
        ids = ", ".join(str(row.get("external_id") or "") for row in rows[:5])
        raise HTTPException(
            status_code=409,
            detail=(
                f"UPC {scan} is on more than one GRS Catalog row ({ids}). "
                "Correct the workbook, use Delete all catalog, then upload all your GRS files again."
            ),
        )

    row = rows[0]
    details = extract_label_details(
        style=row.get("style"),
        color=row.get("color"),
        size=row.get("size"),
        name=row.get("name"),
    )
    if not details["style"]:
        raise HTTPException(
            status_code=409,
            detail=(
                f"UPC {scan} is in the GRS Catalog without its style, color, and size. "
                "Upload the GRS workbook again under Import GRS Catalog."
            ),
        )

    return GradeResellLookupResponse(
        upc=row.get("upc_code") or scan,
        external_id=row.get("external_id") or "",
        vendor=row.get("vendor") or "",
        price=float(row.get("price") or 0),
        **details,
    )
