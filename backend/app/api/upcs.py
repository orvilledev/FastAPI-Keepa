"""UPC management API endpoints."""
from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from typing import Dict, List, Optional
from app.dependencies import get_current_user, get_keepa_access_user
from app.models.upc import (
    UPCResponse,
    UPCsCreateRequest,
    UPCsDeleteByUPCsBody,
    UPCsDeleteByUPCsResponse,
)
from app.database import get_supabase
from app.repositories.upc_repository import UPCRepository
from app.utils.catalog_update_notifications import notify_upc_catalog_updated
from app.utils.error_handler import handle_api_errors
from app.utils.vendor_code import validate_vendor_code
from supabase import Client
from openpyxl import Workbook
from openpyxl.styles import Font
import io
import logging
from datetime import datetime, timezone

logger = logging.getLogger(__name__)

router = APIRouter()


def _parse_optional_category(category: Optional[str]) -> Optional[str]:
    """Validate category query param when provided."""
    if category is None or not str(category).strip():
        return None
    return validate_vendor_code(category, default=None)


def _parse_categories_csv(categories: Optional[str]) -> Optional[List[str]]:
    """Parse comma-separated vendor codes; None/empty means all vendors."""
    if categories is None or not str(categories).strip():
        return None
    parts = [p.strip() for p in str(categories).split(",") if p.strip()]
    if not parts:
        return None
    parsed: List[str] = []
    seen = set()
    for part in parts:
        code = validate_vendor_code(part, default=None)
        if code in seen:
            continue
        seen.add(code)
        parsed.append(code)
    return parsed


def _upc_export_filename(categories: Optional[List[str]]) -> str:
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d")
    if not categories:
        return f"upcs_all_vendors_{stamp}.xlsx"
    if len(categories) == 1:
        return f"upcs_{categories[0]}_{stamp}.xlsx"
    joined = "_".join(categories[:6])
    if len(categories) > 6:
        joined += f"_plus{len(categories) - 6}"
    return f"upcs_{joined}_{stamp}.xlsx"


_UPC_HEADER = "UPC"
_UPC_NUMBER_FORMAT = "0"
_UPC_COLUMN_WIDTH = 18
_EXCEL_SAFE_INT_DIGITS = 15


def _upc_excel_value(upc: object) -> object:
    """Store digit-only UPCs as Excel numbers; keep other values as text."""
    text = str(upc or "").strip()
    if text.isdigit() and 0 < len(text) <= _EXCEL_SAFE_INT_DIGITS:
        return int(text)
    return text


def _vendor_sheet_title(category: str) -> str:
    raw = (category or "UPCs").strip() or "UPCs"
    if raw.lower() == "upcs":
        return "UPCs"
    return raw.upper()[:31]


def _export_sheet_categories(
    rows: List[dict],
    categories: Optional[List[str]],
) -> List[str]:
    if categories:
        return list(categories)
    found: List[str] = []
    seen = set()
    for row in rows:
        cat = (row.get("category") or "").strip().lower()
        if not cat or cat in seen:
            continue
        seen.add(cat)
        found.append(cat)
    found.sort()
    return found or ["UPCs"]


def _write_upc_sheet(ws, upcs: List[str]) -> None:
    ws.append([_UPC_HEADER])
    header_cell = ws["A1"]
    header_cell.font = Font(bold=True)
    for upc in upcs:
        value = _upc_excel_value(upc)
        ws.append([value])
        cell = ws.cell(ws.max_row, 1)
        if isinstance(value, int):
            cell.number_format = _UPC_NUMBER_FORMAT
        else:
            cell.number_format = "@"
            cell.value = str(value)
    ws.column_dimensions["A"].width = _UPC_COLUMN_WIDTH
    ws.freeze_panes = "A2"
    ws.auto_filter.ref = f"A1:A{max(ws.max_row, 1)}"


