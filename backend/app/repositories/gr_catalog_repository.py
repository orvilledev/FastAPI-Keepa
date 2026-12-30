"""Data access for gr_catalog."""
from __future__ import annotations

import logging
from collections import Counter
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any, Dict, List, Optional, Tuple

from postgrest.types import ReturnMethod
from supabase import Client

logger = logging.getLogger(__name__)

_TABLE = "gr_catalog"
_MIGRATION_HINT = (
    "Run backend/database/migrations/create_gr_catalog.sql "
    "in the Supabase SQL Editor."
)
_DETAIL_COLS = ("style", "color", "size")
_SEARCH_COLS = ("external_id", "upc_code", "vendor", "name")
_UPSERT_CHUNK_SIZE = 2000
_READ_PAGE_SIZE = 1000


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _build_or_filter(search: Optional[str], columns: Tuple[str, ...]) -> Optional[str]:
    if not search or not search.strip():
        return None
    term = " ".join(search.strip().replace(",", " ").split())
    if not term:
        return None
    escaped = term.replace("\\", "\\\\").replace('"', '\\"')
    escaped = escaped.replace("%", "\\%").replace("_", "\\_")
    pattern = f'"%{escaped}%"'
    return ",".join(f"{col}.ilike.{pattern}" for col in columns)


def _apply_search(query, search: Optional[str], columns: Tuple[str, ...]):
    search_filter = _build_or_filter(search, columns)
    if search_filter:
        query.params = query.params.add("or", f"({search_filter})")
    return query


def _is_missing_table(exc: Exception) -> bool:
    message = str(exc).lower()
    return _TABLE in message and (
        "does not exist" in message
        or "relation" in message
        or "schema cache" in message
        or "pgrst205" in message
        or "could not find the table" in message
    )


def _raise_persist_error(exc: Exception, chunk_size: int) -> None:
    message = str(exc).lower()
    if _is_missing_table(exc):
        raise ValueError(f"The {_TABLE} table is missing. {_MIGRATION_HINT}") from exc
    if "row-level security" in message or "permission denied" in message:
        raise ValueError(
            f"Import was blocked by database permissions on {_TABLE}. "
            "Confirm the API uses the Supabase service role key and apply "
            f"create_gr_catalog.sql. {_MIGRATION_HINT}"
        ) from exc
    raise ValueError(f"Failed to save {chunk_size} row(s) to {_TABLE}: {exc}") from exc


def _price_to_float(value: Any) -> float:
    if isinstance(value, Decimal):
        return float(value)
    if isinstance(value, (int, float)):
        return float(value)
    return float(Decimal(str(value)))


def _upc_variants(upc: str) -> List[str]:
    """The UPC as scanned, plus the forms that differ only by leading zeros."""
    scan = (upc or "").strip()
    if not scan:
        return []
    variants = [scan]
    bare = scan.lstrip("0")
    if scan.isdigit() and bare:
        variants += [bare, bare.zfill(12), bare.zfill(13), bare.zfill(14)]
    return list(dict.fromkeys(variants))


