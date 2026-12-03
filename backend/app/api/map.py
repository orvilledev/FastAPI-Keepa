"""MAP (Minimum Advertised Price) management API endpoints."""
from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from typing import List, Optional
from decimal import Decimal
from datetime import datetime, timezone
import csv
import io
from app.dependencies import get_current_user, get_keepa_access_user
from app.models.map import (
    DEFAULT_MAP_VENDOR_TYPE,
    MAPDeleteByUPCsBody,
    MAPDeleteByUPCsResponse,
    MAPResponse,
)
from app.database import get_supabase
from app.repositories.map_repository import MAPRepository, _validate_vendor_type
from app.repositories.upc_repository import UPCRepository
from app.utils.catalog_update_notifications import notify_map_catalog_updated
from app.utils.error_handler import handle_api_errors
from supabase import Client
import logging
from collections import Counter

logger = logging.getLogger(__name__)

router = APIRouter()


def _parse_map_entry(map_entry: dict) -> Optional[dict]:
    """Validate one MAP dict from client; returns {upc, map_price, vendor_type} or None."""
    if not isinstance(map_entry, dict):
        return None
    upc = map_entry.get("upc", "").strip() if map_entry.get("upc") else ""
    map_price = map_entry.get("map_price")
    raw_vendor = map_entry.get("vendor_type")
    if raw_vendor is None or (isinstance(raw_vendor, str) and not raw_vendor.strip()):
        return None
    if not upc:
        return None
    try:
        price = Decimal(str(map_price))
        if price < 0:
            return None
        v = _validate_vendor_type(str(raw_vendor))
        return {"upc": upc, "map_price": price, "vendor_type": v}
    except HTTPException:
        return None
    except (ValueError, TypeError):
        return None


@router.post("/map/check-duplicates", response_model=dict)
@handle_api_errors("check MAP duplicates")
def check_map_duplicates(
    maps: List[dict],
    current_user: dict = Depends(get_keepa_access_user),
    db: Client = Depends(get_supabase),
):
    """
    Check which MAP entries already exist (same UPC + vendor_type).

    Each item must include upc, map_price, and vendor_type (vendor code).
    """
    if not maps:
        raise HTTPException(status_code=400, detail="No MAP entries provided")

    valid_maps = []
    invalid_count = 0

    for map_entry in maps:
        parsed = _parse_map_entry(map_entry)
        if not parsed:
            invalid_count += 1
            continue
        valid_maps.append(parsed)

    if not valid_maps:
        raise HTTPException(
            status_code=400,
            detail="No valid MAP entries provided. Each entry needs upc, map_price, and vendor_type (vendor code).",
        )

    map_repo = MAPRepository(db)
    duplicate_descriptors = map_repo.check_duplicates(valid_maps)

    return {
        "duplicate_upcs": duplicate_descriptors,
        "duplicate_count": len(duplicate_descriptors),
        "total_entries": len(valid_maps),
        "invalid": invalid_count,
    }


@router.post("/map/check-missing-managed-upcs", response_model=dict)
@handle_api_errors("check MAP UPCs missing from Manage UPCs")
def check_missing_managed_upcs(
    maps: List[dict],
    current_user: dict = Depends(get_keepa_access_user),
    db: Client = Depends(get_supabase),
):
    """
    Check which MAP UPCs are not present in Manage UPCs for the same vendor.

    MAP vendor_type is matched to Manage UPCs category. Each item needs upc and
    vendor_type (map_price optional for this check).
    """
    if not maps:
        raise HTTPException(status_code=400, detail="No MAP entries provided")

    pairs = []
    invalid_count = 0
    for map_entry in maps:
        if not isinstance(map_entry, dict):
            invalid_count += 1
            continue
        upc = map_entry.get("upc", "").strip() if map_entry.get("upc") else ""
        raw_vendor = map_entry.get("vendor_type")
        if not upc or raw_vendor is None or (isinstance(raw_vendor, str) and not str(raw_vendor).strip()):
            invalid_count += 1
            continue
        try:
            vendor = _validate_vendor_type(str(raw_vendor))
        except HTTPException:
            invalid_count += 1
            continue
        pairs.append({"upc": upc, "category": vendor})

    if not pairs:
        raise HTTPException(
            status_code=400,
            detail="No valid MAP entries provided. Each entry needs upc and vendor_type (vendor code).",
        )

    upc_repo = UPCRepository(db)
    missing = upc_repo.find_missing_upcs(pairs)
    # Expose as vendor_type so the MAP UI can stay consistent with MAP terminology
    missing_out = [{"upc": m["upc"], "vendor_type": m["category"]} for m in missing]

    return {
        "missing": missing_out,
        "missing_count": len(missing_out),
        "total_entries": len(pairs),
        "invalid": invalid_count,
    }


