"""Data access for Team Chat (messenger_conversations / members / messages)."""
from __future__ import annotations

import logging
from typing import Any, Dict, Iterable, List, Optional, Set
from urllib.parse import quote

import httpx
from supabase import Client

from app.config import settings

logger = logging.getLogger(__name__)

CONVERSATIONS = "messenger_conversations"
MEMBERS = "messenger_members"
MESSAGES = "messenger_messages"
REACTIONS = "messenger_message_reactions"
_TABLES = (CONVERSATIONS, MEMBERS, MESSAGES)
FILES_BUCKET = "team-chat-files"

MIGRATION_HINT = (
    "Team Chat is not set up yet (or is missing its latest update). Run "
    "backend/database/migrations/create_messenger_chat.sql, "
    "backend/database/migrations/add_messenger_channels.sql, "
    "backend/database/migrations/add_messenger_member_preferences.sql, and "
    "backend/database/migrations/add_messenger_conversation_images.sql in the Supabase SQL Editor."
)
PREFERENCES_HINT = (
    "Team Chat mute and delete options are not set up yet. Run "
    "backend/database/migrations/add_messenger_member_preferences.sql in the Supabase SQL Editor."
)
CHANNELS_HINT = (
    "Team Chat channels are not set up yet. Run "
    "backend/database/migrations/add_messenger_channels.sql in the Supabase SQL Editor."
)
REACTIONS_HINT = (
    "Message reactions are not set up yet. Run "
    "backend/database/migrations/add_messenger_message_reactions.sql in the Supabase SQL Editor."
)
PINS_HINT = (
    "Pinned messages are not set up yet. Run "
    "backend/database/migrations/add_messenger_message_pins.sql in the Supabase SQL Editor."
)
EDITS_HINT = (
    "Message editing is not set up yet. Run "
    "backend/database/migrations/add_messenger_message_edits.sql in the Supabase SQL Editor."
)
FILES_HINT = (
    "File sharing is not set up yet. Run backend/database/migrations/create_messenger_chat.sql "
    "in the Supabase SQL Editor to create the team-chat-files storage bucket."
)
IMAGES_HINT = (
    "Custom chat images are not set up yet. Run "
    "backend/database/migrations/add_messenger_conversation_images.sql in the Supabase SQL Editor."
)

_CONVERSATION_COLUMNS = (
    "id, is_group, title, direct_key, created_by, last_message_at, "
    "last_message_preview, last_message_sender_id, created_at, updated_at, "
    "kind, icon, posting_restricted, image_path"
)
_CONVERSATION_COLUMNS_NO_IMAGE = (
    "id, is_group, title, direct_key, created_by, last_message_at, "
    "last_message_preview, last_message_sender_id, created_at, updated_at, "
    "kind, icon, posting_restricted"
)
_MEMBER_COLUMNS = "conversation_id, user_id, joined_at, last_read_at, hidden_at, muted"
_MEMBER_COLUMNS_LEGACY = "conversation_id, user_id, joined_at, last_read_at"
_MESSAGE_COLUMNS = (
    "id, conversation_id, sender_id, body, created_at, deleted_at, "
    "attachment_path, attachment_name, attachment_size, attachment_type, "
    "pinned_at, pinned_by, edited_at"
)
_MESSAGE_COLUMNS_PINS = (
    "id, conversation_id, sender_id, body, created_at, deleted_at, "
    "attachment_path, attachment_name, attachment_size, attachment_type, "
    "pinned_at, pinned_by"
)
_MESSAGE_COLUMNS_LEGACY = (
    "id, conversation_id, sender_id, body, created_at, deleted_at, "
    "attachment_path, attachment_name, attachment_size, attachment_type"
)
# PostgREST URLs get long with big IN lists; chunk to stay well under limits.
_IN_CHUNK = 150
_IMAGE_COLUMN_AVAILABLE: Optional[bool] = None


class MessengerStorageError(RuntimeError):
    """A chat table could not be read or written."""

    def __init__(self, message: str, *, missing_tables: bool = False):
        super().__init__(message)
        self.missing_tables = missing_tables


class DuplicateDirectConversation(RuntimeError):
    """Another request created the same 1:1 conversation first."""


class DuplicateChannelConversation(RuntimeError):
    """Another request created a channel with the same name."""


class DuplicateAttachment(RuntimeError):
    """An uploaded file is already attached to another message."""