class GrCatalogRepository:
    def __init__(self, db: Client):
        self.db = db

    def list_records(
        self,
        limit: int = 50,
        offset: int = 0,
        search: Optional[str] = None,
    ) -> Tuple[List[dict], int]:
        limit = max(1, min(limit, 200))
        offset = max(0, offset)
        query = self.db.table(_TABLE).select("*", count="exact")
        query = _apply_search(query, search, _SEARCH_COLS)
        response = (
            query.order("external_id")
            .range(offset, offset + limit - 1)
            .execute()
        )
        return list(response.data or []), int(response.count or 0)

    def find_by_upc(self, upc: str) -> List[dict]:
        """Rows whose UPC matches the scan. An exact match wins over a zero-padded one."""
        variants = _upc_variants(upc)
        if not variants:
            return []
        try:
            response = (
                self.db.table(_TABLE)
                .select("*")
                .in_("upc_code", variants)
                .order("external_id")
                .limit(20)
                .execute()
            )
        except Exception as exc:
            if _is_missing_table(exc):
                raise ValueError(f"The {_TABLE} table is missing. {_MIGRATION_HINT}") from exc
            raise
        rows = list(response.data or [])
        exact = [row for row in rows if row.get("upc_code") == variants[0]]
        return exact or rows

    def has_label_detail_columns(self) -> bool:
        """False until add_gr_catalog_label_details.sql has been run."""
        try:
            self.db.table(_TABLE).select(",".join(_DETAIL_COLS)).limit(1).execute()
            return True
        except Exception as exc:
            message = str(exc).lower()
            if "42703" in message or "pgrst204" in message:
                return False
            if _is_missing_table(exc):
                raise ValueError(f"The {_TABLE} table is missing. {_MIGRATION_HINT}") from exc
            raise

    def _upc_by_external_id(self) -> Dict[str, str]:
        """UPC of every saved row, keyed by External ID."""
        found: Dict[str, str] = {}
        offset = 0
        while True:
            response = (
                self.db.table(_TABLE)
                .select("external_id,upc_code")
                .order("external_id")
                .range(offset, offset + _READ_PAGE_SIZE - 1)
                .execute()
            )
            page = list(response.data or [])
            if not page:
                return found
            for row in page:
                found[row["external_id"]] = row.get("upc_code") or ""
            offset += len(page)

    def _delete_all_rows(self) -> None:
        try:
            self.db.table(_TABLE).delete(
                returning=ReturnMethod.minimal,
            ).neq("external_id", "").execute()
        except Exception as exc:
            logger.error("gr_catalog delete failed: %s", exc, exc_info=True)
            _raise_persist_error(exc, 0)

    def list_all_records(self) -> List[dict]:
        """Every catalog row, ordered by External ID."""
        rows: List[dict] = []
        offset = 0
        try:
            while True:
                response = (
                    self.db.table(_TABLE)
                    .select("*")
                    .order("external_id")
                    .range(offset, offset + _READ_PAGE_SIZE - 1)
                    .execute()
                )
                page = list(response.data or [])
                if not page:
                    return rows
                rows.extend(page)
                offset += len(page)
        except Exception as exc:
            if _is_missing_table(exc):
                raise ValueError(f"The {_TABLE} table is missing. {_MIGRATION_HINT}") from exc
            raise

    def count_records(self) -> int:
        try:
            response = self.db.table(_TABLE).select("id", count="exact").limit(1).execute()
        except Exception as exc:
            if _is_missing_table(exc):
                raise ValueError(f"The {_TABLE} table is missing. {_MIGRATION_HINT}") from exc
            raise
        return int(response.count or 0)

    def delete_all(self) -> int:
        """Remove every GRS Catalog row. Returns how many rows were present."""
        total = self.count_records()
        self._delete_all_rows()
        return total

    def upsert_all(self, rows: List[Dict[str, Any]]) -> Dict[str, Any]:
        """Add new rows and update the ones whose External ID is already saved.

        Rows that are not in the upload are left alone. External IDs must be unique
        within ``rows``.
        """
        save_details = self.has_label_detail_columns()
        now = _now_iso()
        prepared: List[Dict[str, Any]] = []
        for row in rows:
            record = {
                "external_id": (row.get("external_id") or "").strip(),
                "upc_code": (row.get("upc_code") or "").strip(),
                "vendor": (row.get("vendor") or "").strip(),
                "name": (row.get("name") or "").strip(),
                "price": _price_to_float(row.get("price") or 0),
                "updated_at": now,
            }
            if save_details:
                for col in _DETAIL_COLS:
                    record[col] = (row.get(col) or "").strip()
            prepared.append(record)

        upcs = self._upc_by_external_id()
        updated = sum(1 for record in prepared if record["external_id"] in upcs)

        for i in range(0, len(prepared), _UPSERT_CHUNK_SIZE):
            chunk = prepared[i : i + _UPSERT_CHUNK_SIZE]
            try:
                self.db.table(_TABLE).upsert(
                    chunk,
                    on_conflict="external_id",
                    returning=ReturnMethod.minimal,
                ).execute()
            except Exception as exc:
                logger.error("gr_catalog upsert failed: %s", exc, exc_info=True)
                _raise_persist_error(exc, len(chunk))

        # A UPC on two External IDs cannot be scanned, so the upload reports it.
        upcs.update({record["external_id"]: record["upc_code"] for record in prepared})
        counts = Counter(upcs.values())
        shared = sorted({r["upc_code"] for r in prepared if counts[r["upc_code"]] > 1})

        return {
            "imported": len(prepared),
            "added": len(prepared) - updated,
            "updated": updated,
            "shared_upcs": shared,
            "label_details_saved": save_details,
        }