def _write_upc_export_workbook(
    rows: List[dict],
    *,
    categories: Optional[List[str]] = None,
) -> bytes:
    """
    Build an .xlsx workbook with one tab per vendor.

    Each sheet has a UPC header. Digit-only codes are written as Excel numbers
    with format 0 so the full value stays visible.
    """
    grouped: Dict[str, List[str]] = {}
    for row in rows:
        upc = str(row.get("upc") or "").strip()
        if not upc:
            continue
        cat = (row.get("category") or "").strip().lower() or "dnk"
        grouped.setdefault(cat, []).append(upc)

    sheet_categories = _export_sheet_categories(rows, categories)
    wb = Workbook()
    used_titles = set()

    for index, category in enumerate(sheet_categories):
        title = _vendor_sheet_title(category)
        base = title
        suffix = 2
        while title in used_titles:
            tail = f" {suffix}"
            title = (base[: 31 - len(tail)] + tail).strip()
            suffix += 1
        used_titles.add(title)

        ws = wb.active if index == 0 else wb.create_sheet()
        ws.title = title
        upcs = sorted(grouped.get(category, []))
        _write_upc_sheet(ws, upcs)

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


@router.post("/upcs", response_model=dict, status_code=201)
@handle_api_errors("add UPCs")
def add_upcs(
    request: UPCsCreateRequest,
    current_user: dict = Depends(get_keepa_access_user),
    db: Client = Depends(get_supabase)
):
    """
    Add UPCs to the database for daily scheduler processing (MSW Overwatch access or admin).

    Accepts a list of UPC strings and a category (vendor code, e.g. dnk, clk, or custom).
    Duplicate UPCs (both within the request and in the database) are rejected with error messages.
    Uses bulk operations for fast processing of large UPC lists.
    """
    upcs = request.upcs
    category = request.category

    if not upcs:
        raise HTTPException(status_code=400, detail="No UPCs provided")

    logger.info(f"Adding {len(upcs)} UPCs with category: {category}")
    
    # Clean and validate UPCs
    valid_upcs = []
    invalid_upcs = []
    
    for upc in upcs:
        upc_clean = upc.strip()
        if upc_clean:
            if upc_clean.isdigit() and len(upc_clean) >= 8:
                valid_upcs.append(upc_clean)
            else:
                invalid_upcs.append(upc_clean)
    
    if not valid_upcs:
        raise HTTPException(status_code=400, detail="No valid UPCs provided")
    
    # Deduplicate within the request
    seen_in_request = set()
    request_duplicates = []
    unique_valid_upcs = []
    
    for upc in valid_upcs:
        if upc in seen_in_request:
            request_duplicates.append(upc)
        else:
            seen_in_request.add(upc)
            unique_valid_upcs.append(upc)
    
    # Bulk insert using repository
    upc_repo = UPCRepository(db)
    previous_count = upc_repo.get_upc_count(category=category)
    result = upc_repo.bulk_add_upcs(unique_valid_upcs, category=category)
    
    added_count = result["added"]
    db_duplicates = result["duplicates"]
    bulk_errors = result["errors"]
    
    all_duplicates = request_duplicates + db_duplicates
    total_duplicates = len(all_duplicates)
    
    errors = []
    for upc in request_duplicates:
        errors.append(f"UPC {upc}: Duplicate entry in the same request")
    for upc in db_duplicates:
        errors.append(f"UPC {upc}: Already exists in the database")
    errors.extend(bulk_errors)

    if total_duplicates > 0 or invalid_upcs:
        logger.warning(
            f"UPC processing completed with issues: {added_count} added, "
            f"{total_duplicates} duplicates ({len(request_duplicates)} in request, {len(db_duplicates)} in database), "
            f"{len(invalid_upcs)} invalid"
        )
    else:
        logger.info(f"Successfully added {added_count} UPCs")

    if added_count > 0:
        new_count = previous_count + added_count
        notify_upc_catalog_updated(
            db,
            current_user,
            vendor=category,
            previous_count=previous_count,
            new_count=new_count,
            added=added_count,
        )
    
    response = {
        "message": "UPCs processed successfully" if total_duplicates == 0 else f"UPCs processed with {total_duplicates} duplicate(s) rejected",
        "added": added_count,
        "duplicates_rejected": total_duplicates,
        "invalid": len(invalid_upcs),
        "errors": errors if errors else None,
        "invalid_upcs": invalid_upcs if invalid_upcs else None
    }
    
    if all_duplicates:
        response["duplicate_upcs"] = all_duplicates
    
    if total_duplicates > 0:
        error_message = f"Duplicate UPC entries detected: {total_duplicates} duplicate(s) rejected. "
        if len(request_duplicates) > 0:
            error_message += f"{len(request_duplicates)} duplicate(s) found in the same request. "
        if len(db_duplicates) > 0:
            error_message += f"{len(db_duplicates)} duplicate(s) already exist in the database."
        response["error_message"] = error_message.strip()
    
    return response