def _message(exc: Exception) -> str:
    return str(exc).lower()


def _is_missing_table_error(exc: Exception) -> bool:
    message = _message(exc)
    return any(table in message for table in _TABLES) and (
        "does not exist" in message
        or "schema cache" in message
        or "pgrst205" in message
        or "42p01" in message
        or "could not find the table" in message
    )


def _is_missing_channel_column_error(exc: Exception) -> bool:
    message = _message(exc)
    return any(column in message for column in ("kind", "icon", "posting_restricted")) and (
        "does not exist" in message
        or "schema cache" in message
        or "could not find" in message
        or "pgrst204" in message
    )


def _is_missing_image_column_error(exc: Exception) -> bool:
    message = _message(exc)
    return "image_path" in message and (
        "does not exist" in message
        or "schema cache" in message
        or "could not find" in message
        or "pgrst204" in message
    )


def _is_missing_preference_column_error(exc: Exception) -> bool:
    message = _message(exc)
    return any(column in message for column in ("hidden_at", "muted")) and (
        "does not exist" in message
        or "schema cache" in message
        or "could not find" in message
        or "pgrst204" in message
    )


def _is_missing_pin_column_error(exc: Exception) -> bool:
    message = _message(exc)
    return any(column in message for column in ("pinned_at", "pinned_by")) and (
        "does not exist" in message
        or "schema cache" in message
        or "could not find" in message
        or "pgrst204" in message
    )


def _is_missing_edit_column_error(exc: Exception) -> bool:
    message = _message(exc)
    return "edited_at" in message and (
        "does not exist" in message
        or "schema cache" in message
        or "could not find" in message
        or "pgrst204" in message
    )


def _is_duplicate_error(exc: Exception) -> bool:
    message = _message(exc)
    return "23505" in message or "duplicate key" in message


def _storage_error(action: str, exc: Exception) -> MessengerStorageError:
    if _is_missing_edit_column_error(exc):
        return MessengerStorageError(EDITS_HINT, missing_tables=True)
    if _is_missing_pin_column_error(exc):
        return MessengerStorageError(PINS_HINT, missing_tables=True)
    if _is_missing_preference_column_error(exc):
        return MessengerStorageError(PREFERENCES_HINT, missing_tables=True)
    if _is_missing_channel_column_error(exc):
        return MessengerStorageError(CHANNELS_HINT, missing_tables=True)
    if _is_missing_image_column_error(exc):
        return MessengerStorageError(IMAGES_HINT, missing_tables=True)
    if _is_missing_table_error(exc):
        return MessengerStorageError(MIGRATION_HINT, missing_tables=True)
    return MessengerStorageError(f"Failed to {action}: {exc}")


def _rows(response: Any) -> List[Dict[str, Any]]:
    return list(getattr(response, "data", None) or [])


def _chunks(values: Iterable[str]) -> Iterable[List[str]]:
    items = [str(v) for v in values if v]
    for start in range(0, len(items), _IN_CHUNK):
        yield items[start:start + _IN_CHUNK]