@router.post("/map", response_model=dict, status_code=201)
@handle_api_errors("add MAP entries")
def add_maps(
    maps: List[dict],
    replace_duplicates: bool = False,
    current_user: dict = Depends(get_keepa_access_user),
    db: Client = Depends(get_supabase),
):
    """
    Add MAP entries. Each dict must have upc, map_price, and vendor_type (vendor code).
    """
    if not maps:
        raise HTTPException(status_code=400, detail="No MAP entries provided")

    valid_maps = []
    invalid_count = 0

    for map_entry in maps:
        parsed = _parse_map_entry(map_entry)
        if not parsed:
            invalid_count += 1
            continue
        valid_maps.append({"upc": parsed["upc"], "map_price": parsed["map_price"], "vendor_type": parsed["vendor_type"]})

    if not valid_maps:
        raise HTTPException(
            status_code=400,
            detail="No valid MAP entries provided. Each entry needs upc, map_price, and vendor_type (vendor code).",
        )

    map_repo = MAPRepository(db)

    # Snapshot per-vendor counts and intended write set before mutating.
    vendors_in_request = sorted({m["vendor_type"] for m in valid_maps})
    previous_by_vendor = {
        vendor: map_repo.get_map_count(vendor_type=vendor) for vendor in vendors_in_request
    }
    duplicate_descriptors = map_repo.check_duplicates(valid_maps)
    existing_keys = set()
    for descriptor in duplicate_descriptors:
        # Format from repository: "UPC (vendor)"
        text = str(descriptor)
        if " (" in text and text.endswith(")"):
            upc_part, vendor_part = text.rsplit(" (", 1)
            existing_keys.add((upc_part.strip(), vendor_part[:-1].strip().lower()))

    intended_new_by_vendor: Counter = Counter()
    intended_replace_by_vendor: Counter = Counter()
    seen_keys = set()
    for entry in valid_maps:
        key = (entry["upc"], entry["vendor_type"])
        if key in seen_keys:
            continue
        seen_keys.add(key)
        vendor = entry["vendor_type"]
        if key in existing_keys:
            if replace_duplicates:
                intended_replace_by_vendor[vendor] += 1
        else:
            intended_new_by_vendor[vendor] += 1

    result = map_repo.add_maps_bulk(valid_maps, replace_duplicates=replace_duplicates)

    total_rejected = result.get("rejected", 0)
    total_added = result.get("added", 0)

    if total_added > 0 or (replace_duplicates and sum(intended_replace_by_vendor.values()) > 0):
        for vendor in vendors_in_request:
            previous_count = previous_by_vendor.get(vendor, 0)
            new_count = map_repo.get_map_count(vendor_type=vendor)
            added = max(0, new_count - previous_count)
            # Prefer measured net adds; fall back to pre-write intent if count lag.
            if added == 0 and intended_new_by_vendor.get(vendor, 0) > 0 and not replace_duplicates:
                added = intended_new_by_vendor[vendor]
            replaced = intended_replace_by_vendor.get(vendor, 0) if replace_duplicates else 0
            if added > 0 or replaced > 0 or new_count != previous_count:
                notify_map_catalog_updated(
                    db,
                    current_user,
                    vendor=vendor,
                    previous_count=previous_count,
                    new_count=new_count,
                    added=added,
                    replaced=replaced,
                )

    if replace_duplicates:
        logger.info(f"Added/updated {total_added} MAP entries (with replacement), {result['invalid']} invalid")
        response = {
            "message": "MAP entries processed successfully",
            "added": total_added,
            "rejected": 0,
            "replaced": total_rejected if total_rejected > 0 else 0,
            "invalid": invalid_count + result["invalid"],
            "errors": result.get("errors"),
        }
    else:
        logger.info(f"Added {total_added} MAP entries, rejected {total_rejected} duplicates, {result['invalid']} invalid")
        response = {
            "message": "MAP entries processed successfully"
            if total_rejected == 0
            else f"MAP entries processed with {total_rejected} duplicate(s) rejected",
            "added": total_added,
            "rejected": total_rejected,
            "invalid": invalid_count + result["invalid"],
            "errors": result.get("errors"),
        }

        if result.get("duplicate_upcs"):
            response["duplicate_upcs"] = result["duplicate_upcs"]

    return response


