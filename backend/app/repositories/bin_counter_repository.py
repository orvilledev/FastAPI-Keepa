"""Data access for Bin Counter sessions."""
from __future__ import annotations

import logging
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

from supabase import Client

logger = logging.getLogger(__name__)

_SESSIONS = "bin_counter_sessions"
_LINES = "bin_counter_lines"
_BINS = "bin_counter_bins"
_MIGRATION_HINT = (
    "Run backend/database/migrations/create_bin_counter_sessions.sql "
    "in the Supabase SQL Editor."
)
_INSERT_CHUNK = 400


def _is_missing_table(exc: Exception) -> bool:
    message = str(exc).lower()
    return (
        "does not exist" in message
        or "schema cache" in message
        or "pgrst205" in message
        or "could not find the table" in message
    )


def _raise_persist_error(exc: Exception) -> None:
    message = str(exc).lower()
    if _is_missing_table(exc) or any(
        name in message for name in (_SESSIONS, _LINES, _BINS, "relation")
    ):
        if _is_missing_table(exc) or any(name in message for name in (_SESSIONS, _LINES, _BINS)):
            raise ValueError(f"The Bin Counter tables are missing. {_MIGRATION_HINT}") from exc
    if "row-level security" in message or "permission denied" in message:
        raise ValueError(
            "Saving was blocked by database permissions. "
            f"Confirm the API uses the Supabase service role key. {_MIGRATION_HINT}"
        ) from exc
    raise ValueError(f"Failed to save the Bin Counter session: {exc}") from exc


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def compute_progress_status(bin_count: int, bins_completed: int, any_counts: bool) -> str:
    if bin_count > 0 and bins_completed >= bin_count:
        return "Complete"
    if bins_completed > 0 or any_counts:
        return "In Progress"
    return "Not Started"