@router.get("/upcs/categories", response_model=dict)
@handle_api_errors("list UPC categories")
def list_upc_categories(
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase),
):
    """Distinct category codes currently present in the UPC catalog (plus defaults for UI)."""
    upc_repo = UPCRepository(db)
    found = upc_repo.list_distinct_categories()
    merged = sorted(set(found) | {"dnk", "clk"})
    return {"categories": merged}


@router.get("/upcs/export")
@handle_api_errors("export UPCs")
def export_upcs(
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase),
    categories: Optional[str] = Query(
        None,
        description="Comma-separated vendor category codes. Omit for all vendors.",
    ),
):
    """
    Download UPCs as Excel (.xlsx) for all vendors or a selected subset.

    The workbook has one tab per vendor. Each tab has a UPC header, and UPC
    cells are stored as Excel numbers.
    """
    parsed = _parse_categories_csv(categories)
    upc_repo = UPCRepository(db)
    rows = upc_repo.get_all_upcs_for_export(categories=parsed)

    xlsx_bytes = _write_upc_export_workbook(rows, categories=parsed)
    filename = _upc_export_filename(parsed)
    return StreamingResponse(
        io.BytesIO(xlsx_bytes),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/upcs", response_model=List[UPCResponse])
@handle_api_errors("list UPCs")
def list_upcs(
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase),
    limit: int = Query(100, ge=1, le=1000),
    offset: int = Query(0, ge=0),
    category: Optional[str] = Query(None, description="Filter by vendor category code"),
    search: Optional[str] = Query(None, description="Search UPCs by partial code match"),
):
    """List UPCs in the database, optionally filtered by category and UPC search."""
    category = _parse_optional_category(category)
    search = (search or "").strip() or None
    
    try:
        upc_repo = UPCRepository(db)
        upcs = upc_repo.list_upcs(limit=limit, offset=offset, category=category, search=search)
        
        # Convert to response models, handling validation errors gracefully
        if not upcs:
            return []
        
        result = []
        for upc in upcs:
            try:
                result.append(UPCResponse(**upc))
            except Exception as e:
                logger.warning(f"Error converting UPC {upc.get('id', 'unknown')} to response model: {e}")
                logger.debug(f"UPC data: {upc}")
                # Skip invalid UPCs rather than failing the entire request
                continue
        
        return result
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error listing UPCs: {e}", exc_info=True)
        raise HTTPException(
            status_code=500,
            detail=f"Error processing UPC data: {str(e)}"
        )


@router.get("/upcs/count", response_model=dict)
@handle_api_errors("get UPC count")
def get_upc_count(
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase),
    category: Optional[str] = Query(None, description="Filter by vendor category code"),
    search: Optional[str] = Query(None, description="Search UPCs by partial code match"),
):
    """Get total count of UPCs in the database, optionally filtered by category and search."""
    category = _parse_optional_category(category)
    search = (search or "").strip() or None
    
    upc_repo = UPCRepository(db)
    count = upc_repo.get_upc_count(category=category, search=search)
    return {"count": count}