@router.post("/map/delete-by-upcs", response_model=MAPDeleteByUPCsResponse)
@handle_api_errors("delete MAP entries by UPC list")
def delete_maps_by_upcs(
    body: MAPDeleteByUPCsBody,
    current_user: dict = Depends(get_keepa_access_user),
    db: Client = Depends(get_supabase),
):
    """
    Delete all MAP rows for each given UPC (every vendor_type row for that UPC).
    UPC list is deduplicated; unknown UPCs are reported in upcs_not_found.
    """
    if not body.upcs:
        raise HTTPException(status_code=400, detail="No UPCs provided")
    if len(body.upcs) > 10000:
        raise HTTPException(status_code=400, detail="At most 10000 UPCs per request")

    map_repo = MAPRepository(db)

    cleaned: list[str] = []
    seen: set[str] = set()
    for raw in body.upcs:
        u = str(raw or "").strip()
        if not u or u in seen:
            continue
        seen.add(u)
        cleaned.append(u)

    removed_by_vendor: Counter = Counter()
    previous_by_vendor: dict[str, int] = {}
    if cleaned:
        try:
            batch_size = 500
            for i in range(0, len(cleaned), batch_size):
                chunk = cleaned[i : i + batch_size]
                existing = (
                    db.table("map_prices")
                    .select("vendor_type")
                    .in_("upc", chunk)
                    .execute()
                )
                for row in existing.data or []:
                    vendor = (row.get("vendor_type") or "").strip().lower()
                    if vendor:
                        removed_by_vendor[vendor] += 1
            for vendor in removed_by_vendor:
                previous_by_vendor[vendor] = map_repo.get_map_count(vendor_type=vendor)
        except Exception:
            logger.warning("Could not snapshot MAP rows before delete-by-UPCs", exc_info=True)

    result = map_repo.delete_maps_by_upcs(body.upcs)

    for vendor, removed in removed_by_vendor.items():
        if removed <= 0:
            continue
        previous_count = previous_by_vendor.get(vendor, removed)
        notify_map_catalog_updated(
            db,
            current_user,
            vendor=vendor,
            previous_count=previous_count,
            new_count=max(0, previous_count - removed),
            removed=removed,
        )

    return MAPDeleteByUPCsResponse(**result)


@router.get("/map", response_model=List[MAPResponse])
@handle_api_errors("list MAP entries")
def list_maps(
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase),
    limit: int = 100,
    offset: int = 0,
    search: str = None,
    vendor_type: Optional[str] = Query(None, description="Filter by vendor code"),
):
    """List MAP entries with optional UPC search and vendor filter."""
    map_repo = MAPRepository(db)
    maps = map_repo.list_maps(limit=limit, offset=offset, search_upc=search, vendor_type=vendor_type)
    return [MAPResponse(**map_entry) for map_entry in maps]


@router.get("/map/count", response_model=dict)
@handle_api_errors("get MAP count")
def get_map_count(
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase),
    search: str = None,
    vendor_type: Optional[str] = Query(None, description="Count only this vendor"),
):
    """Get MAP count with optional UPC search and vendor filter."""
    map_repo = MAPRepository(db)
    if search or (vendor_type and vendor_type.strip()):
        count = map_repo.search_maps_count(search_upc=search, vendor_type=vendor_type)
    else:
        count = map_repo.get_map_count()
    return {"count": count}


@router.get("/map/vendors", response_model=dict)
@handle_api_errors("list MAP vendors")
def list_map_vendors(
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase),
):
    """Distinct vendor_type values currently present in MAP data (plus defaults for UI)."""
    map_repo = MAPRepository(db)
    found = map_repo.list_distinct_vendor_types()
    merged = sorted(set(found) | {"dnk", "clk", "obz"})
    return {"vendors": merged}


def _parse_vendor_types_csv(vendor_types: Optional[str]) -> Optional[List[str]]:
    """Parse comma-separated vendor codes; None/empty means all vendors."""
    if vendor_types is None or not str(vendor_types).strip():
        return None
    parts = [p.strip() for p in str(vendor_types).split(",") if p.strip()]
    if not parts:
        return None
    return [_validate_vendor_type(p) for p in parts]