class MessengerRepository:
    def __init__(self, db: Client):
        self.db = db

    # --- People ---------------------------------------------------------------

    def list_profiles(self) -> List[Dict[str, Any]]:
        try:
            response = (
                self.db.table("profiles")
                .select("id, email, display_name, role, is_active")
                .execute()
            )
        except Exception as exc:
            logger.error("Team Chat: failed to list profiles: %s", exc)
            raise _storage_error("load people", exc) from exc
        return _rows(response)

    def online_user_ids(self, since_iso: str) -> Set[str]:
        """Users with a presence heartbeat at or after ``since_iso``. Best effort."""
        try:
            response = (
                self.db.table("user_presence_sessions")
                .select("user_id")
                .gte("last_heartbeat_at", since_iso)
                .execute()
            )
        except Exception as exc:
            logger.debug("Team Chat: presence lookup failed: %s", exc)
            return set()
        return {str(row.get("user_id")) for row in _rows(response) if row.get("user_id")}

    # --- Conversations --------------------------------------------------------

    def image_column_available(self) -> bool:
        """True when messenger_conversations.image_path exists."""
        global _IMAGE_COLUMN_AVAILABLE
        if _IMAGE_COLUMN_AVAILABLE is not None:
            return _IMAGE_COLUMN_AVAILABLE
        try:
            self.db.table(CONVERSATIONS).select("image_path").limit(1).execute()
            _IMAGE_COLUMN_AVAILABLE = True
        except Exception as exc:
            if not _is_missing_image_column_error(exc):
                raise _storage_error("check chat images", exc) from exc
            logger.warning("Team Chat: image_path column missing; using storage fallback. %s", IMAGES_HINT)
            _IMAGE_COLUMN_AVAILABLE = False
        return _IMAGE_COLUMN_AVAILABLE

    def _select_conversations(self, query_factory) -> List[Dict[str, Any]]:
        global _IMAGE_COLUMN_AVAILABLE
        if _IMAGE_COLUMN_AVAILABLE is False:
            return _rows(query_factory(_CONVERSATION_COLUMNS_NO_IMAGE).execute())
        try:
            rows = _rows(query_factory(_CONVERSATION_COLUMNS).execute())
            _IMAGE_COLUMN_AVAILABLE = True
            return rows
        except Exception as exc:
            if not _is_missing_image_column_error(exc):
                raise
            logger.warning("Team Chat: image_path column missing; using defaults. %s", IMAGES_HINT)
            _IMAGE_COLUMN_AVAILABLE = False
            return _rows(query_factory(_CONVERSATION_COLUMNS_NO_IMAGE).execute())

    def get_conversations(self, conversation_ids: Iterable[str]) -> List[Dict[str, Any]]:
        out: List[Dict[str, Any]] = []
        try:
            for chunk in _chunks(conversation_ids):
                out.extend(
                    self._select_conversations(
                        lambda columns, chunk=chunk: self.db.table(CONVERSATIONS)
                        .select(columns)
                        .in_("id", chunk)
                    )
                )
        except Exception as exc:
            logger.error("Team Chat: failed to load conversations: %s", exc)
            raise _storage_error("load conversations", exc) from exc
        return out

    def list_channels(self) -> List[Dict[str, Any]]:
        try:
            return self._select_conversations(
                lambda columns: self.db.table(CONVERSATIONS).select(columns).eq("kind", "channel")
            )
        except Exception as exc:
            logger.error("Team Chat: failed to list channels: %s", exc)
            raise _storage_error("load channels", exc) from exc

    def find_direct(self, direct_key: str) -> Optional[Dict[str, Any]]:
        try:
            rows = self._select_conversations(
                lambda columns: self.db.table(CONVERSATIONS)
                .select(columns)
                .eq("direct_key", direct_key)
                .limit(1)
            )
        except Exception as exc:
            logger.error("Team Chat: failed to look up direct conversation: %s", exc)
            raise _storage_error("load the conversation", exc) from exc
        return rows[0] if rows else None

    def create_conversation(self, row: Dict[str, Any]) -> Dict[str, Any]:
        try:
            response = self.db.table(CONVERSATIONS).insert(row).execute()
        except Exception as exc:
            if row.get("direct_key") and _is_duplicate_error(exc):
                raise DuplicateDirectConversation(str(exc)) from exc
            if row.get("kind") == "channel" and _is_duplicate_error(exc):
                raise DuplicateChannelConversation(str(exc)) from exc
            logger.error("Team Chat: failed to create conversation: %s", exc)
            raise _storage_error("create the conversation", exc) from exc
        rows = _rows(response)
        if not rows:
            raise MessengerStorageError("Failed to create the conversation: no row returned")
        return rows[0]

    def update_conversation(self, conversation_id: str, patch: Dict[str, Any]) -> None:
        try:
            self.db.table(CONVERSATIONS).update(patch).eq("id", conversation_id).execute()
        except Exception as exc:
            if "image_path" in patch and _is_missing_image_column_error(exc):
                raise MessengerStorageError(IMAGES_HINT, missing_tables=True) from exc
            logger.error("Team Chat: failed to update conversation %s: %s", conversation_id, exc)
            raise _storage_error("update the conversation", exc) from exc

    def delete_conversation(self, conversation_id: str) -> None:
        try:
            self.db.table(CONVERSATIONS).delete().eq("id", conversation_id).execute()
        except Exception as exc:
            logger.error("Team Chat: failed to delete conversation %s: %s", conversation_id, exc)
            raise _storage_error("delete the conversation", exc) from exc

    # --- Members --------------------------------------------------------------

    def _select_members(self, query_factory) -> List[Dict[str, Any]]:
        try:
            return _rows(query_factory(_MEMBER_COLUMNS).execute())
        except Exception as exc:
            if not _is_missing_preference_column_error(exc):
                raise
            logger.warning("Team Chat: mute/hide columns missing; using defaults. %s", PREFERENCES_HINT)
            return _rows(query_factory(_MEMBER_COLUMNS_LEGACY).execute())

    def memberships_for_user(self, user_id: str) -> List[Dict[str, Any]]:
        try:
            return self._select_members(
                lambda columns: self.db.table(MEMBERS).select(columns).eq("user_id", user_id)
            )
        except Exception as exc:
            logger.error("Team Chat: failed to load memberships: %s", exc)
            raise _storage_error("load your conversations", exc) from exc

    def get_membership(self, conversation_id: str, user_id: str) -> Optional[Dict[str, Any]]:
        try:
            rows = self._select_members(
                lambda columns: (
                    self.db.table(MEMBERS)
                    .select(columns)
                    .eq("conversation_id", conversation_id)
                    .eq("user_id", user_id)
                    .limit(1)
                )
            )
        except Exception as exc:
            logger.error("Team Chat: failed to check membership: %s", exc)
            raise _storage_error("load the conversation", exc) from exc
        return rows[0] if rows else None

    def members_of(self, conversation_ids: Iterable[str]) -> List[Dict[str, Any]]:
        out: List[Dict[str, Any]] = []
        try:
            for chunk in _chunks(conversation_ids):
                out.extend(
                    self._select_members(
                        lambda columns, chunk=chunk: (
                            self.db.table(MEMBERS).select(columns).in_("conversation_id", chunk)
                        )
                    )
                )
        except Exception as exc:
            logger.error("Team Chat: failed to load members: %s", exc)
            raise _storage_error("load conversation members", exc) from exc
        return out

    def add_members(self, rows: List[Dict[str, Any]]) -> None:
        if not rows:
            return
        try:
            self.db.table(MEMBERS).insert(rows).execute()
        except Exception as exc:
            logger.error("Team Chat: failed to add members: %s", exc)
            raise _storage_error("add conversation members", exc) from exc

    def remove_member(self, conversation_id: str, user_id: str) -> None:
        try:
            (
                self.db.table(MEMBERS)
                .delete()
                .eq("conversation_id", conversation_id)
                .eq("user_id", user_id)
                .execute()
            )
        except Exception as exc:
            logger.error("Team Chat: failed to remove member: %s", exc)
            raise _storage_error("leave the conversation", exc) from exc

    def set_last_read(self, conversation_id: str, user_id: str, read_at_iso: str) -> None:
        try:
            (
                self.db.table(MEMBERS)
                .update({"last_read_at": read_at_iso})
                .eq("conversation_id", conversation_id)
                .eq("user_id", user_id)
                .execute()
            )
        except Exception as exc:
            logger.error("Team Chat: failed to mark read: %s", exc)
            raise _storage_error("mark the conversation as read", exc) from exc

    def update_member(self, conversation_id: str, user_id: str, patch: Dict[str, Any]) -> None:
        try:
            (
                self.db.table(MEMBERS)
                .update(patch)
                .eq("conversation_id", conversation_id)
                .eq("user_id", user_id)
                .execute()
            )
        except Exception as exc:
            logger.error("Team Chat: failed to update membership: %s", exc)
            raise _storage_error("update chat preferences", exc) from exc

    def unhide_conversation(self, conversation_id: str) -> None:
        """Bring a hidden chat back into every member's list after a new message."""
        try:
            (
                self.db.table(MEMBERS)
                .update({"hidden_at": None})
                .eq("conversation_id", conversation_id)
                .execute()
            )
        except Exception as exc:
            if _is_missing_preference_column_error(exc):
                logger.warning("Team Chat: mute/hide columns missing; skip unhide. %s", PREFERENCES_HINT)
                return
            logger.error("Team Chat: failed to unhide conversation %s: %s", conversation_id, exc)
            raise _storage_error("restore the conversation", exc) from exc

    # --- Messages -------------------------------------------------------------

    def _select_messages(self, query_factory) -> List[Dict[str, Any]]:
        last_missing: Optional[Exception] = None
        for columns in (_MESSAGE_COLUMNS, _MESSAGE_COLUMNS_PINS, _MESSAGE_COLUMNS_LEGACY):
            try:
                return _rows(query_factory(columns).execute())
            except Exception as exc:
                if not (_is_missing_pin_column_error(exc) or _is_missing_edit_column_error(exc)):
                    raise
                last_missing = exc
                if _is_missing_edit_column_error(exc):
                    logger.warning("Team Chat: edit column missing; using defaults. %s", EDITS_HINT)
                if _is_missing_pin_column_error(exc):
                    logger.warning("Team Chat: pin columns missing; using defaults. %s", PINS_HINT)
        if last_missing is not None:
            raise last_missing
        return []

    def list_messages(
        self,
        conversation_id: str,
        *,
        limit: int,
        before_iso: Optional[str] = None,
        after_iso: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        """Newest first, or oldest first when ``after_iso`` is given."""
        try:
            def build(columns: str):
                query = (
                    self.db.table(MESSAGES)
                    .select(columns)
                    .eq("conversation_id", conversation_id)
                )
                if before_iso:
                    query = query.lt("created_at", before_iso)
                if after_iso:
                    query = query.gt("created_at", after_iso)
                return query.order("created_at", desc=not after_iso).limit(limit)

            return self._select_messages(build)
        except Exception as exc:
            logger.error("Team Chat: failed to list messages: %s", exc)
            raise _storage_error("load messages", exc) from exc

    def list_pinned_messages(self, conversation_id: str) -> List[Dict[str, Any]]:
        """Pinned messages newest pin first. Empty if pin columns are not migrated yet."""
        try:
            def build(columns: str):
                return (
                    self.db.table(MESSAGES)
                    .select(columns)
                    .eq("conversation_id", conversation_id)
                    .not_.is_("pinned_at", "null")
                    .is_("deleted_at", "null")
                    .order("pinned_at", desc=True)
                )

            return self._select_messages(build)
        except Exception as exc:
            if _is_missing_pin_column_error(exc):
                logger.warning("Team Chat: pin columns missing; returning no pins. %s", PINS_HINT)
                return []
            logger.error("Team Chat: failed to list pinned messages: %s", exc)
            raise _storage_error("load pinned messages", exc) from exc

    def insert_message(self, row: Dict[str, Any]) -> Dict[str, Any]:
        try:
            response = self.db.table(MESSAGES).insert(row).execute()
        except Exception as exc:
            if row.get("attachment_path") and _is_duplicate_error(exc):
                raise DuplicateAttachment(str(exc)) from exc
            logger.error("Team Chat: failed to send message: %s", exc)
            raise _storage_error("send the message", exc) from exc
        rows = _rows(response)
        if not rows:
            raise MessengerStorageError("Failed to send the message: no row returned")
        return rows[0]

    def get_message(self, message_id: str) -> Optional[Dict[str, Any]]:
        try:
            rows = self._select_messages(
                lambda columns: (
                    self.db.table(MESSAGES)
                    .select(columns)
                    .eq("id", message_id)
                    .limit(1)
                )
            )
        except Exception as exc:
            logger.error("Team Chat: failed to load message %s: %s", message_id, exc)
            raise _storage_error("load the message", exc) from exc
        return rows[0] if rows else None

    def message_with_attachment(self, path: str) -> Optional[Dict[str, Any]]:
        try:
            response = (
                self.db.table(MESSAGES)
                .select("id")
                .eq("attachment_path", path)
                .limit(1)
                .execute()
            )
        except Exception as exc:
            logger.error("Team Chat: failed to look up attachment: %s", exc)
            raise _storage_error("check the file", exc) from exc
        rows = _rows(response)
        return rows[0] if rows else None

    def update_message(self, message_id: str, patch: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        try:
            response = self.db.table(MESSAGES).update(patch).eq("id", message_id).execute()
        except Exception as exc:
            pin_keys = {"pinned_at", "pinned_by"}
            if _is_missing_pin_column_error(exc) and pin_keys.intersection(patch):
                leftover = {key: value for key, value in patch.items() if key not in pin_keys}
                if leftover:
                    logger.warning("Team Chat: pin columns missing; updating message without them. %s", PINS_HINT)
                    return self.update_message(message_id, leftover)
                raise MessengerStorageError(PINS_HINT, missing_tables=True) from exc
            if _is_missing_edit_column_error(exc) and "edited_at" in patch:
                leftover = {key: value for key, value in patch.items() if key != "edited_at"}
                if leftover:
                    logger.warning("Team Chat: edit column missing; updating message without it. %s", EDITS_HINT)
                    return self.update_message(message_id, leftover)
                raise MessengerStorageError(EDITS_HINT, missing_tables=True) from exc
            logger.error("Team Chat: failed to update message %s: %s", message_id, exc)
            raise _storage_error("update the message", exc) from exc
        rows = _rows(response)
        return rows[0] if rows else None

    def unread_candidates(
        self,
        conversation_ids: Iterable[str],
        *,
        since_iso: Optional[str],
        exclude_sender_id: str,
        limit: int = 2000,
    ) -> List[Dict[str, Any]]:
        """Messages from others (not unsent) newer than ``since_iso`` in these conversations."""
        out: List[Dict[str, Any]] = []
        try:
            for chunk in _chunks(conversation_ids):
                query = (
                    self.db.table(MESSAGES)
                    .select("conversation_id, sender_id, created_at")
                    .in_("conversation_id", chunk)
                    .is_("deleted_at", "null")
                    .neq("sender_id", exclude_sender_id)
                )
                if since_iso:
                    query = query.gt("created_at", since_iso)
                response = query.order("created_at", desc=True).limit(limit).execute()
                out.extend(_rows(response))
        except Exception as exc:
            logger.error("Team Chat: failed to count unread messages: %s", exc)
            raise _storage_error("count unread messages", exc) from exc
        return out

    # --- Reactions ------------------------------------------------------------

    def list_reactions_for_messages(self, message_ids: Iterable[str]) -> List[Dict[str, Any]]:
        """Active reactions only (``removed_at`` is null). Empty if the table is not migrated yet."""
        ids = [str(mid) for mid in message_ids if mid]
        if not ids:
            return []
        out: List[Dict[str, Any]] = []
        try:
            for chunk in _chunks(ids):
                response = (
                    self.db.table(REACTIONS)
                    .select("message_id, user_id, emoji, created_at, removed_at")
                    .in_("message_id", chunk)
                    .is_("removed_at", "null")
                    .execute()
                )
                out.extend(_rows(response))
        except Exception as exc:
            if REACTIONS in _message(exc) and (
                "does not exist" in _message(exc)
                or "schema cache" in _message(exc)
                or "pgrst205" in _message(exc)
                or "42p01" in _message(exc)
                or "could not find the table" in _message(exc)
            ):
                logger.warning("Team Chat: reactions table missing; returning none. %s", REACTIONS_HINT)
                return []
            logger.error("Team Chat: failed to list reactions: %s", exc)
            raise _storage_error("load reactions", exc) from exc
        return out

    def get_reaction(self, message_id: str, user_id: str, emoji: str) -> Optional[Dict[str, Any]]:
        try:
            response = (
                self.db.table(REACTIONS)
                .select("message_id, user_id, emoji, created_at, removed_at")
                .eq("message_id", message_id)
                .eq("user_id", user_id)
                .eq("emoji", emoji)
                .limit(1)
                .execute()
            )
        except Exception as exc:
            if REACTIONS in _message(exc) and (
                "does not exist" in _message(exc)
                or "schema cache" in _message(exc)
                or "pgrst205" in _message(exc)
                or "42p01" in _message(exc)
                or "could not find the table" in _message(exc)
            ):
                raise MessengerStorageError(REACTIONS_HINT, missing_tables=True) from exc
            logger.error("Team Chat: failed to load reaction: %s", exc)
            raise _storage_error("load the reaction", exc) from exc
        rows = _rows(response)
        return rows[0] if rows else None

    def upsert_reaction(self, row: Dict[str, Any]) -> Dict[str, Any]:
        try:
            response = (
                self.db.table(REACTIONS)
                .upsert(row, on_conflict="message_id,user_id,emoji")
                .execute()
            )
        except Exception as exc:
            if REACTIONS in _message(exc) and (
                "does not exist" in _message(exc)
                or "schema cache" in _message(exc)
                or "pgrst205" in _message(exc)
                or "42p01" in _message(exc)
                or "could not find the table" in _message(exc)
            ):
                raise MessengerStorageError(REACTIONS_HINT, missing_tables=True) from exc
            logger.error("Team Chat: failed to save reaction: %s", exc)
            raise _storage_error("save the reaction", exc) from exc
        rows = _rows(response)
        if not rows:
            raise MessengerStorageError("Failed to save the reaction: no row returned")
        return rows[0]


class MessengerFileStore:
    """Signed links and housekeeping for the private Team Chat Storage bucket.

    Talks to the Storage REST API directly: the pinned supabase-py release builds
    malformed signed upload URLs and drops the ``download`` option.
    """

    def __init__(self, *, timeout: float = 20.0):
        self._base = f"{settings.supabase_url.rstrip('/')}/storage/v1"
        self._headers = {
            "apikey": settings.supabase_key,
            "Authorization": f"Bearer {settings.supabase_key}",
        }
        self._timeout = timeout

    def _request(self, method: str, path: str, action: str, **kwargs: Any) -> Any:
        try:
            response = httpx.request(
                method,
                f"{self._base}{path}",
                headers=self._headers,
                timeout=self._timeout,
                **kwargs,
            )
        except httpx.HTTPError as exc:
            logger.error("Team Chat: storage request to %s failed: %s", action, exc)
            raise MessengerStorageError(f"Failed to {action}: file storage is unreachable") from exc
        if response.status_code >= 400:
            text = response.text[:500]
            if "bucket not found" in text.lower():
                raise MessengerStorageError(FILES_HINT, missing_tables=True)
            logger.error("Team Chat: storage could not %s (%s): %s", action, response.status_code, text)
            raise MessengerStorageError(f"Failed to {action}")
        try:
            return response.json()
        except ValueError:
            return None

    def _absolute(self, relative: str) -> str:
        return f"{self._base}/{relative.lstrip('/')}"

    def create_upload_url(self, path: str) -> str:
        """One-time link the browser PUTs the file to (valid for two hours)."""
        data = self._request(
            "POST", f"/object/upload/sign/{FILES_BUCKET}/{path}", "prepare the upload"
        ) or {}
        relative = data.get("url")
        if not relative or "token=" not in relative:
            raise MessengerStorageError("Failed to prepare the upload: no upload link returned")
        return self._absolute(relative)

    def create_download_url(
        self, path: str, *, expires_in: int, download_name: Optional[str] = None
    ) -> str:
        data = self._request(
            "POST",
            f"/object/sign/{FILES_BUCKET}/{path}",
            "open the file",
            json={"expiresIn": expires_in},
        ) or {}
        relative = data.get("signedURL") or data.get("signedUrl")
        if not relative:
            raise MessengerStorageError("Failed to open the file: no link returned")
        url = self._absolute(relative)
        if download_name:
            url += f"&download={quote(download_name, safe='')}"
        return url

    def _list(self, prefix: str, *, search: str = "", limit: int = 1000) -> List[Dict[str, Any]]:
        data = self._request(
            "POST",
            f"/object/list/{FILES_BUCKET}",
            "check the file",
            json={
                "prefix": prefix,
                "search": search,
                "limit": limit,
                "offset": 0,
                "sortBy": {"column": "name", "order": "asc"},
            },
        )
        return list(data or [])

    def stat(self, path: str) -> Optional[Dict[str, Any]]:
        """``{"size", "mime_type"}`` for an uploaded object, or None if it is not there."""
        folder, _, name = path.rpartition("/")
        for item in self._list(folder, search=name, limit=10):
            if item.get("name") != name:
                continue
            metadata = item.get("metadata") or {}
            try:
                size = int(metadata.get("size"))
            except (TypeError, ValueError):
                return None
            return {"size": size, "mime_type": metadata.get("mimetype")}
        return None

    def remove(self, paths: List[str]) -> None:
        """Best effort: a leftover file only costs storage, never correctness."""
        for start in range(0, len(paths), 100):
            batch = paths[start:start + 100]
            try:
                self._request(
                    "DELETE", f"/object/{FILES_BUCKET}", "delete files", json={"prefixes": batch}
                )
            except MessengerStorageError as exc:
                logger.warning("Team Chat: could not delete %s file(s): %s", len(batch), exc)

    def remove_conversation_files(self, conversation_id: str) -> None:
        """Delete every file under ``<conversation_id>/`` (used when a group is deleted)."""
        try:
            paths: List[str] = []
            for folder in self._list(conversation_id):
                if folder.get("id") is not None:
                    continue
                prefix = f"{conversation_id}/{folder.get('name')}"
                paths.extend(
                    f"{prefix}/{item['name']}"
                    for item in self._list(prefix)
                    if item.get("id") is not None and item.get("name")
                )
        except MessengerStorageError as exc:
            logger.warning("Team Chat: could not list files of %s: %s", conversation_id, exc)
            return
        self.remove(paths)
