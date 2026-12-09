"""Data access for purchase_price_catalog."""
from __future__ import annotations

import logging
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any, Dict, List, Optional, Sequence, Tuple

from postgrest.types import ReturnMethod
from supabase import Client

logger = logging.getLogger(__name__)

_TABLE = "purchase_price_catalog"
_MIGRATION_HINT = (
    "Run backend/database/migrations/create_purchase_price_catalog.sql "
    "in the Supabase SQL Editor."
)
_SEARCH_COLS = ("item",)
# Parallel chunk inserts — ~184k rows need larger chunks than Old SKUs.
_INSERT_CHUNK_SIZE = 2000
_INSERT_WORKERS = 6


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


def _raise_persist_error(exc: Exception, chunk_size: int) -> None:
    message = str(exc).lower()
    missing_table = _TABLE in message and (
        "does not exist" in message
        or "relation" in message
        or "schema cache" in message
        or "pgrst205" in message
        or "could not find the table" in message
    )
    if missing_table:
        raise ValueError(f"The {_TABLE} table is missing. {_MIGRATION_HINT}") from exc
    if "row-level security" in message or "permission denied" in message:
        raise ValueError(
            f"Import was blocked by database permissions on {_TABLE}. "
            "Confirm the API uses the Supabase service role key and apply "
            f"create_purchase_price_catalog.sql. {_MIGRATION_HINT}"
        ) from exc
    raise ValueError(f"Failed to save {chunk_size} row(s) to {_TABLE}: {exc}") from exc


def _price_to_float(value: Any) -> float:
    if isinstance(value, Decimal):
        return float(value)
    if isinstance(value, (int, float)):
        return float(value)
    return float(Decimal(str(value)))


class PurchasePriceCatalogRepository:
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
            query.order("item")
            .range(offset, offset + limit - 1)
            .execute()
        )
        return list(response.data or []), int(response.count or 0)

    def get_record(self, record_id: str) -> Optional[dict]:
        try:
            response = (
                self.db.table(_TABLE)
                .select("*")
                .eq("id", record_id)
                .limit(1)
                .execute()
            )
        except Exception as exc:
            _raise_persist_error(exc, 1)
        rows = response.data or []
        return rows[0] if rows else None

    def update_price(self, record_id: str, purchase_price: float) -> dict:
        """Update a single row's purchase_price (Purchase Price Catalog column B)."""
        payload = {
            "purchase_price": _price_to_float(purchase_price),
            "updated_at": _now_iso(),
        }
        try:
            response = (
                self.db.table(_TABLE)
                .update(payload)
                .eq("id", record_id)
                .execute()
            )
        except Exception as exc:
            logger.error(
                "purchase_price_catalog update failed for %s: %s",
                record_id,
                exc,
                exc_info=True,
            )
            _raise_persist_error(exc, 1)
        rows = response.data or []
        if not rows:
            raise ValueError("Purchase Price Catalog row not found.")
        return rows[0]

    def lookup_prices_by_items(self, items: Sequence[str]) -> Dict[str, float]:
        """Return {catalog_item: purchase_price} for the given Item keys.

        Keys are matched exactly as stored in purchase_price_catalog.item
        (Purchase Price Catalog column A → price from column B).
        """
        values = sorted({(item or "").strip() for item in items if (item or "").strip()})
        if not values:
            return {}

        found: Dict[str, float] = {}
        chunk_size = 200
        for i in range(0, len(values), chunk_size):
            chunk = values[i : i + chunk_size]
            try:
                response = (
                    self.db.table(_TABLE)
                    .select("item,purchase_price")
                    .in_("item", chunk)
                    .execute()
                )
            except Exception as exc:
                logger.error(
                    "purchase_price_catalog lookup failed: %s",
                    exc,
                    exc_info=True,
                )
                _raise_persist_error(exc, len(chunk))
            for row in response.data or []:
                item = (row.get("item") or "").strip()
                if not item:
                    continue
                try:
                    found[item] = _price_to_float(row.get("purchase_price"))
                except Exception:
                    continue
        return found

    def _insert_chunk(self, chunk: List[Dict[str, Any]]) -> int:
        try:
            self.db.table(_TABLE).insert(
                chunk,
                returning=ReturnMethod.minimal,
            ).execute()
        except Exception as exc:
            logger.error("purchase_price_catalog insert failed: %s", exc, exc_info=True)
            _raise_persist_error(exc, len(chunk))
        return len(chunk)

    def replace_all(self, rows: List[Dict[str, Any]]) -> Dict[str, int]:
        """Replace the entire Purchase Price Catalog with the uploaded file."""
        try:
            self.db.table(_TABLE).delete(
                returning=ReturnMethod.minimal,
            ).neq("item", "").execute()
        except Exception as exc:
            logger.error("purchase_price_catalog delete failed: %s", exc, exc_info=True)
            _raise_persist_error(exc, 0)

        if not rows:
            return {"imported": 0}

        now = _now_iso()
        prepared: List[Dict[str, Any]] = []
        for row in rows:
            prepared.append(
                {
                    "item": (row.get("item") or "").strip(),
                    "purchase_price": _price_to_float(row.get("purchase_price") or 0),
                    "updated_at": now,
                }
            )

        chunks = [
            prepared[i : i + _INSERT_CHUNK_SIZE]
            for i in range(0, len(prepared), _INSERT_CHUNK_SIZE)
        ]

        imported = 0
        workers = min(_INSERT_WORKERS, max(1, len(chunks)))
        with ThreadPoolExecutor(max_workers=workers) as pool:
            futures = [pool.submit(self._insert_chunk, chunk) for chunk in chunks]
            for future in as_completed(futures):
                imported += future.result()

        return {"imported": imported}