def _map_export_filename(vendors: Optional[List[str]]) -> str:
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d")
    if not vendors:
        return f"map_all_vendors_{stamp}.csv"
    if len(vendors) == 1:
        return f"map_{vendors[0]}_{stamp}.csv"
    joined = "_".join(vendors[:6])
    if len(vendors) > 6:
        joined += f"_plus{len(vendors) - 6}"
    return f"map_{joined}_{stamp}.csv"


@router.get("/map/export")
@handle_api_errors("export MAP entries")
def export_maps(
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase),
    vendor_types: Optional[str] = Query(
        None,
        description="Comma-separated vendor codes. Omit for all vendors.",
    ),
):
    """
    Download MAP entries as CSV for all vendors or a selected subset.

    Format matches upload: UPC,PRICE,VENDOR (no header) for round-trip re-import.
    """
    parsed = _parse_vendor_types_csv(vendor_types)
    map_repo = MAPRepository(db)
    rows = map_repo.get_all_maps_for_export(vendor_types=parsed)

    buf = io.StringIO()
    writer = csv.writer(buf)
    for row in rows:
        price = row.get("map_price")
        try:
            price_str = f"{float(price):.2f}" if price is not None else ""
        except (TypeError, ValueError):
            price_str = str(price) if price is not None else ""
        writer.writerow([row["upc"], price_str, row["vendor_type"]])

    csv_bytes = buf.getvalue().encode("utf-8")
    filename = _map_export_filename(parsed)
    return StreamingResponse(
        io.BytesIO(csv_bytes),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/map/{upc}", response_model=MAPResponse)
@handle_api_errors("get MAP by UPC")
def get_map_by_upc(
    upc: str,
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase),
    vendor_type: str = Query(DEFAULT_MAP_VENDOR_TYPE, description="Vendor code"),
):
    """Get MAP entry by UPC and vendor type."""
    map_repo = MAPRepository(db)
    map_entry = map_repo.get_map_by_upc(upc, vendor_type=vendor_type)
    return MAPResponse(**map_entry)


@router.delete("/map/{upc}", response_model=dict)
@handle_api_errors("delete MAP entry")
def delete_map(
    upc: str,
    current_user: dict = Depends(get_keepa_access_user),
    db: Client = Depends(get_supabase),
    vendor_type: str = Query(DEFAULT_MAP_VENDOR_TYPE, description="Vendor code"),
):
    """Delete a MAP entry for UPC + vendor."""
    map_repo = MAPRepository(db)
    vendor = _validate_vendor_type(vendor_type)
    previous_count = map_repo.get_map_count(vendor_type=vendor)
    map_repo.delete_map(upc, vendor_type=vendor)
    notify_map_catalog_updated(
        db,
        current_user,
        vendor=vendor,
        previous_count=previous_count,
        new_count=max(0, previous_count - 1),
        removed=1,
    )
    return {"message": f"MAP entry for UPC {upc} ({vendor}) deleted successfully"}


@router.delete("/map", response_model=dict)
@handle_api_errors("delete MAP entries")
def delete_all_maps(
    current_user: dict = Depends(get_keepa_access_user),
    db: Client = Depends(get_supabase),
    vendor_type: Optional[str] = Query(
        None,
        description="If set, delete only this vendor's MAP rows. If omitted, delete all MAP rows.",
    ),
):
    """Delete all MAP entries, or only those for the given vendor."""
    map_repo = MAPRepository(db)
    vendor = _validate_vendor_type(vendor_type) if vendor_type and vendor_type.strip() else None
    if vendor:
        previous_count = map_repo.get_map_count(vendor_type=vendor)
        map_repo.delete_all_maps(vendor_type=vendor)
        if previous_count > 0:
            notify_map_catalog_updated(
                db,
                current_user,
                vendor=vendor,
                previous_count=previous_count,
                new_count=0,
                removed=previous_count,
            )
        return {"message": f"All MAP entries for vendor {vendor} deleted successfully"}

    previous_count = map_repo.get_map_count()
    map_repo.delete_all_maps(vendor_type=None)
    if previous_count > 0:
        notify_map_catalog_updated(
            db,
            current_user,
            vendor=None,
            previous_count=previous_count,
            new_count=0,
            removed=previous_count,
        )
    return {"message": "All MAP entries deleted successfully"}