class BinCounterRepository:
    def __init__(self, db: Client):
        self.db = db

    def list_sessions(
        self,
        *,
        archived: bool = False,
        limit: int = 50,
        offset: int = 0,
        search: str = "",
        progress_status: str = "",
        sort_by: str = "updated_at",
        sort_dir: str = "desc",
    ) -> Tuple[List[dict], int]:
        allowed_sort = {
            "updated_at",
            "created_at",
            "source_filename",
            "progress_status",
            "bins_completed",
        }
        order_col = sort_by if sort_by in allowed_sort else "updated_at"
        descending = (sort_dir or "desc").lower() != "asc"
        try:
            query = self.db.table(_SESSIONS).select("*", count="exact")
            if archived:
                query = query.not_.is_("archived_at", "null")
            else:
                query = query.is_("archived_at", "null")
            term = (search or "").strip()
            if term:
                query = query.ilike("source_filename", f"%{term}%")
            status = (progress_status or "").strip()
            if status in {"Not Started", "In Progress", "Complete"}:
                query = query.eq("progress_status", status)
            response = (
                query.order(order_col, desc=descending)
                .range(offset, offset + max(limit, 1) - 1)
                .execute()
            )
        except Exception as exc:
            if _is_missing_table(exc):
                raise ValueError(f"The Bin Counter tables are missing. {_MIGRATION_HINT}") from exc
            _raise_persist_error(exc)
        rows = list(response.data or [])
        total = int(getattr(response, "count", None) or len(rows))
        return rows, total

    def get_session(self, session_id: str) -> Optional[dict]:
        try:
            response = (
                self.db.table(_SESSIONS).select("*").eq("id", session_id).limit(1).execute()
            )
        except Exception as exc:
            if _is_missing_table(exc):
                raise ValueError(f"The Bin Counter tables are missing. {_MIGRATION_HINT}") from exc
            _raise_persist_error(exc)
        rows = response.data or []
        return rows[0] if rows else None

    def list_lines(self, session_id: str, bin_number: Optional[str] = None) -> List[dict]:
        try:
            query = self.db.table(_LINES).select("*").eq("session_id", session_id)
            if bin_number:
                query = query.eq("bin_number", bin_number)
            response = query.order("line_number").execute()
        except Exception as exc:
            _raise_persist_error(exc)
        return list(response.data or [])

    def list_bins(self, session_id: str) -> List[dict]:
        try:
            response = (
                self.db.table(_BINS)
                .select("*")
                .eq("session_id", session_id)
                .order("bin_number")
                .execute()
            )
        except Exception as exc:
            _raise_persist_error(exc)
        return list(response.data or [])

    def _insert_lines(self, session_id: str, lines: List[Dict[str, Any]]) -> None:
        for start in range(0, len(lines), _INSERT_CHUNK):
            chunk = []
            for offset, line in enumerate(lines[start : start + _INSERT_CHUNK]):
                chunk.append(
                    {
                        "session_id": session_id,
                        "line_number": int(line.get("line_number") or (start + offset + 1)),
                        "item": line.get("item") or "",
                        "upc": line.get("upc") or "",
                        "bin_number": line.get("bin_number") or "",
                        "pick_zone": line.get("pick_zone") or "",
                        "location": line.get("location") or "",
                        "expected_qty": int(line.get("expected_qty") or 0),
                        "counted_qty": int(line.get("counted_qty") or 0),
                        "is_unexpected": bool(line.get("is_unexpected") or False),
                    }
                )
            try:
                self.db.table(_LINES).insert(chunk).execute()
            except Exception as exc:
                _raise_persist_error(exc)

    def _insert_bins(self, session_id: str, bins: List[str]) -> None:
        if not bins:
            return
        rows = [{"session_id": session_id, "bin_number": bin_number, "completed": False} for bin_number in bins]
        for start in range(0, len(rows), _INSERT_CHUNK):
            try:
                self.db.table(_BINS).insert(rows[start : start + _INSERT_CHUNK]).execute()
            except Exception as exc:
                _raise_persist_error(exc)

    def create_session(
        self,
        *,
        source_filename: str,
        line_count: int,
        bin_count: int,
        created_by: str,
        created_by_email: str,
        created_by_name: str,
        default_location: str,
        lines: List[Dict[str, Any]],
        bins: List[str],
        employee: str = "",
        department: str = "Admin",
        memo: str = "",
        external_id: str = "",
    ) -> dict:
        payload = {
            "source_filename": source_filename,
            "line_count": line_count,
            "bin_count": bin_count,
            "bins_completed": 0,
            "progress_status": "Not Started",
            "employee": employee or "",
            "department": department or "Admin",
            "memo": memo or "",
            "external_id": external_id or "",
            "default_location": default_location or "FULFILLMENT CENTER",
            "created_by": created_by or None,
            "created_by_email": created_by_email or "",
            "created_by_name": created_by_name or "",
            "updated_at": _now_iso(),
        }
        try:
            response = self.db.table(_SESSIONS).insert(payload).execute()
        except Exception as exc:
            _raise_persist_error(exc)
        rows = response.data or []
        if not rows:
            raise ValueError("The Bin Counter session was not saved.")
        session = rows[0]
        session_id = str(session["id"])
        try:
            self._insert_lines(session_id, lines)
            self._insert_bins(session_id, bins)
        except Exception:
            try:
                self.db.table(_SESSIONS).delete().eq("id", session_id).execute()
            except Exception:
                logger.exception("Failed to roll back Bin Counter session %s", session_id)
            raise
        return session

    def update_meta(self, session_id: str, fields: Dict[str, Any]) -> dict:
        allowed = {
            "employee",
            "department",
            "memo",
            "external_id",
            "default_location",
        }
        payload = {key: fields[key] for key in allowed if key in fields}
        payload["updated_at"] = _now_iso()
        try:
            response = (
                self.db.table(_SESSIONS).update(payload).eq("id", session_id).execute()
            )
        except Exception as exc:
            _raise_persist_error(exc)
        rows = response.data or []
        if not rows:
            raise ValueError("Session not found.")
        return rows[0]

    def set_session_name(self, session_id: str, name: str) -> dict:
        cleaned = (name or "").strip()
        if not cleaned:
            raise ValueError("Name is required.")
        if len(cleaned) > 200:
            raise ValueError("Name must be 200 characters or fewer.")
        try:
            response = (
                self.db.table(_SESSIONS)
                .update({"source_filename": cleaned, "updated_at": _now_iso()})
                .eq("id", session_id)
                .execute()
            )
        except Exception as exc:
            _raise_persist_error(exc)
        rows = response.data or []
        if not rows:
            raise ValueError("Session not found.")
        return rows[0]

    def set_line_counted(self, line_id: str, counted_qty: int) -> dict:
        qty = max(0, int(counted_qty))
        try:
            response = (
                self.db.table(_LINES)
                .update({"counted_qty": qty})
                .eq("id", line_id)
                .execute()
            )
        except Exception as exc:
            _raise_persist_error(exc)
        rows = response.data or []
        if not rows:
            raise ValueError("Line not found.")
        return rows[0]

    def increment_line_counted(self, line_id: str, amount: int = 1) -> dict:
        line = self.get_line(line_id)
        if not line:
            raise ValueError("Line not found.")
        return self.set_line_counted(line_id, int(line.get("counted_qty") or 0) + amount)

    def get_line(self, line_id: str) -> Optional[dict]:
        try:
            response = self.db.table(_LINES).select("*").eq("id", line_id).limit(1).execute()
        except Exception as exc:
            _raise_persist_error(exc)
        rows = response.data or []
        return rows[0] if rows else None

    def find_line_in_bin(self, session_id: str, bin_number: str, scan: str) -> Optional[dict]:
        needle = (scan or "").strip().lower()
        if not needle:
            return None
        lines = self.list_lines(session_id, bin_number=bin_number)
        for line in lines:
            upc = str(line.get("upc") or "").strip().lower()
            item = str(line.get("item") or "").strip().lower()
            if upc == needle or item == needle:
                return line
        return None

    def add_unexpected_line(
        self,
        session_id: str,
        *,
        bin_number: str,
        scan: str,
        pick_zone: str = "",
        location: str = "",
    ) -> dict:
        existing = self.list_lines(session_id)
        next_number = max((int(row.get("line_number") or 0) for row in existing), default=0) + 1
        payload = {
            "session_id": session_id,
            "line_number": next_number,
            "item": scan,
            "upc": scan,
            "bin_number": bin_number,
            "pick_zone": pick_zone or "",
            "location": location or "",
            "expected_qty": 0,
            "counted_qty": 1,
            "is_unexpected": True,
        }
        try:
            response = self.db.table(_LINES).insert(payload).execute()
            self.db.table(_SESSIONS).update(
                {"line_count": len(existing) + 1, "updated_at": _now_iso()}
            ).eq("id", session_id).execute()
        except Exception as exc:
            _raise_persist_error(exc)
        rows = response.data or []
        if not rows:
            raise ValueError("Could not add unexpected item.")
        return rows[0]

    def set_bin_completed(
        self,
        session_id: str,
        bin_number: str,
        *,
        completed: bool,
        user_id: Optional[str] = None,
    ) -> dict:
        payload: Dict[str, Any] = {
            "completed": completed,
            "completed_at": _now_iso() if completed else None,
            "completed_by": user_id if completed else None,
        }
        try:
            response = (
                self.db.table(_BINS)
                .update(payload)
                .eq("session_id", session_id)
                .eq("bin_number", bin_number)
                .execute()
            )
        except Exception as exc:
            _raise_persist_error(exc)
        rows = response.data or []
        if not rows:
            raise ValueError(f'Bin "{bin_number}" was not found in this session.')
        self.refresh_progress(session_id)
        return rows[0]

    def refresh_progress(self, session_id: str) -> dict:
        session = self.get_session(session_id)
        if not session:
            raise ValueError("Session not found.")
        bins = self.list_bins(session_id)
        bins_completed = sum(1 for row in bins if row.get("completed"))
        bin_count = int(session.get("bin_count") or len(bins) or 0)
        any_counts = False
        try:
            response = (
                self.db.table(_LINES)
                .select("id")
                .eq("session_id", session_id)
                .gt("counted_qty", 0)
                .limit(1)
                .execute()
            )
            any_counts = bool(response.data)
        except Exception as exc:
            _raise_persist_error(exc)
        status = compute_progress_status(bin_count, bins_completed, any_counts)
        try:
            response = (
                self.db.table(_SESSIONS)
                .update(
                    {
                        "bins_completed": bins_completed,
                        "progress_status": status,
                        "updated_at": _now_iso(),
                    }
                )
                .eq("id", session_id)
                .execute()
            )
        except Exception as exc:
            _raise_persist_error(exc)
        rows = response.data or []
        return rows[0] if rows else session

    def touch_session(self, session_id: str) -> None:
        try:
            self.db.table(_SESSIONS).update({"updated_at": _now_iso()}).eq("id", session_id).execute()
        except Exception as exc:
            _raise_persist_error(exc)

    def archive_session(self, session_id: str, user_id: str) -> dict:
        try:
            response = (
                self.db.table(_SESSIONS)
                .update(
                    {
                        "archived_at": _now_iso(),
                        "archived_by": user_id or None,
                        "updated_at": _now_iso(),
                    }
                )
                .eq("id", session_id)
                .execute()
            )
        except Exception as exc:
            _raise_persist_error(exc)
        rows = response.data or []
        if not rows:
            raise ValueError("Session not found.")
        return rows[0]

    def unarchive_session(self, session_id: str) -> dict:
        try:
            response = (
                self.db.table(_SESSIONS)
                .update(
                    {
                        "archived_at": None,
                        "archived_by": None,
                        "updated_at": _now_iso(),
                    }
                )
                .eq("id", session_id)
                .execute()
            )
        except Exception as exc:
            _raise_persist_error(exc)
        rows = response.data or []
        if not rows:
            raise ValueError("Session not found.")
        return rows[0]

    def delete_session(self, session_id: str) -> None:
        """Permanently delete a session. Lines/bins cascade via FK."""
        try:
            self.db.table(_SESSIONS).delete().eq("id", session_id).execute()
        except Exception as exc:
            _raise_persist_error(exc)
        if self.get_session(session_id):
            raise ValueError("Session could not be deleted.")
