"""Team Chat rules: who can chat, conversation summaries, unread counts, read receipts."""
from __future__ import annotations

import logging
import os
import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Iterable, List, Optional

from app.config import settings
from app.repositories.messenger_repository import (
    DuplicateAttachment,
    DuplicateChannelConversation,
    DuplicateDirectConversation,
    MessengerFileStore,
    MessengerRepository,
    MessengerStorageError,
)
from app.repositories.user_presence_repository import ONLINE_GRACE_SECONDS, display_label

MAX_MESSAGE_LENGTH = 4000
MAX_TITLE_LENGTH = 80
MAX_GROUP_MEMBERS = 50
MAX_PINNED_MESSAGES = 20
PREVIEW_LENGTH = 140
UNSENT_PREVIEW = "Message unsent"
# Keep in sync with the team-chat-files bucket limit in create_messenger_chat.sql.
MAX_FILE_BYTES = 2 * 1024 * 1024 * 1024
MAX_FILE_NAME_LENGTH = 255
PREVIEW_LINK_SECONDS = 60 * 60
DOWNLOAD_LINK_SECONDS = 5 * 60
IMAGE_LINK_SECONDS = 24 * 60 * 60
MAX_IMAGE_BYTES = 5 * 1024 * 1024
_IMAGE_MIME_TYPES = {"image/jpeg", "image/jpg", "image/png", "image/gif", "image/webp"}
_IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".gif", ".webp"}
logger = logging.getLogger(__name__)
_FALLBACK_IMAGE_PRESENT: Dict[str, bool] = {}
_LEGACY_SUPERADMIN_EMAIL = "orvillebarba@gmail.com"
_MIME_PATTERN = re.compile(r"^[\w.+-]+/[\w.+-]+$")
_CONTROL_CHARS = re.compile(r"[\x00-\x1f\x7f]")
class MessengerError(Exception):
    """A request the caller can fix (bad input, not a member, ...)."""

    def __init__(self, status_code: int, detail: str):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def conversation_kind(conv: Dict[str, Any]) -> str:
    kind = str(conv.get("kind") or "").strip().lower()
    if kind in {"direct", "group", "channel"}:
        return kind
    return "group" if conv.get("is_group") else "direct"


def normalize_channel_title(value: Optional[str]) -> str:
    title = " ".join((value or "").replace("#", " ").split())
    if not title:
        raise MessengerError(400, "Give the channel a name.")
    if len(title) > MAX_TITLE_LENGTH:
        raise MessengerError(400, f"Channel names are limited to {MAX_TITLE_LENGTH} characters.")
    return title


def normalize_group_title(value: Optional[str]) -> Optional[str]:
    title = " ".join((value or "").split())[:MAX_TITLE_LENGTH]
    return title or None