@router.post("/upcs/delete-by-upcs", response_model=UPCsDeleteByUPCsResponse)
@handle_api_errors("delete UPCs by list")
def delete_upcs_by_list(
    body: UPCsDeleteByUPCsBody,
    current_user: dict = Depends(get_keepa_access_user),
    db: Client = Depends(get_supabase),
):
    """
    Delete listed UPCs for one vendor category in one request.

    Emits a single Manage UPCs catalog notification for the whole batch
    (instead of one notification per UPC).
    """
    if not body.upcs:
        raise HTTPException(status_code=400, detail="No UPCs provided")
    if len(body.upcs) > 10000:
        raise HTTPException(status_code=400, detail="At most 10000 UPCs per request")

    category = body.category
    upc_repo = UPCRepository(db)
    previous_count = upc_repo.get_upc_count(category=category)
    result = upc_repo.delete_upcs_by_list(body.upcs, category=category)
    deleted = int(result["deleted"] or 0)
    if deleted > 0:
        notify_upc_catalog_updated(
            db,
            current_user,
            vendor=category,
            previous_count=previous_count,
            new_count=max(0, previous_count - deleted),
            removed=deleted,
        )
    return UPCsDeleteByUPCsResponse(**result)


@router.delete("/upcs/{upc}", response_model=dict)
@handle_api_errors("delete UPC")
def delete_upc(
    upc: str,
    category: Optional[str] = Query(None, description="Filter by category: 'dnk' or 'clk'"),
    current_user: dict = Depends(get_keepa_access_user),
    db: Client = Depends(get_supabase)
):
    """Delete a UPC, optionally filtered by category (MSW Overwatch access or admin)."""
    category = _parse_optional_category(category)
    
    upc_repo = UPCRepository(db)
    affected_vendors: list[str] = []
    try:
        lookup_q = db.table("upcs").select("category").eq("upc", upc)
        if category:
            lookup_q = lookup_q.eq("category", category)
        lookup = lookup_q.execute()
        for row in lookup.data or []:
            code = (row.get("category") or "").strip().lower()
            if code and code not in affected_vendors:
                affected_vendors.append(code)
    except Exception:
        if category:
            affected_vendors = [category]

    before_by_vendor = {
        vendor: upc_repo.get_upc_count(category=vendor) for vendor in affected_vendors
    }
    upc_repo.delete_upc(upc, category=category)
    for vendor in affected_vendors:
        previous_count = before_by_vendor.get(vendor, 0)
        notify_upc_catalog_updated(
            db,
            current_user,
            vendor=vendor,
            previous_count=previous_count,
            new_count=max(0, previous_count - 1),
            removed=1,
        )
    return {"message": f"UPC {upc} deleted successfully"}


@router.delete("/upcs", response_model=dict)
@handle_api_errors("delete all UPCs")
def delete_all_upcs(
    category: Optional[str] = Query(None, description="Filter by category: 'dnk' or 'clk'"),
    current_user: dict = Depends(get_keepa_access_user),
    db: Client = Depends(get_supabase)
):
    """Delete all UPCs, optionally filtered by category (MSW Overwatch access or admin)."""
    category = _parse_optional_category(category)
    
    upc_repo = UPCRepository(db)
    previous_count = upc_repo.get_upc_count(category=category)
    upc_repo.delete_all_upcs(category=category)
    if previous_count > 0:
        notify_upc_catalog_updated(
            db,
            current_user,
            vendor=category,
            previous_count=previous_count,
            new_count=0,
            removed=previous_count,
        )
    category_msg = f" for category {category}" if category else ""
    return {"message": f"All UPCs{category_msg} deleted successfully"}