def normalize_chat_icon(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    icon = str(value).strip()
    if not icon:
        return None
    try:
        return normalize_reaction_emoji(icon)
    except MessengerError as exc:
        raise MessengerError(400, "Pick a single emoji icon.") from exc


def normalize_reaction_emoji(value: str) -> str:
    """Keep reactions to a short emoji token — reject plain text and whitespace."""
    emoji = (value or "").strip()
    if (
        not emoji
        or len(emoji) > 16
        or _CONTROL_CHARS.search(emoji)
        or any(ch.isspace() for ch in emoji)
        or all(ord(ch) < 128 and ch.isalnum() for ch in emoji)
    ):
        raise MessengerError(400, "Pick a single emoji reaction.")
    return emoji


def aggregate_reactions(
    rows: Iterable[Dict[str, Any]],
    *,
    viewer_id: str,
) -> Dict[str, List[Dict[str, Any]]]:
    """Group active reaction rows by message_id into API-shaped summaries."""
    by_message: Dict[str, Dict[str, Dict[str, Any]]] = {}
    for row in rows:
        if row.get("removed_at"):
            continue
        message_id = str(row.get("message_id") or "")
        emoji = str(row.get("emoji") or "")
        user_id = str(row.get("user_id") or "")
        if not message_id or not emoji or not user_id:
            continue
        bucket = by_message.setdefault(message_id, {})
        entry = bucket.get(emoji)
        if not entry:
            entry = {"emoji": emoji, "count": 0, "reacted_by_me": False, "user_ids": []}
            bucket[emoji] = entry
        entry["count"] += 1
        entry["user_ids"].append(user_id)
        if user_id == viewer_id:
            entry["reacted_by_me"] = True

    out: Dict[str, List[Dict[str, Any]]] = {}
    for message_id, emoji_map in by_message.items():
        summaries = sorted(
            (
                {
                    "emoji": item["emoji"],
                    "count": item["count"],
                    "reacted_by_me": item["reacted_by_me"],
                }
                for item in emoji_map.values()
            ),
            key=lambda item: (-int(item["count"]), str(item["emoji"])),
        )
        out[message_id] = summaries
    return out


def parse_ts(value: Any) -> Optional[datetime]:
    if value is None:
        return None
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    text = str(value).strip()
    if not text:
        return None
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        # Postgres can return fractional seconds with fewer than 6 digits on older Pythons.
        head, sep, tail = text.partition(".")
        if not sep:
            return None
        digits = "".join(ch for ch in tail if ch.isdigit())
        zone = tail[len(digits):]
        try:
            parsed = datetime.fromisoformat(f"{head}.{digits[:6].ljust(6, '0')}{zone}")
        except ValueError:
            return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def direct_key(user_a: str, user_b: str) -> str:
    first, second = sorted([str(user_a), str(user_b)])
    return f"{first}:{second}"


_PREVIEW_MENTION = re.compile(
    r"@\[([^\]]{1,80})\]\([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\)"
)
_PREVIEW_MARKS = (
    re.compile(r"\*\*(.+?)\*\*", re.S),
    re.compile(r"__(.+?)__", re.S),
    re.compile(r"==(.+?)==", re.S),
    re.compile(r"~~(.+?)~~", re.S),
    re.compile(r"(?<!\*)\*(?!\s)(.+?)(?<!\s)\*(?!\*)", re.S),
)


def _plain_preview(body: str) -> str:
    text = _PREVIEW_MENTION.sub(r"@\1", body or "")
    previous = None
    while previous != text:
        previous = text
        for pattern in _PREVIEW_MARKS:
            text = pattern.sub(r"\1", text)
    return text


def _preview(body: str) -> str:
    flat = " ".join(_plain_preview(body).split())
    if len(flat) <= PREVIEW_LENGTH:
        return flat
    return flat[: PREVIEW_LENGTH - 1].rstrip() + "…"


def _is_chat_eligible(profile: Dict[str, Any]) -> bool:
    role = (profile.get("role") or "").strip().lower()
    email = (profile.get("email") or "").strip().lower()
    # Same accounts get_team_chat_user lets in (the legacy owner email counts as superadmin).
    is_superadmin = role == "superadmin" or email == _LEGACY_SUPERADMIN_EMAIL
    if not (profile.get("is_active") or is_superadmin):
        return False
    allowed = settings.team_chat_allowed_emails_list
    return not allowed or is_superadmin or email in allowed


def clean_file_name(raw: Any) -> str:
    """Display name for an upload: no folders or control characters, at most 255 chars."""
    name = re.split(r"[\\/]", str(raw or ""))[-1]
    name = " ".join(_CONTROL_CHARS.sub("", name).split()).strip(" .")
    if not name:
        return "file"
    if len(name) <= MAX_FILE_NAME_LENGTH:
        return name
    stem, ext = os.path.splitext(name)
    if len(ext) > 16:
        ext = ""
    return stem[: MAX_FILE_NAME_LENGTH - len(ext)].rstrip() + ext


def _storage_extension(name: str) -> str:
    ext = re.sub(r"[^a-z0-9]", "", os.path.splitext(name)[1].lower())[:10]
    return f".{ext}" if ext else ""


def _clean_mime(raw: Any) -> str:
    value = str(raw or "").split(";")[0].strip().lower()[:100]
    return value if _MIME_PATTERN.match(value) else "application/octet-stream"


def _attachment_path_pattern(conversation_id: str, user_id: str) -> "re.Pattern[str]":
    return re.compile(
        rf"^{re.escape(conversation_id)}/{re.escape(user_id)}/[0-9a-f]{{32}}(\.[a-z0-9]{{1,10}})?$"
    )


def _fallback_image_path(conversation_id: str) -> str:
    return f"{conversation_id}/avatar/current"


def _image_path_pattern(conversation_id: str, user_id: str) -> "re.Pattern[str]":
    return re.compile(
        rf"^{re.escape(conversation_id)}/avatar/(?:current|{re.escape(user_id)}/[0-9a-f]{{32}}(?:\.[a-z0-9]{{1,10}})?)$"
    )


def _is_allowed_chat_image(file_name: str, mime_type: Optional[str] = None) -> bool:
    ext = os.path.splitext(file_name or "")[1].lower()
    mime = _clean_mime(mime_type) if mime_type else ""
    if mime in _IMAGE_MIME_TYPES:
        return True
    return ext in _IMAGE_EXTENSIONS


def _format_size(size: int) -> str:
    return f"{size / (1024 * 1024):.0f} MB"


def serialize_message(
    row: Dict[str, Any],
    *,
    reactions: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    deleted = bool(row.get("deleted_at"))
    attachment = None
    if not deleted and row.get("attachment_path"):
        attachment = {
            "name": row.get("attachment_name") or "file",
            "size": int(row.get("attachment_size") or 0),
            "mime_type": row.get("attachment_type") or "application/octet-stream",
        }
    return {
        "id": str(row.get("id")),
        "conversation_id": str(row.get("conversation_id")),
        "sender_id": str(row["sender_id"]) if row.get("sender_id") else None,
        "body": "" if deleted else (row.get("body") or ""),
        "created_at": row.get("created_at"),
        "deleted": deleted,
        "attachment": attachment,
        "reactions": [] if deleted else list(reactions or []),
        "pinned": (not deleted) and bool(row.get("pinned_at")),
        "pinned_at": None if deleted else row.get("pinned_at"),
        "pinned_by": None if deleted or not row.get("pinned_by") else str(row.get("pinned_by")),
        "edited": (not deleted) and bool(row.get("edited_at")),
        "edited_at": None if deleted else row.get("edited_at"),
    }


class MessengerService:
    def __init__(self, repo: MessengerRepository, files: Optional[MessengerFileStore] = None):
        self.repo = repo
        self.files = files

    def _file_store(self) -> MessengerFileStore:
        if self.files is None:
            self.files = MessengerFileStore()
        return self.files

    # --- People ---------------------------------------------------------------

    def _people(self) -> Dict[str, Dict[str, Any]]:
        """Every profile keyed by id, with a display name and online flag."""
        since = (utcnow() - timedelta(seconds=ONLINE_GRACE_SECONDS)).isoformat()
        online = self.repo.online_user_ids(since)
        people: Dict[str, Dict[str, Any]] = {}
        for profile in self.repo.list_profiles():
            user_id = str(profile.get("id") or "")
            if not user_id:
                continue
            email = (profile.get("email") or "").strip().lower() or None
            people[user_id] = {
                "id": user_id,
                "name": display_label(profile.get("display_name"), email) or "Unknown user",
                "email": email,
                "online": user_id in online,
                "eligible": _is_chat_eligible(profile),
                "role": (profile.get("role") or "").strip().lower(),
            }
        return people

    @staticmethod
    def _public_person(person: Dict[str, Any]) -> Dict[str, Any]:
        return {
            "id": person["id"],
            "name": person["name"],
            "email": person["email"],
            "online": person["online"],
        }

    def list_directory(self, current_user_id: str) -> List[Dict[str, Any]]:
        people = self._people()
        rows = [
            self._public_person(person)
            for person in people.values()
            if person["eligible"]
        ]
        rows.sort(key=lambda p: (not p["online"], p["name"].lower()))
        return rows

    # --- Membership -----------------------------------------------------------

    def require_membership(self, conversation_id: str, user_id: str) -> Dict[str, Any]:
        membership = self.repo.get_membership(conversation_id, user_id)
        if not membership:
            raise MessengerError(404, "Conversation not found")
        return membership

    # --- Conversations --------------------------------------------------------

    def _build_summaries(
        self,
        conversations: List[Dict[str, Any]],
        current_user_id: str,
        people: Optional[Dict[str, Dict[str, Any]]] = None,
    ) -> List[Dict[str, Any]]:
        if not conversations:
            return []
        me = str(current_user_id)
        people = people if people is not None else self._people()
        ids = [str(c["id"]) for c in conversations]
        members = self.repo.members_of(ids)

        members_by_conv: Dict[str, List[Dict[str, Any]]] = {cid: [] for cid in ids}
        my_read: Dict[str, Optional[datetime]] = {}
        my_muted: Dict[str, bool] = {}
        for row in members:
            cid = str(row.get("conversation_id"))
            uid = str(row.get("user_id"))
            if cid not in members_by_conv:
                continue
            person = people.get(uid) or {
                "id": uid,
                "name": "Former user",
                "email": None,
                "online": False,
            }
            members_by_conv[cid].append(
                {**self._public_person(person), "last_read_at": row.get("last_read_at")}
            )
            if uid == me:
                my_read[cid] = parse_ts(row.get("last_read_at"))
                my_muted[cid] = bool(row.get("muted"))

        unread = self._unread_by_conversation(my_read, me)

        summaries: List[Dict[str, Any]] = []
        for conv in conversations:
            cid = str(conv["id"])
            conv_members = sorted(
                members_by_conv.get(cid, []),
                key=lambda m: (m["id"] != me, m["name"].lower()),
            )
            last_message = None
            if conv.get("last_message_at"):
                last_message = {
                    "body": conv.get("last_message_preview") or "",
                    "sender_id": (
                        str(conv["last_message_sender_id"])
                        if conv.get("last_message_sender_id")
                        else None
                    ),
                    "created_at": conv.get("last_message_at"),
                }
            kind = conversation_kind(conv)
            created_by = str(conv["created_by"]) if conv.get("created_by") else None
            posting_restricted = bool(conv.get("posting_restricted")) if kind == "channel" else False
            can_manage = self._can_manage(kind, created_by, me, people)
            summaries.append(
                {
                    "id": cid,
                    "is_group": kind != "direct",
                    "kind": kind,
                    "title": conv.get("title"),
                    "icon": conv.get("icon") or None,
                    "image_url": self._conversation_image_url(self._resolved_image_path(conv)),
                    "posting_restricted": posting_restricted,
                    "can_post": self._can_post(kind, posting_restricted, created_by, me, people),
                    "can_manage": can_manage,
                    "can_customize": kind == "direct" or can_manage,
                    "created_by": created_by,
                    "created_at": conv.get("created_at"),
                    "last_message_at": conv.get("last_message_at"),
                    "last_message": last_message,
                    "members": conv_members,
                    "unread_count": unread.get(cid, 0),
                    "muted": my_muted.get(cid, False),
                }
            )

        def sort_key(summary: Dict[str, Any]) -> datetime:
            return (
                parse_ts(summary.get("last_message_at"))
                or parse_ts(summary.get("created_at"))
                or datetime.min.replace(tzinfo=timezone.utc)
            )

        summaries.sort(key=sort_key, reverse=True)
        return summaries

    def _unread_by_conversation(
        self, my_read: Dict[str, Optional[datetime]], user_id: str
    ) -> Dict[str, int]:
        if not my_read:
            return {}
        reads = list(my_read.values())
        since = None if any(r is None for r in reads) else min(r for r in reads if r)
        candidates = self.repo.unread_candidates(
            my_read.keys(),
            since_iso=since.isoformat() if since else None,
            exclude_sender_id=user_id,
        )
        counts: Dict[str, int] = {}
        for row in candidates:
            cid = str(row.get("conversation_id"))
            if cid not in my_read:
                continue
            created = parse_ts(row.get("created_at"))
            read_at = my_read[cid]
            if read_at is not None and (created is None or created <= read_at):
                continue
            counts[cid] = counts.get(cid, 0) + 1
        return counts

    def _is_superadmin(self, user_id: str, people: Optional[Dict[str, Dict[str, Any]]] = None) -> bool:
        people = people if people is not None else self._people()
        person = people.get(str(user_id)) or {}
        email = (person.get("email") or "").strip().lower()
        return email == _LEGACY_SUPERADMIN_EMAIL or person.get("role") == "superadmin"

    def _can_manage(
        self,
        kind: str,
        created_by: Optional[str],
        user_id: str,
        people: Dict[str, Dict[str, Any]],
    ) -> bool:
        if kind == "direct":
            return False
        if kind == "group":
            return True
        return created_by == str(user_id) or self._is_superadmin(user_id, people)

    def _can_customize(
        self,
        kind: str,
        created_by: Optional[str],
        user_id: str,
        people: Dict[str, Dict[str, Any]],
    ) -> bool:
        if kind == "direct":
            return True
        return self._can_manage(kind, created_by, user_id, people)

    def _image_column_available(self) -> bool:
        checker = getattr(self.repo, "image_column_available", None)
        if checker is None:
            return True
        try:
            return bool(checker())
        except Exception:
            return True

    def _resolved_image_path(self, conv: Dict[str, Any]) -> Optional[str]:
        path = str(conv.get("image_path") or "").strip()
        if path:
            return path
        if "image_path" in conv or self._image_column_available():
            return None
        conversation_id = str(conv.get("id") or "")
        fallback = _fallback_image_path(conversation_id)
        cached = _FALLBACK_IMAGE_PRESENT.get(conversation_id)
        if cached is not None:
            return fallback if cached else None
        try:
            present = bool(self._file_store().stat(fallback))
        except Exception:
            return None
        _FALLBACK_IMAGE_PRESENT[conversation_id] = present
        return fallback if present else None

    def _conversation_image_url(self, image_path: Any) -> Optional[str]:
        path = str(image_path or "").strip()
        if not path:
            return None
        try:
            return self._file_store().create_download_url(path, expires_in=IMAGE_LINK_SECONDS)
        except Exception as exc:
            logger.warning("Team Chat: could not sign conversation image %s: %s", path, exc)
            return None

    def _can_post(
        self,
        kind: str,
        posting_restricted: bool,
        created_by: Optional[str],
        user_id: str,
        people: Dict[str, Dict[str, Any]],
    ) -> bool:
        if kind != "channel" or not posting_restricted:
            return True
        return created_by == str(user_id) or self._is_superadmin(user_id, people)

    def list_conversations(self, current_user_id: str) -> List[Dict[str, Any]]:
        memberships = self.repo.memberships_for_user(str(current_user_id))
        ids = [
            str(m.get("conversation_id"))
            for m in memberships
            if m.get("conversation_id") and not m.get("hidden_at")
        ]
        if not ids:
            return []
        conversations = self.repo.get_conversations(ids)
        return self._build_summaries(conversations, current_user_id)

    def get_conversation(self, conversation_id: str, current_user_id: str) -> Dict[str, Any]:
        membership = self.require_membership(conversation_id, str(current_user_id))
        if membership.get("hidden_at"):
            self.repo.update_member(conversation_id, str(current_user_id), {"hidden_at": None})
        conversations = self.repo.get_conversations([conversation_id])
        if not conversations:
            raise MessengerError(404, "Conversation not found")
        return self._build_summaries(conversations, current_user_id)[0]

    def total_unread(self, current_user_id: str) -> int:
        memberships = self.repo.memberships_for_user(str(current_user_id))
        my_read = {
            str(m.get("conversation_id")): parse_ts(m.get("last_read_at"))
            for m in memberships
            if m.get("conversation_id") and not m.get("hidden_at") and not m.get("muted")
        }
        return sum(self._unread_by_conversation(my_read, str(current_user_id)).values())

    def create_conversation(
        self,
        current_user_id: str,
        member_ids: Iterable[str],
        title: Optional[str] = None,
        kind: Optional[str] = None,
        icon: Optional[str] = None,
        posting_restricted: bool = False,
    ) -> Dict[str, Any]:
        requested = (kind or "").strip().lower()
        if requested == "channel":
            return self.create_channel(
                current_user_id,
                title=title,
                icon=icon,
                posting_restricted=posting_restricted,
                member_ids=list(member_ids),
            )
        me = str(current_user_id)
        others: List[str] = []
        include_self = False
        for raw in member_ids:
            uid = str(raw).strip()
            if not uid:
                continue
            if uid == me:
                include_self = True
                continue
            if uid not in others:
                others.append(uid)
        if not others and not include_self:
            raise MessengerError(400, "Pick at least one person to chat with.")
        if len(others) + 1 > MAX_GROUP_MEMBERS:
            raise MessengerError(400, f"A group can have at most {MAX_GROUP_MEMBERS} people.")

        people = self._people()
        unknown = [uid for uid in others if not (people.get(uid) or {}).get("eligible")]
        if include_self and not others and not (people.get(me) or {}).get("eligible"):
            unknown.append(me)
        if unknown:
            raise MessengerError(400, "One or more selected people cannot be added to a chat.")

        clean_title = normalize_group_title(title)
        now_iso = utcnow().isoformat()

        if len(others) <= 1:
            peer = others[0] if others else me
            key = direct_key(me, peer)
            existing = self.repo.find_direct(key)
            if existing:
                membership = self.repo.get_membership(str(existing["id"]), me)
                if membership and membership.get("hidden_at"):
                    self.repo.update_member(str(existing["id"]), me, {"hidden_at": None})
                return self._build_summaries([existing], me, people)[0]
            try:
                conversation = self.repo.create_conversation(
                    {
                        "is_group": False,
                        "kind": "direct",
                        "title": None,
                        "icon": None,
                        "posting_restricted": False,
                        "direct_key": key,
                        "created_by": me,
                        "updated_at": now_iso,
                    }
                )
            except DuplicateDirectConversation:
                existing = self.repo.find_direct(key)
                if not existing:
                    raise
                membership = self.repo.get_membership(str(existing["id"]), me)
                if membership and membership.get("hidden_at"):
                    self.repo.update_member(str(existing["id"]), me, {"hidden_at": None})
                return self._build_summaries([existing], me, people)[0]
        else:
            conversation = self.repo.create_conversation(
                {
                    "is_group": True,
                    "kind": "group",
                    "title": clean_title,
                    "icon": normalize_chat_icon(icon),
                    "posting_restricted": False,
                    "direct_key": None,
                    "created_by": me,
                    "updated_at": now_iso,
                }
            )

        cid = str(conversation["id"])
        try:
            self.repo.add_members(
                [
                    {"conversation_id": cid, "user_id": uid, "last_read_at": now_iso if uid == me else None}
                    for uid in [me, *others]
                ]
            )
        except Exception:
            # Never leave an empty thread behind (it would block the 1:1 key forever).
            try:
                self.repo.delete_conversation(cid)
            except Exception:
                pass
            raise
        return self._build_summaries([conversation], me, people)[0]

    def create_channel(
        self,
        current_user_id: str,
        title: Optional[str],
        icon: Optional[str] = None,
        posting_restricted: bool = False,
        member_ids: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        me = str(current_user_id)
        clean_title = normalize_channel_title(title)
        clean_icon = normalize_chat_icon(icon)
        people = self._people()
        if not (people.get(me) or {}).get("eligible") and not self._is_superadmin(me, people):
            raise MessengerError(403, "Only Team Chat users can create a channel.")
        existing = next(
            (
                channel
                for channel in self.repo.list_channels()
                if str(channel.get("title") or "").strip().lower() == clean_title.lower()
            ),
            None,
        )
        if existing:
            existing_id = str(existing["id"])
            membership = self.repo.get_membership(existing_id, me)
            created_by = str(existing["created_by"]) if existing.get("created_by") else None
            # Older deletes only hid a channel from the manager's list, which still blocked the name.
            if (
                membership
                and membership.get("hidden_at")
                and self._can_manage("channel", created_by, me, people)
            ):
                self._delete_channel_forever(existing_id)
            else:
                raise MessengerError(400, f"#{clean_title} already exists.")
        extra = self._clean_chat_member_ids(member_ids or [], exclude=me)
        if len(extra) + 1 > MAX_GROUP_MEMBERS:
            raise MessengerError(400, f"A channel can have at most {MAX_GROUP_MEMBERS} people.")
        unknown = [uid for uid in extra if not (people.get(uid) or {}).get("eligible")]
        if unknown:
            raise MessengerError(400, "One or more selected people cannot be added to a chat.")
        now_iso = utcnow().isoformat()
        try:
            conversation = self.repo.create_conversation(
                {
                    "is_group": True,
                    "kind": "channel",
                    "title": clean_title,
                    "icon": clean_icon,
                    "posting_restricted": bool(posting_restricted),
                    "direct_key": None,
                    "created_by": me,
                    "updated_at": now_iso,
                }
            )
        except DuplicateChannelConversation as exc:
            raise MessengerError(400, f"#{clean_title} already exists.") from exc
        cid = str(conversation["id"])
        try:
            self.repo.add_members(
                [
                    {"conversation_id": cid, "user_id": uid, "last_read_at": now_iso if uid == me else None}
                    for uid in [me, *extra]
                ]
            )
        except Exception:
            try:
                self.repo.delete_conversation(cid)
            except Exception:
                pass
            raise
        return self._build_summaries([conversation], me, people)[0]

    def update_conversation(
        self,
        conversation_id: str,
        current_user_id: str,
        *,
        title: Optional[str] = None,
        icon: Optional[str] = None,
        posting_restricted: Optional[bool] = None,
        clear_icon: bool = False,
        update_title: bool = False,
        update_icon: bool = False,
    ) -> Dict[str, Any]:
        me = str(current_user_id)
        self.require_membership(conversation_id, me)
        conversations = self.repo.get_conversations([conversation_id])
        if not conversations:
            raise MessengerError(404, "Chat not found")
        conversation = conversations[0]
        kind = conversation_kind(conversation)
        people = self._people()
        created_by = str(conversation["created_by"]) if conversation.get("created_by") else None
        if kind == "direct" and update_title:
            raise MessengerError(400, "Direct chats cannot be renamed.")
        if kind == "direct":
            if not self._can_customize(kind, created_by, me, people):
                raise MessengerError(403, "You cannot change this chat.")
        elif not self._can_manage(kind, created_by, me, people):
            raise MessengerError(403, "You cannot change this chat.")
        fields: Dict[str, Any] = {"updated_at": utcnow().isoformat()}
        if update_title:
            if kind == "direct":
                raise MessengerError(400, "Direct chats cannot be renamed.")
            if kind == "channel":
                clean_title = normalize_channel_title(title)
                taken = {
                    str(channel.get("title") or "").strip().lower()
                    for channel in self.repo.list_channels()
                    if str(channel.get("id")) != str(conversation_id)
                }
                if clean_title.lower() in taken:
                    raise MessengerError(400, f"#{clean_title} already exists.")
                fields["title"] = clean_title
            else:
                fields["title"] = normalize_group_title(title)
        if update_icon or clear_icon:
            fields["icon"] = None if clear_icon else normalize_chat_icon(icon)
        if posting_restricted is not None:
            if kind != "channel":
                raise MessengerError(400, "Only channels can limit who posts.")
            fields["posting_restricted"] = bool(posting_restricted)
        if len(fields) == 1:
            raise MessengerError(400, "Nothing to update.")
        updated = self.repo.update_conversation(conversation_id, fields)
        return self._build_summaries([updated or {**conversation, **fields}], me, people)[0]

    @staticmethod
    def _clean_chat_member_ids(member_ids: Iterable[str], *, exclude: Optional[str] = None) -> List[str]:
        cleaned: List[str] = []
        skip = str(exclude) if exclude else None
        for raw in member_ids:
            uid = str(raw).strip()
            if uid and uid != skip and uid not in cleaned:
                cleaned.append(uid)
        return cleaned

    def set_channel_members(
        self,
        conversation_id: str,
        current_user_id: str,
        member_ids: Iterable[str],
    ) -> Dict[str, Any]:
        """Replace the channel membership with the given Team Chat users."""
        me = str(current_user_id)
        self.require_membership(conversation_id, me)
        conversations = self.repo.get_conversations([conversation_id])
        if not conversations:
            raise MessengerError(404, "Chat not found")
        conversation = conversations[0]
        kind = conversation_kind(conversation)
        if kind != "channel":
            raise MessengerError(400, "Only channels have a member list you can set.")
        people = self._people()
        created_by = str(conversation["created_by"]) if conversation.get("created_by") else None
        if not self._can_manage(kind, created_by, me, people):
            raise MessengerError(403, "You cannot change this channel.")

        wanted = set(self._clean_chat_member_ids(member_ids))
        wanted.add(me)
        if created_by:
            wanted.add(created_by)
        if len(wanted) > MAX_GROUP_MEMBERS:
            raise MessengerError(400, f"A channel can have at most {MAX_GROUP_MEMBERS} people.")

        current_ids = {
            str(row.get("user_id"))
            for row in self.repo.members_of([conversation_id])
            if row.get("user_id")
        }
        adding = [uid for uid in sorted(wanted - current_ids)]
        unknown = [uid for uid in adding if not (people.get(uid) or {}).get("eligible")]
        if unknown:
            raise MessengerError(400, "One or more selected people cannot be added to a chat.")

        if adding:
            self.repo.add_members(
                [
                    {"conversation_id": conversation_id, "user_id": uid, "last_read_at": None}
                    for uid in adding
                ]
            )
        for uid in sorted(current_ids - wanted):
            self.repo.remove_member(conversation_id, uid)
        self.repo.update_conversation(conversation_id, {"updated_at": utcnow().isoformat()})
        conversations = self.repo.get_conversations([conversation_id])
        return self._build_summaries(conversations, me, people)[0]

    def _require_can_post(self, conversation_id: str, current_user_id: str) -> None:
        conversations = self.repo.get_conversations([conversation_id])
        if not conversations:
            raise MessengerError(404, "Chat not found")
        conversation = conversations[0]
        kind = conversation_kind(conversation)
        people = self._people()
        created_by = str(conversation["created_by"]) if conversation.get("created_by") else None
        if not self._can_post(
            kind,
            bool(conversation.get("posting_restricted")) if kind == "channel" else False,
            created_by,
            current_user_id,
            people,
        ):
            raise MessengerError(403, "Only channel admins can post here right now.")

    def leave_conversation(self, conversation_id: str, current_user_id: str) -> None:
        me = str(current_user_id)
        self.require_membership(conversation_id, me)
        conversations = self.repo.get_conversations([conversation_id])
        if not conversations:
            raise MessengerError(404, "Conversation not found")
        kind = conversation_kind(conversations[0])
        if kind == "direct":
            raise MessengerError(400, "You can only leave group chats.")
        if kind == "channel":
            raise MessengerError(400, "Ask a channel admin to remove you from this channel.")
        self.repo.remove_member(conversation_id, me)
        if not self.repo.members_of([conversation_id]):
            self.repo.delete_conversation(conversation_id)
            self._file_store().remove_conversation_files(conversation_id)

    def _delete_channel_forever(self, conversation_id: str) -> None:
        self.repo.delete_conversation(conversation_id)
        self._file_store().remove_conversation_files(conversation_id)

    def hide_conversation(self, conversation_id: str, current_user_id: str) -> None:
        """Hide a 1:1 or group chat from this user's list. Channel managers delete the channel."""
        me = str(current_user_id)
        self.require_membership(conversation_id, me)
        conversations = self.repo.get_conversations([conversation_id])
        if not conversations:
            raise MessengerError(404, "Conversation not found")
        conversation = conversations[0]
        kind = conversation_kind(conversation)
        if kind == "channel":
            people = self._people()
            created_by = str(conversation["created_by"]) if conversation.get("created_by") else None
            if self._can_manage(kind, created_by, me, people):
                self._delete_channel_forever(conversation_id)
                return
        self.repo.update_member(conversation_id, me, {"hidden_at": utcnow().isoformat()})

    def set_muted(self, conversation_id: str, current_user_id: str, muted: bool) -> Dict[str, Any]:
        me = str(current_user_id)
        self.require_membership(conversation_id, me)
        self.repo.update_member(conversation_id, me, {"muted": bool(muted)})
        conversations = self.repo.get_conversations([conversation_id])
        if not conversations:
            raise MessengerError(404, "Conversation not found")
        return self._build_summaries(conversations, me)[0]

    # --- Messages -------------------------------------------------------------

    def list_messages(
        self,
        conversation_id: str,
        current_user_id: str,
        *,
        limit: int,
        before: Optional[datetime] = None,
        after: Optional[datetime] = None,
    ) -> Dict[str, Any]:
        self.require_membership(conversation_id, str(current_user_id))
        rows = self.repo.list_messages(
            conversation_id,
            limit=limit + 1,
            before_iso=before.isoformat() if before else None,
            after_iso=after.isoformat() if after else None,
        )
        has_more = len(rows) > limit
        rows = rows[:limit]
        if not after:
            rows = list(reversed(rows))
        reaction_map = aggregate_reactions(
            self.repo.list_reactions_for_messages([str(row.get("id")) for row in rows]),
            viewer_id=str(current_user_id),
        )
        pins = []
        if not before and not after:
            pins = self._serialize_pins(conversation_id, str(current_user_id))
        return {
            "messages": [
                serialize_message(
                    row,
                    reactions=reaction_map.get(str(row.get("id")), []),
                )
                for row in rows
            ],
            "has_more": has_more,
            "pins": pins,
        }

    def _serialize_pins(self, conversation_id: str, viewer_id: str) -> List[Dict[str, Any]]:
        rows = [
            row
            for row in self.repo.list_pinned_messages(conversation_id)
            if not row.get("deleted_at") and row.get("pinned_at")
        ]
        reaction_map = aggregate_reactions(
            self.repo.list_reactions_for_messages([str(row.get("id")) for row in rows]),
            viewer_id=viewer_id,
        )
        return [
            serialize_message(row, reactions=reaction_map.get(str(row.get("id")), []))
            for row in rows
        ]

    def send_message(
        self,
        conversation_id: str,
        current_user_id: str,
        body: str,
        attachment: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        me = str(current_user_id)
        text = (body or "").strip()
        if not text and not attachment:
            raise MessengerError(400, "Message cannot be empty.")
        if len(text) > MAX_MESSAGE_LENGTH:
            raise MessengerError(400, f"Messages are limited to {MAX_MESSAGE_LENGTH} characters.")
        self.require_membership(conversation_id, me)
        self._require_can_post(conversation_id, me)

        row: Dict[str, Any] = {"conversation_id": conversation_id, "sender_id": me, "body": text}
        if attachment:
            row.update(self._verified_attachment(conversation_id, me, attachment))
        try:
            saved = self.repo.insert_message(row)
        except DuplicateAttachment as exc:
            raise MessengerError(409, "That file was already sent.") from exc
        created_at = saved.get("created_at") or utcnow().isoformat()
        preview = _preview(text) if text else _preview(f"📎 {row['attachment_name']}")
        self.repo.update_conversation(
            conversation_id,
            {
                "last_message_at": created_at,
                "last_message_preview": preview,
                "last_message_sender_id": me,
                "updated_at": utcnow().isoformat(),
            },
        )
        # Sending implies you have read everything up to your own message.
        self.repo.set_last_read(conversation_id, me, created_at)
        # A new message brings the chat back for anyone who deleted it from their list.
        self.repo.unhide_conversation(conversation_id)
        return serialize_message(saved, reactions=[])

    def unsend_message(self, message_id: str, current_user_id: str) -> Dict[str, Any]:
        me = str(current_user_id)
        row = self.repo.get_message(message_id)
        if not row:
            raise MessengerError(404, "Message not found")
        conversation_id = str(row.get("conversation_id"))
        self.require_membership(conversation_id, me)
        if str(row.get("sender_id") or "") != me:
            raise MessengerError(403, "You can only unsend your own messages.")
        if row.get("deleted_at"):
            return serialize_message(row, reactions=[])

        patch = {
            "body": "",
            "deleted_at": utcnow().isoformat(),
            "attachment_path": None,
            "attachment_name": None,
            "attachment_size": None,
            "attachment_type": None,
            "pinned_at": None,
            "pinned_by": None,
            "edited_at": None,
        }
        updated = self.repo.update_message(message_id, patch) or {**row, **patch}
        if row.get("attachment_path"):
            self._file_store().remove([str(row["attachment_path"])])

        latest = self.repo.list_messages(conversation_id, limit=1)
        if latest and str(latest[0].get("id")) == str(message_id):
            self.repo.update_conversation(
                conversation_id,
                {"last_message_preview": UNSENT_PREVIEW, "updated_at": utcnow().isoformat()},
            )
        return serialize_message(updated, reactions=[])

    def edit_message(self, message_id: str, current_user_id: str, body: str) -> Dict[str, Any]:
        """Let the sender change the text of a message they already sent."""
        me = str(current_user_id)
        text = (body or "").strip()
        if len(text) > MAX_MESSAGE_LENGTH:
            raise MessengerError(400, f"Messages are limited to {MAX_MESSAGE_LENGTH} characters.")
        row = self.repo.get_message(message_id)
        if not row:
            raise MessengerError(404, "Message not found")
        conversation_id = str(row.get("conversation_id"))
        self.require_membership(conversation_id, me)
        if str(row.get("sender_id") or "") != me:
            raise MessengerError(403, "You can only edit your own messages.")
        if row.get("deleted_at"):
            raise MessengerError(400, "You cannot edit an unsent message.")
        if not text and not row.get("attachment_path"):
            raise MessengerError(400, "Message cannot be empty.")
        if text == (row.get("body") or ""):
            reaction_map = aggregate_reactions(
                self.repo.list_reactions_for_messages([message_id]),
                viewer_id=me,
            )
            return serialize_message(row, reactions=reaction_map.get(message_id, []))

        patch = {"body": text, "edited_at": utcnow().isoformat()}
        updated = self.repo.update_message(message_id, patch) or {**row, **patch}
        latest = self.repo.list_messages(conversation_id, limit=1)
        if latest and str(latest[0].get("id")) == str(message_id):
            preview = _preview(text) if text else _preview(f"📎 {row.get('attachment_name') or 'file'}")
            self.repo.update_conversation(
                conversation_id,
                {"last_message_preview": preview, "updated_at": utcnow().isoformat()},
            )
        reaction_map = aggregate_reactions(
            self.repo.list_reactions_for_messages([message_id]),
            viewer_id=me,
        )
        return serialize_message(updated, reactions=reaction_map.get(message_id, []))

    def set_pinned(self, message_id: str, current_user_id: str, pinned: bool) -> Dict[str, Any]:
        """Pin or unpin a message for everyone in the chat or channel."""
        me = str(current_user_id)
        row = self.repo.get_message(message_id)
        if not row:
            raise MessengerError(404, "Message not found")
        conversation_id = str(row.get("conversation_id"))
        self.require_membership(conversation_id, me)
        if row.get("deleted_at"):
            raise MessengerError(400, "You cannot pin an unsent message.")
        already = bool(row.get("pinned_at"))
        if already == bool(pinned):
            reaction_map = aggregate_reactions(
                self.repo.list_reactions_for_messages([message_id]),
                viewer_id=me,
            )
            return serialize_message(row, reactions=reaction_map.get(message_id, []))
        if pinned:
            current_pins = [
                item
                for item in self.repo.list_pinned_messages(conversation_id)
                if item.get("pinned_at") and not item.get("deleted_at")
            ]
            if len(current_pins) >= MAX_PINNED_MESSAGES:
                raise MessengerError(400, f"A chat can have at most {MAX_PINNED_MESSAGES} pinned messages.")
            patch = {"pinned_at": utcnow().isoformat(), "pinned_by": me}
        else:
            patch = {"pinned_at": None, "pinned_by": None}
        updated = self.repo.update_message(message_id, patch) or {**row, **patch}
        reaction_map = aggregate_reactions(
            self.repo.list_reactions_for_messages([message_id]),
            viewer_id=me,
        )
        return serialize_message(updated, reactions=reaction_map.get(message_id, []))

    def toggle_reaction(
        self,
        message_id: str,
        current_user_id: str,
        emoji: str,
    ) -> Dict[str, Any]:
        """Add or remove one emoji reaction; returns the updated message payload."""
        me = str(current_user_id)
        emoji = normalize_reaction_emoji(emoji)
        row = self.repo.get_message(message_id)
        if not row:
            raise MessengerError(404, "Message not found")
        if row.get("deleted_at"):
            raise MessengerError(400, "You cannot react to an unsent message.")
        conversation_id = str(row.get("conversation_id"))
        self.require_membership(conversation_id, me)

        existing = self.repo.get_reaction(message_id, me, emoji)
        now = utcnow().isoformat()
        if existing and not existing.get("removed_at"):
            self.repo.upsert_reaction(
                {
                    "message_id": message_id,
                    "user_id": me,
                    "emoji": emoji,
                    "created_at": existing.get("created_at") or now,
                    "removed_at": now,
                }
            )
        else:
            self.repo.upsert_reaction(
                {
                    "message_id": message_id,
                    "user_id": me,
                    "emoji": emoji,
                    "created_at": (existing or {}).get("created_at") or now,
                    "removed_at": None,
                }
            )

        reaction_map = aggregate_reactions(
            self.repo.list_reactions_for_messages([message_id]),
            viewer_id=me,
        )
        return serialize_message(row, reactions=reaction_map.get(message_id, []))

    # --- Files ----------------------------------------------------------------

    def prepare_upload(
        self,
        conversation_id: str,
        current_user_id: str,
        *,
        file_name: str,
        size: int,
    ) -> Dict[str, Any]:
        """Reserve a storage path for one file and return a one-time upload link."""
        me = str(current_user_id)
        if size <= 0:
            raise MessengerError(400, "That file is empty.")
        if size > MAX_FILE_BYTES:
            raise MessengerError(413, f"Files can be at most {_format_size(MAX_FILE_BYTES)}.")
        self.require_membership(conversation_id, me)
        self._require_can_post(conversation_id, me)
        name = clean_file_name(file_name)
        path = f"{conversation_id}/{me}/{uuid.uuid4().hex}{_storage_extension(name)}"
        upload_url = self._file_store().create_upload_url(path)
        return {"path": path, "upload_url": upload_url, "max_bytes": MAX_FILE_BYTES}

    def discard_upload(self, conversation_id: str, current_user_id: str, path: str) -> None:
        """Delete a file the sender uploaded but did not send (cancelled or failed)."""
        me = str(current_user_id)
        self.require_membership(conversation_id, me)
        if not _attachment_path_pattern(conversation_id, me).match(path or ""):
            raise MessengerError(400, "That file does not belong to you.")
        if self.repo.message_with_attachment(path):
            raise MessengerError(409, "That file was already sent. Unsend the message instead.")
        self._file_store().remove([path])

    def _require_can_customize(self, conversation_id: str, user_id: str) -> Dict[str, Any]:
        me = str(user_id)
        self.require_membership(conversation_id, me)
        conversations = self.repo.get_conversations([conversation_id])
        if not conversations:
            raise MessengerError(404, "Chat not found")
        conversation = conversations[0]
        kind = conversation_kind(conversation)
        people = self._people()
        created_by = str(conversation["created_by"]) if conversation.get("created_by") else None
        if not self._can_customize(kind, created_by, me, people):
            raise MessengerError(403, "You cannot change this chat.")
        return conversation

    def prepare_image_upload(
        self,
        conversation_id: str,
        current_user_id: str,
        *,
        file_name: str,
        size: int,
    ) -> Dict[str, Any]:
        """Reserve a storage path for a custom chat or channel image."""
        me = str(current_user_id)
        if size <= 0:
            raise MessengerError(400, "That image is empty.")
        if size > MAX_IMAGE_BYTES:
            raise MessengerError(413, f"Images can be at most {_format_size(MAX_IMAGE_BYTES)}.")
        name = clean_file_name(file_name)
        if not _is_allowed_chat_image(name):
            raise MessengerError(400, "Upload a PNG, JPG, GIF, or WebP image.")
        self._require_can_customize(conversation_id, me)
        if self._image_column_available():
            path = f"{conversation_id}/avatar/{me}/{uuid.uuid4().hex}{_storage_extension(name)}"
        else:
            path = _fallback_image_path(conversation_id)
        upload_url = self._file_store().create_upload_url(path)
        return {"path": path, "upload_url": upload_url, "max_bytes": MAX_IMAGE_BYTES}

    def set_conversation_image(
        self, conversation_id: str, current_user_id: str, path: str
    ) -> Dict[str, Any]:
        """Save an uploaded image as the custom photo for this chat or channel."""
        me = str(current_user_id)
        conversation = self._require_can_customize(conversation_id, me)
        clean_path = str(path or "").strip()
        if not _image_path_pattern(conversation_id, me).match(clean_path):
            raise MessengerError(400, "That image does not belong to this conversation.")
        files = self._file_store()
        stored = files.stat(clean_path)
        if not stored:
            raise MessengerError(400, "The image upload did not finish. Please try again.")
        if stored["size"] <= 0:
            files.remove([clean_path])
            raise MessengerError(400, "That image is empty.")
        if stored["size"] > MAX_IMAGE_BYTES:
            files.remove([clean_path])
            raise MessengerError(413, f"Images can be at most {_format_size(MAX_IMAGE_BYTES)}.")
        mime = _clean_mime(stored.get("mime_type"))
        if mime not in _IMAGE_MIME_TYPES and mime != "application/octet-stream":
            files.remove([clean_path])
            raise MessengerError(400, "Upload a PNG, JPG, GIF, or WebP image.")
        if (
            mime == "application/octet-stream"
            and not _is_allowed_chat_image(clean_path)
            and not clean_path.endswith("/avatar/current")
        ):
            files.remove([clean_path])
            raise MessengerError(400, "Upload a PNG, JPG, GIF, or WebP image.")
        previous = str(self._resolved_image_path(conversation) or "").strip()
        try:
            updated = self.repo.update_conversation(
                conversation_id,
                {"image_path": clean_path, "updated_at": utcnow().isoformat()},
            )
        except MessengerStorageError:
            if self._image_column_available():
                raise
            updated = None
        if previous and previous != clean_path:
            files.remove([previous])
        conversations = self.repo.get_conversations([conversation_id])
        summary_source = conversations or [updated or {**conversation, "image_path": clean_path}]
        if summary_source and "image_path" not in summary_source[0]:
            summary_source = [{**summary_source[0], "image_path": clean_path}]
        _FALLBACK_IMAGE_PRESENT[conversation_id] = True
        return self._build_summaries(summary_source, me)[0]

    def clear_conversation_image(self, conversation_id: str, current_user_id: str) -> Dict[str, Any]:
        """Remove the custom photo so the chat or channel falls back to its icon."""
        me = str(current_user_id)
        conversation = self._require_can_customize(conversation_id, me)
        previous = str(self._resolved_image_path(conversation) or "").strip()
        try:
            self.repo.update_conversation(
                conversation_id,
                {"image_path": None, "updated_at": utcnow().isoformat()},
            )
        except MessengerStorageError:
            if self._image_column_available():
                raise
        if previous:
            self._file_store().remove([previous])
        fallback = _fallback_image_path(conversation_id)
        if fallback != previous:
            self._file_store().remove([fallback])
        conversations = self.repo.get_conversations([conversation_id])
        cleared = conversations[0] if conversations else {**conversation, "image_path": None}
        if "image_path" not in cleared:
            cleared = {**cleared, "image_path": None}
        _FALLBACK_IMAGE_PRESENT[conversation_id] = False
        return self._build_summaries([cleared], me)[0]

    def discard_image_upload(self, conversation_id: str, current_user_id: str, path: str) -> None:
        """Delete a custom image the user uploaded but did not save."""
        me = str(current_user_id)
        self.require_membership(conversation_id, me)
        if not _image_path_pattern(conversation_id, me).match(path or ""):
            raise MessengerError(400, "That image does not belong to you.")
        conversations = self.repo.get_conversations([conversation_id])
        current = str(self._resolved_image_path(conversations[0]) if conversations else "")
        if current and current == path:
            raise MessengerError(409, "That image is already in use.")
        self._file_store().remove([path])

    def _verified_attachment(
        self, conversation_id: str, me: str, attachment: Dict[str, Any]
    ) -> Dict[str, Any]:
        path = str(attachment.get("path") or "")
        if not _attachment_path_pattern(conversation_id, me).match(path):
            raise MessengerError(400, "That file does not belong to this conversation.")
        files = self._file_store()
        stored = files.stat(path)
        if not stored:
            raise MessengerError(400, "The file upload did not finish. Please try again.")
        if stored["size"] <= 0:
            files.remove([path])
            raise MessengerError(400, "That file is empty.")
        if stored["size"] > MAX_FILE_BYTES:
            files.remove([path])
            raise MessengerError(413, f"Files can be at most {_format_size(MAX_FILE_BYTES)}.")
        mime = _clean_mime(stored.get("mime_type"))
        if mime == "application/octet-stream":
            mime = _clean_mime(attachment.get("mime_type"))
        return {
            "attachment_path": path,
            "attachment_name": clean_file_name(attachment.get("name")),
            "attachment_size": stored["size"],
            "attachment_type": mime,
        }

    def attachment_link(
        self, message_id: str, current_user_id: str, *, download: bool
    ) -> Dict[str, Any]:
        """Short-lived link to a message's file, for members of its conversation only."""
        row = self.repo.get_message(message_id)
        if not row:
            raise MessengerError(404, "Message not found")
        self.require_membership(str(row.get("conversation_id")), str(current_user_id))
        if row.get("deleted_at") or not row.get("attachment_path"):
            raise MessengerError(404, "This file is no longer available.")
        expires_in = DOWNLOAD_LINK_SECONDS if download else PREVIEW_LINK_SECONDS
        url = self._file_store().create_download_url(
            str(row["attachment_path"]),
            expires_in=expires_in,
            download_name=(row.get("attachment_name") or "file") if download else None,
        )
        return {"url": url, "expires_in": expires_in}

    def mark_read(self, conversation_id: str, current_user_id: str) -> Dict[str, Any]:
        me = str(current_user_id)
        self.require_membership(conversation_id, me)
        read_at = utcnow()
        latest = self.repo.list_messages(conversation_id, limit=1)
        if latest:
            # The database clock may run slightly ahead of this server's clock.
            newest = parse_ts(latest[0].get("created_at"))
            if newest and newest > read_at:
                read_at = newest
        read_iso = read_at.isoformat()
        self.repo.set_last_read(conversation_id, me, read_iso)
        return {"conversation_id": conversation_id, "last_read_at": read_iso}
