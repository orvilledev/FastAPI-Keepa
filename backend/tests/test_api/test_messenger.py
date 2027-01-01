"""Team Chat API: directory, conversations, messages, unread counts, receipts."""
import uuid
from datetime import datetime, timedelta, timezone

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api import messenger
from app.config import settings
from app.database import get_supabase
from app.dependencies import get_current_user, is_team_chat_allowed_user
from app.repositories import messenger_repository
from app.repositories.messenger_repository import (
    CHANNELS_HINT,
    MIGRATION_HINT,
    DuplicateAttachment,
    DuplicateChannelConversation,
    DuplicateDirectConversation,
    MessengerStorageError,
)
from app.services.audit_actions import describe, should_audit
from app.services.messenger import MAX_FILE_BYTES, MAX_IMAGE_BYTES, clean_file_name

ALICE = str(uuid.uuid4())
BOB = str(uuid.uuid4())
CARA = str(uuid.uuid4())
PENDING = str(uuid.uuid4())


class FakeChatStore:
    """In-memory stand-in for the three Team Chat tables plus profiles/presence."""

    def __init__(self):
        self.profiles = [
            {"id": ALICE, "email": "alice@example.com", "display_name": "Alice", "role": "user", "is_active": True},
            {"id": BOB, "email": "bob@example.com", "display_name": None, "role": "user", "is_active": True},
            {"id": CARA, "email": "cara@example.com", "display_name": "Cara", "role": "superadmin", "is_active": False},
            {"id": PENDING, "email": "new@example.com", "display_name": "Pending", "role": "user", "is_active": False},
        ]
        self.online = {BOB}
        self.conversations: dict[str, dict] = {}
        self.members: list[dict] = []
        self.messages: list[dict] = []
        self.reactions: list[dict] = []
        self.clock = datetime(2026, 11, 13, 12, 0, tzinfo=timezone.utc)
        self.fail_with: Exception | None = None
        self.race_direct = False
        # Storage bucket contents: path -> {"size", "mime_type"}.
        self.files: dict[str, dict] = {}

    def _tick(self) -> str:
        self.clock += timedelta(seconds=1)
        return self.clock.isoformat()

    def _check(self):
        if self.fail_with:
            raise self.fail_with

    def repository_class(self):
        store = self

        class FakeRepository:
            def __init__(self, db):
                pass

            def list_profiles(self):
                store._check()
                return [dict(p) for p in store.profiles]

            def online_user_ids(self, since_iso):
                return set(store.online)

            def get_conversations(self, ids):
                store._check()
                return [dict(store.conversations[i]) for i in ids if i in store.conversations]

            def list_channels(self):
                store._check()
                return [
                    dict(conv)
                    for conv in store.conversations.values()
                    if (conv.get("kind") or ("group" if conv.get("is_group") else "direct")) == "channel"
                ]

            def find_direct(self, key):
                store._check()
                for conv in store.conversations.values():
                    if conv.get("direct_key") == key:
                        return dict(conv)
                return None

            def create_conversation(self, row):
                store._check()
                if row.get("kind") == "channel" and row.get("title"):
                    title = str(row.get("title") or "").strip().lower()
                    if any(
                        conv.get("kind") == "channel" and str(conv.get("title") or "").strip().lower() == title
                        for conv in store.conversations.values()
                    ):
                        raise DuplicateChannelConversation("duplicate key")
                if row.get("direct_key"):
                    if store.race_direct:
                        store.race_direct = False
                        winner = {**row, "id": str(uuid.uuid4()), "created_at": store._tick(), "last_message_at": None}
                        store.conversations[winner["id"]] = winner
                        for uid in winner["direct_key"].split(":"):
                            store.members.append({"conversation_id": winner["id"], "user_id": uid, "last_read_at": None})
                        raise DuplicateDirectConversation("duplicate key")
                    if any(c.get("direct_key") == row["direct_key"] for c in store.conversations.values()):
                        raise DuplicateDirectConversation("duplicate key")
                saved = {
                    "last_message_at": None,
                    "last_message_preview": None,
                    "last_message_sender_id": None,
                    **row,
                    "id": str(uuid.uuid4()),
                    "created_at": store._tick(),
                }
                store.conversations[saved["id"]] = saved
                return dict(saved)

            def update_conversation(self, cid, patch):
                store.conversations[cid].update(patch)

            def delete_conversation(self, cid):
                store.conversations.pop(cid, None)
                store.members = [m for m in store.members if m["conversation_id"] != cid]
                store.messages = [m for m in store.messages if m["conversation_id"] != cid]

            def memberships_for_user(self, user_id):
                store._check()
                return [dict(m) for m in store.members if m["user_id"] == user_id]

            def get_membership(self, cid, user_id):
                store._check()
                for m in store.members:
                    if m["conversation_id"] == cid and m["user_id"] == user_id:
                        return dict(m)
                return None

            def members_of(self, ids):
                wanted = set(ids)
                return [dict(m) for m in store.members if m["conversation_id"] in wanted]

            def add_members(self, rows):
                store.members.extend(dict(r) for r in rows)

            def remove_member(self, cid, user_id):
                store.members = [
                    m for m in store.members if not (m["conversation_id"] == cid and m["user_id"] == user_id)
                ]

            def set_last_read(self, cid, user_id, read_at_iso):
                for m in store.members:
                    if m["conversation_id"] == cid and m["user_id"] == user_id:
                        m["last_read_at"] = read_at_iso

            def update_member(self, cid, user_id, patch):
                for m in store.members:
                    if m["conversation_id"] == cid and m["user_id"] == user_id:
                        m.update(patch)

            def unhide_conversation(self, cid):
                for m in store.members:
                    if m["conversation_id"] == cid:
                        m["hidden_at"] = None

            def list_pinned_messages(self, cid):
                rows = [
                    m
                    for m in store.messages
                    if m["conversation_id"] == cid and m.get("pinned_at") and not m.get("deleted_at")
                ]
                rows.sort(key=lambda m: m.get("pinned_at") or "", reverse=True)
                return [dict(m) for m in rows]

            def list_messages(self, cid, *, limit, before_iso=None, after_iso=None):
                rows = [m for m in store.messages if m["conversation_id"] == cid]
                if before_iso:
                    rows = [m for m in rows if m["created_at"] < before_iso]
                if after_iso:
                    rows = [m for m in rows if m["created_at"] > after_iso]
                rows.sort(key=lambda m: m["created_at"], reverse=not after_iso)
                return [dict(m) for m in rows[:limit]]

            def insert_message(self, row):
                path = row.get("attachment_path")
                if path and any(m.get("attachment_path") == path for m in store.messages):
                    raise DuplicateAttachment("duplicate key")
                saved = {
                    **row,
                    "id": str(uuid.uuid4()),
                    "created_at": store._tick(),
                    "deleted_at": None,
                    "pinned_at": None,
                    "pinned_by": None,
                    "edited_at": None,
                }
                store.messages.append(saved)
                return dict(saved)

            def get_message(self, mid):
                for m in store.messages:
                    if m["id"] == mid:
                        return dict(m)
                return None

            def message_with_attachment(self, path):
                for m in store.messages:
                    if m.get("attachment_path") == path:
                        return {"id": m["id"]}
                return None

            def update_message(self, mid, patch):
                for m in store.messages:
                    if m["id"] == mid:
                        m.update(patch)
                        return dict(m)
                return None

            def unread_candidates(self, ids, *, since_iso, exclude_sender_id, limit=2000):
                wanted = set(ids)
                return [
                    dict(m)
                    for m in store.messages
                    if m["conversation_id"] in wanted
                    and not m.get("deleted_at")
                    and m["sender_id"] != exclude_sender_id
                    and (since_iso is None or m["created_at"] > since_iso)
                ]

            def list_reactions_for_messages(self, message_ids):
                wanted = {str(mid) for mid in message_ids}
                return [
                    dict(r)
                    for r in store.reactions
                    if str(r["message_id"]) in wanted and not r.get("removed_at")
                ]

            def get_reaction(self, message_id, user_id, emoji):
                for r in store.reactions:
                    if (
                        r["message_id"] == message_id
                        and r["user_id"] == user_id
                        and r["emoji"] == emoji
                    ):
                        return dict(r)
                return None

            def upsert_reaction(self, row):
                for r in store.reactions:
                    if (
                        r["message_id"] == row["message_id"]
                        and r["user_id"] == row["user_id"]
                        and r["emoji"] == row["emoji"]
                    ):
                        r.update(row)
                        return dict(r)
                saved = dict(row)
                store.reactions.append(saved)
                return dict(saved)

        return FakeRepository

    def file_store_class(self):
        store = self

        class FakeFileStore:
            def create_upload_url(self, path):
                return f"https://storage.example/upload/{path}?token=t"

            def create_download_url(self, path, *, expires_in, download_name=None):
                suffix = f"&download={download_name}" if download_name else ""
                return f"https://storage.example/object/{path}?expires={expires_in}{suffix}"

            def stat(self, path):
                found = store.files.get(path)
                return dict(found) if found else None

            def remove(self, paths):
                for path in paths:
                    store.files.pop(path, None)

            def remove_conversation_files(self, conversation_id):
                self.remove([p for p in list(store.files) if p.startswith(f"{conversation_id}/")])

        return FakeFileStore


@pytest.fixture
def store(monkeypatch):
    monkeypatch.setattr(settings, "team_chat_allowed_emails", "")
    fake = FakeChatStore()
    monkeypatch.setattr(messenger, "MessengerRepository", fake.repository_class())
    monkeypatch.setattr(messenger, "MessengerFileStore", fake.file_store_class())
    return fake


def _client_for(user_id: str, email: str) -> TestClient:
    app = FastAPI()
    app.include_router(messenger.router, prefix="/api/v1")
    app.dependency_overrides[get_supabase] = lambda: object()
    app.dependency_overrides[get_current_user] = lambda: {"id": user_id, "email": email}
    return TestClient(app)


@pytest.fixture
def alice(store):
    return _client_for(ALICE, "alice@example.com")


@pytest.fixture
def bob(store):
    return _client_for(BOB, "bob@example.com")


def _start_direct(client, other_id):
    response = client.post("/api/v1/messenger/conversations", json={"member_ids": [other_id]})
    assert response.status_code == 201, response.text
    return response.json()


def _send(client, conversation_id, body):
    response = client.post(
        f"/api/v1/messenger/conversations/{conversation_id}/messages", json={"body": body}
    )
    assert response.status_code == 201, response.text
    return response.json()


# ---------------------------------------------------------------------------
# Directory
# ---------------------------------------------------------------------------


def test_directory_lists_active_people_including_me_online_first(alice):
    users = alice.get("/api/v1/messenger/users").json()["users"]
    ids = [u["id"] for u in users]
    assert ALICE in ids
    assert PENDING not in ids
    assert ids == [BOB, ALICE, CARA]
    assert users[0]["online"] is True and users[0]["name"] == "Bob"
    assert users[1]["online"] is False


def test_directory_and_new_chats_follow_the_allowlist(alice, monkeypatch):
    monkeypatch.setattr(settings, "team_chat_allowed_emails", "alice@example.com, BOB@example.com")
    ids = [u["id"] for u in alice.get("/api/v1/messenger/users").json()["users"]]
    # Cara is not listed but is a superadmin, so she stays reachable.
    assert ids == [BOB, ALICE, CARA]

    monkeypatch.setattr(settings, "team_chat_allowed_emails", "alice@example.com")
    ids = [u["id"] for u in alice.get("/api/v1/messenger/users").json()["users"]]
    assert ids == [ALICE, CARA]
    response = alice.post("/api/v1/messenger/conversations", json={"member_ids": [BOB]})
    assert response.status_code == 400


def test_team_chat_access_check(monkeypatch):
    monkeypatch.setattr(
        settings,
        "team_chat_allowed_emails",
        "stephanie@metroshoewarehouse.com,johnbernard@metroshoewarehouse.com",
    )

    class NoProfileDb:
        def table(self, name):
            return self

        def select(self, *args):
            return self

        def eq(self, *args):
            return self

        def execute(self):
            return type("Response", (), {"data": []})()

    db = NoProfileDb()
    assert is_team_chat_allowed_user({"id": "1", "email": " Stephanie@MetroShoeWarehouse.com "}, db)
    assert is_team_chat_allowed_user({"id": "2", "email": "johnbernard@metroshoewarehouse.com"}, db)
    assert is_team_chat_allowed_user({"id": "3", "email": "orvillebarba@gmail.com"}, db)
    assert not is_team_chat_allowed_user({"id": "4", "email": "warehouse1@metroshoewarehouse.com"}, db)
    assert not is_team_chat_allowed_user({"id": "5", "email": ""}, db)

    monkeypatch.setattr(settings, "team_chat_allowed_emails", "")
    assert is_team_chat_allowed_user({"id": "4", "email": "warehouse1@metroshoewarehouse.com"}, db)


def test_default_team_chat_allowlist_includes_floor_stations():
    """Label, Pack, and Warehouse1 can chat; Hello stays off the allowlist."""
    from app.constants.warehouse_stations import FLOOR_STATION_EMAILS

    class NoProfileDb:
        def table(self, name):
            return self

        def select(self, *args):
            return self

        def eq(self, *args):
            return self

        def execute(self):
            return type("Response", (), {"data": []})()

    db = NoProfileDb()
    allowed = set(settings.team_chat_allowed_emails_list)
    for email in FLOOR_STATION_EMAILS:
        assert email in allowed
        assert is_team_chat_allowed_user({"id": email, "email": email}, db)
    assert "hello@warehouserepublic.com" not in allowed
    assert not is_team_chat_allowed_user(
        {"id": "hello", "email": " Hello@WarehouseRepublic.com "},
        db,
    )


# ---------------------------------------------------------------------------
# Conversations
# ---------------------------------------------------------------------------


def test_can_start_a_direct_chat_with_yourself(alice, store):
    conv = _start_direct(alice, ALICE)
    assert conv["kind"] == "direct"
    assert conv["is_group"] is False
    assert [m["id"] for m in conv["members"]] == [ALICE]
    assert store.conversations[conv["id"]]["direct_key"] == f"{ALICE}:{ALICE}"

    again = _start_direct(alice, ALICE)
    assert again["id"] == conv["id"]

    message = _send(alice, conv["id"], "Note to self")
    assert message["body"] == "Note to self"
    assert alice.get("/api/v1/messenger/unread-count").json() == {"count": 0}

    listed = alice.get("/api/v1/messenger/conversations").json()["conversations"]
    assert listed[0]["id"] == conv["id"]
    assert listed[0]["last_message"]["body"] == "Note to self"


def test_direct_chat_is_reused_for_the_same_pair(alice, bob, store):
    first = _start_direct(alice, BOB)
    again = _start_direct(alice, BOB)
    from_bob = _start_direct(bob, ALICE)
    assert first["id"] == again["id"] == from_bob["id"]
    assert first["is_group"] is False
    assert {m["id"] for m in first["members"]} == {ALICE, BOB}
    assert len(store.conversations) == 1


def test_direct_chat_race_returns_the_winning_thread(alice, store):
    store.race_direct = True
    conv = _start_direct(alice, BOB)
    assert len(store.conversations) == 1
    assert conv["id"] in store.conversations


def test_cannot_start_chat_with_pending_or_unknown_users(alice):
    for target in (PENDING, str(uuid.uuid4())):
        response = alice.post("/api/v1/messenger/conversations", json={"member_ids": [target]})
        assert response.status_code == 400


def test_cannot_start_chat_with_no_members(alice):
    response = alice.post("/api/v1/messenger/conversations", json={"member_ids": []})
    assert response.status_code == 400


def test_group_chat_keeps_title_and_all_members(alice):
    response = alice.post(
        "/api/v1/messenger/conversations",
        json={"member_ids": [BOB, CARA], "title": "  Morning   shift  "},
    )
    assert response.status_code == 201
    group = response.json()
    assert group["is_group"] is True
    assert group["title"] == "Morning shift"
    assert {m["id"] for m in group["members"]} == {ALICE, BOB, CARA}
    assert group["members"][0]["id"] == ALICE


def test_conversation_list_only_shows_my_threads(alice, bob, store):
    _start_direct(alice, BOB)
    carol_client = _client_for(CARA, "cara@example.com")
    assert carol_client.get("/api/v1/messenger/conversations").json()["conversations"] == []
    assert len(bob.get("/api/v1/messenger/conversations").json()["conversations"]) == 1


# ---------------------------------------------------------------------------
# Messages, unread counts, read receipts
# ---------------------------------------------------------------------------


def test_sending_updates_preview_and_unread_counts(alice, bob):
    conv = _start_direct(alice, BOB)
    message = _send(alice, conv["id"], "  Hello Bob  ")
    assert message["body"] == "Hello Bob"
    assert message["sender_id"] == ALICE

    bob_view = bob.get("/api/v1/messenger/conversations").json()["conversations"][0]
    assert bob_view["unread_count"] == 1
    assert bob_view["last_message"]["body"] == "Hello Bob"
    assert bob_view["last_message"]["sender_id"] == ALICE
    assert bob.get("/api/v1/messenger/unread-count").json() == {"count": 1}

    assert alice.get("/api/v1/messenger/unread-count").json() == {"count": 0}


def test_preview_strips_mentions_and_formatting(alice, bob):
    conv = _start_direct(alice, BOB)
    body = f"**Hello** @[Bob]({BOB}) ==today=="
    message = _send(alice, conv["id"], body)
    assert message["body"] == body
    bob_view = bob.get("/api/v1/messenger/conversations").json()["conversations"][0]
    assert bob_view["last_message"]["body"] == "Hello @Bob today"
    assert bob_view["last_message"]["sender_id"] == ALICE


def test_mark_read_clears_unread_and_sets_receipt(alice, bob):
    conv = _start_direct(alice, BOB)
    sent = _send(alice, conv["id"], "Ping")
    response = bob.post(f"/api/v1/messenger/conversations/{conv['id']}/read")
    assert response.status_code == 200
    assert bob.get("/api/v1/messenger/unread-count").json() == {"count": 0}

    alice_view = alice.get(f"/api/v1/messenger/conversations/{conv['id']}").json()
    bob_member = next(m for m in alice_view["members"] if m["id"] == BOB)
    assert bob_member["last_read_at"] >= sent["created_at"]


def test_messages_page_oldest_to_newest_with_has_more(alice, store):
    conv = _start_direct(alice, BOB)
    sent = [_send(alice, conv["id"], f"msg {i}") for i in range(5)]

    page = alice.get(f"/api/v1/messenger/conversations/{conv['id']}/messages", params={"limit": 3}).json()
    assert [m["body"] for m in page["messages"]] == ["msg 2", "msg 3", "msg 4"]
    assert page["has_more"] is True

    older = alice.get(
        f"/api/v1/messenger/conversations/{conv['id']}/messages",
        params={"limit": 3, "before": page["messages"][0]["created_at"]},
    ).json()
    assert [m["body"] for m in older["messages"]] == ["msg 0", "msg 1"]
    assert older["has_more"] is False

    newer = alice.get(
        f"/api/v1/messenger/conversations/{conv['id']}/messages",
        params={"after": sent[2]["created_at"]},
    ).json()
    assert [m["body"] for m in newer["messages"]] == ["msg 3", "msg 4"]


def test_empty_or_oversized_messages_are_rejected(alice):
    conv = _start_direct(alice, BOB)
    url = f"/api/v1/messenger/conversations/{conv['id']}/messages"
    assert alice.post(url, json={"body": "   "}).status_code == 400
    assert alice.post(url, json={"body": ""}).status_code == 400
    assert alice.post(url, json={}).status_code == 400
    assert alice.post(url, json={"body": "x" * 4001}).status_code == 400


def test_outsiders_cannot_read_or_post(alice, store):
    conv = _start_direct(alice, BOB)
    outsider = _client_for(CARA, "cara@example.com")
    base = f"/api/v1/messenger/conversations/{conv['id']}"
    assert outsider.get(f"{base}/messages").status_code == 404
    assert outsider.post(f"{base}/messages", json={"body": "hi"}).status_code == 404
    assert outsider.post(f"{base}/read").status_code == 404
    assert outsider.get(base).status_code == 404


# ---------------------------------------------------------------------------
# Reactions
# ---------------------------------------------------------------------------


def test_members_can_toggle_emoji_reactions(alice, bob):
    conv = _start_direct(alice, BOB)
    message = _send(alice, conv["id"], "hello")
    assert message["reactions"] == []

    added = alice.post(
        f"/api/v1/messenger/messages/{message['id']}/reactions", json={"emoji": "👍"}
    )
    assert added.status_code == 200, added.text
    assert added.json()["reactions"] == [{"emoji": "👍", "count": 1, "reacted_by_me": True}]

    bob_view = bob.post(
        f"/api/v1/messenger/messages/{message['id']}/reactions", json={"emoji": "👍"}
    ).json()
    assert bob_view["reactions"] == [{"emoji": "👍", "count": 2, "reacted_by_me": True}]

    listed = bob.get(f"/api/v1/messenger/conversations/{conv['id']}/messages").json()["messages"]
    assert listed[0]["reactions"] == [{"emoji": "👍", "count": 2, "reacted_by_me": True}]

    removed = alice.post(
        f"/api/v1/messenger/messages/{message['id']}/reactions", json={"emoji": "👍"}
    ).json()
    assert removed["reactions"] == [{"emoji": "👍", "count": 1, "reacted_by_me": False}]

    assert alice.post(
        f"/api/v1/messenger/messages/{message['id']}/reactions", json={"emoji": "nope"}
    ).status_code == 400


# ---------------------------------------------------------------------------
# Unsend and leave
# ---------------------------------------------------------------------------


def test_only_the_sender_can_unsend(alice, bob):
    conv = _start_direct(alice, BOB)
    message = _send(alice, conv["id"], "oops")
    assert bob.delete(f"/api/v1/messenger/messages/{message['id']}").status_code == 403

    response = alice.delete(f"/api/v1/messenger/messages/{message['id']}")
    assert response.status_code == 200
    assert response.json()["deleted"] is True and response.json()["body"] == ""

    listed = bob.get(f"/api/v1/messenger/conversations/{conv['id']}/messages").json()["messages"]
    assert listed[0]["deleted"] is True and listed[0]["body"] == ""
    summary = bob.get("/api/v1/messenger/conversations").json()["conversations"][0]
    assert summary["last_message"]["body"] == "Message unsent"
    assert summary["unread_count"] == 0


def test_leaving_a_group_and_last_member_removes_it(alice, bob, store):
    group = alice.post(
        "/api/v1/messenger/conversations", json={"member_ids": [BOB, CARA]}
    ).json()
    url = f"/api/v1/messenger/conversations/{group['id']}/leave"
    assert alice.post(url).status_code == 200
    assert alice.get("/api/v1/messenger/conversations").json()["conversations"] == []
    assert bob.post(url).status_code == 200
    assert _client_for(CARA, "cara@example.com").post(url).status_code == 200
    assert group["id"] not in store.conversations


def test_cannot_leave_a_direct_chat(alice):
    conv = _start_direct(alice, BOB)
    response = alice.post(f"/api/v1/messenger/conversations/{conv['id']}/leave")
    assert response.status_code == 400


# ---------------------------------------------------------------------------
# File sharing
# ---------------------------------------------------------------------------


def _upload(client, store, conversation_id, name="report.pdf", size=1234, mime="application/pdf"):
    """Request an upload link, then pretend the browser finished uploading."""
    response = client.post(
        f"/api/v1/messenger/conversations/{conversation_id}/attachments",
        json={"file_name": name, "size": size},
    )
    assert response.status_code == 201, response.text
    ticket = response.json()
    store.files[ticket["path"]] = {"size": size, "mime_type": mime}
    return ticket


def _send_file(client, conversation_id, ticket, name="report.pdf", body=""):
    return client.post(
        f"/api/v1/messenger/conversations/{conversation_id}/messages",
        json={"body": body, "attachment": {"path": ticket["path"], "name": name, "mime_type": "application/pdf"}},
    )


def test_file_is_uploaded_sent_and_viewable_by_members_only(alice, bob, store):
    conv = _start_direct(alice, BOB)
    ticket = _upload(alice, store, conv["id"])
    assert ticket["path"].startswith(f"{conv['id']}/{ALICE}/") and ticket["path"].endswith(".pdf")
    assert ticket["upload_url"].startswith("https://storage.example/upload/")
    assert ticket["max_bytes"] == MAX_FILE_BYTES

    response = _send_file(alice, conv["id"], ticket)
    assert response.status_code == 201, response.text
    message = response.json()
    assert message["body"] == ""
    assert message["attachment"] == {"name": "report.pdf", "size": 1234, "mime_type": "application/pdf"}

    listed = bob.get(f"/api/v1/messenger/conversations/{conv['id']}/messages").json()["messages"]
    assert listed[0]["attachment"]["name"] == "report.pdf"
    summary = bob.get("/api/v1/messenger/conversations").json()["conversations"][0]
    assert summary["last_message"]["body"] == "📎 report.pdf"
    assert summary["unread_count"] == 1

    preview = bob.get(f"/api/v1/messenger/messages/{message['id']}/attachment").json()
    assert preview["expires_in"] == 3600 and "download=" not in preview["url"]
    download = bob.get(
        f"/api/v1/messenger/messages/{message['id']}/attachment", params={"download": "true"}
    ).json()
    assert download["expires_in"] == 300 and download["url"].endswith("&download=report.pdf")

    outsider = _client_for(CARA, "cara@example.com")
    assert outsider.get(f"/api/v1/messenger/messages/{message['id']}/attachment").status_code == 404


def test_text_message_has_no_attachment(alice):
    conv = _start_direct(alice, BOB)
    assert _send(alice, conv["id"], "plain")["attachment"] is None


def test_upload_size_limits_and_membership(alice, store):
    conv = _start_direct(alice, BOB)
    url = f"/api/v1/messenger/conversations/{conv['id']}/attachments"
    assert alice.post(url, json={"file_name": "big.zip", "size": MAX_FILE_BYTES + 1}).status_code == 413
    assert alice.post(url, json={"file_name": "empty.txt", "size": 0}).status_code == 400
    assert alice.post(url, json={"file_name": "ok.zip", "size": MAX_FILE_BYTES}).status_code == 201
    outsider = _client_for(CARA, "cara@example.com")
    assert outsider.post(url, json={"file_name": "x.txt", "size": 5}).status_code == 404


def test_cannot_attach_files_that_are_not_mine_or_not_uploaded(alice, bob, store):
    conv = _start_direct(alice, BOB)
    bobs_ticket = _upload(bob, store, conv["id"])
    assert _send_file(alice, conv["id"], bobs_ticket).status_code == 400

    other_conv = alice.post("/api/v1/messenger/conversations", json={"member_ids": [BOB, CARA]}).json()
    foreign = _upload(alice, store, other_conv["id"])
    assert _send_file(alice, conv["id"], foreign).status_code == 400

    unfinished = alice.post(
        f"/api/v1/messenger/conversations/{conv['id']}/attachments",
        json={"file_name": "slow.pdf", "size": 10},
    ).json()
    response = _send_file(alice, conv["id"], unfinished)
    assert response.status_code == 400
    assert "did not finish" in response.json()["detail"]


def test_oversized_upload_is_rejected_and_deleted(alice, store):
    conv = _start_direct(alice, BOB)
    ticket = _upload(alice, store, conv["id"], size=10)
    store.files[ticket["path"]]["size"] = MAX_FILE_BYTES + 1
    assert _send_file(alice, conv["id"], ticket).status_code == 413
    assert ticket["path"] not in store.files


def test_same_file_cannot_be_sent_twice(alice, store):
    conv = _start_direct(alice, BOB)
    ticket = _upload(alice, store, conv["id"])
    assert _send_file(alice, conv["id"], ticket).status_code == 201
    assert _send_file(alice, conv["id"], ticket).status_code == 409


def test_unsending_a_file_deletes_it(alice, bob, store):
    conv = _start_direct(alice, BOB)
    ticket = _upload(alice, store, conv["id"])
    message = _send_file(alice, conv["id"], ticket).json()

    unsent = alice.delete(f"/api/v1/messenger/messages/{message['id']}").json()
    assert unsent["deleted"] is True and unsent["attachment"] is None
    assert ticket["path"] not in store.files
    assert bob.get(f"/api/v1/messenger/messages/{message['id']}/attachment").status_code == 404


def test_discarding_an_unsent_upload(alice, bob, store):
    conv = _start_direct(alice, BOB)
    url = f"/api/v1/messenger/conversations/{conv['id']}/attachments/discard"
    ticket = _upload(alice, store, conv["id"])
    assert bob.post(url, json={"path": ticket["path"]}).status_code == 400
    assert alice.post(url, json={"path": ticket["path"]}).status_code == 200
    assert ticket["path"] not in store.files

    sent = _upload(alice, store, conv["id"])
    _send_file(alice, conv["id"], sent)
    assert alice.post(url, json={"path": sent["path"]}).status_code == 409
    assert sent["path"] in store.files


def test_deleting_an_empty_group_removes_its_files(alice, bob, store):
    group = alice.post("/api/v1/messenger/conversations", json={"member_ids": [BOB, CARA]}).json()
    ticket = _upload(alice, store, group["id"])
    _send_file(alice, group["id"], ticket)
    url = f"/api/v1/messenger/conversations/{group['id']}/leave"
    alice.post(url)
    bob.post(url)
    assert ticket["path"] in store.files
    _client_for(CARA, "cara@example.com").post(url)
    assert ticket["path"] not in store.files


class _StorageCalls:
    """Records Storage REST calls and replies with canned responses."""

    def __init__(self, replies):
        self.replies = list(replies)
        self.calls = []

    def __call__(self, method, url, **kwargs):
        self.calls.append((method, url, kwargs.get("json")))
        status_code, payload = self.replies.pop(0)
        return httpx.Response(status_code, json=payload, request=httpx.Request(method, url))


def _file_store(monkeypatch, replies):
    calls = _StorageCalls(replies)
    monkeypatch.setattr(messenger_repository.settings, "supabase_url", "https://proj.supabase.co/")
    monkeypatch.setattr(messenger_repository.httpx, "request", calls)
    return messenger_repository.MessengerFileStore(), calls


def test_file_store_builds_upload_and_download_links(monkeypatch):
    files, calls = _file_store(
        monkeypatch,
        [
            (200, {"url": "/object/upload/sign/team-chat-files/c/u/f.pdf?token=abc"}),
            (200, {"signedURL": "/object/sign/team-chat-files/c/u/f.pdf?token=xyz"}),
        ],
    )
    assert files.create_upload_url("c/u/f.pdf") == (
        "https://proj.supabase.co/storage/v1/object/upload/sign/team-chat-files/c/u/f.pdf?token=abc"
    )
    assert files.create_download_url("c/u/f.pdf", expires_in=300, download_name="Q3 report.pdf") == (
        "https://proj.supabase.co/storage/v1/object/sign/team-chat-files/c/u/f.pdf?token=xyz"
        "&download=Q3%20report.pdf"
    )
    assert calls.calls[0][:2] == (
        "POST", "https://proj.supabase.co/storage/v1/object/upload/sign/team-chat-files/c/u/f.pdf"
    )
    assert calls.calls[1][2] == {"expiresIn": 300}


def test_file_store_stat_finds_the_exact_object(monkeypatch):
    files, calls = _file_store(
        monkeypatch,
        [
            (200, [
                {"name": "abc.pdf.old", "id": "1", "metadata": {"size": 1, "mimetype": "x/y"}},
                {"name": "abc.pdf", "id": "2", "metadata": {"size": 42, "mimetype": "application/pdf"}},
            ]),
            (200, []),
        ],
    )
    assert files.stat("c/u/abc.pdf") == {"size": 42, "mime_type": "application/pdf"}
    assert calls.calls[0][2]["prefix"] == "c/u" and calls.calls[0][2]["search"] == "abc.pdf"
    assert files.stat("c/u/missing.pdf") is None


def test_file_store_reports_missing_bucket_as_setup_error(monkeypatch):
    files, _ = _file_store(
        monkeypatch, [(400, {"statusCode": "404", "error": "Bucket not found", "message": "Bucket not found"})]
    )
    with pytest.raises(MessengerStorageError) as excinfo:
        files.create_upload_url("c/u/f.pdf")
    assert excinfo.value.missing_tables is True
    assert "create_messenger_chat.sql" in str(excinfo.value)


def test_file_store_remove_never_raises(monkeypatch):
    files, calls = _file_store(monkeypatch, [(500, {"message": "boom"})])
    files.remove(["c/u/f.pdf"])
    assert calls.calls[0][0] == "DELETE" and calls.calls[0][2] == {"prefixes": ["c/u/f.pdf"]}


def test_file_names_are_cleaned():
    assert clean_file_name("C:\\Users\\me\\Desktop\\label.pdf") == "label.pdf"
    assert clean_file_name("../../etc/passwd") == "passwd"
    assert clean_file_name("bad\x00name\n.txt") == "badname.txt"
    assert clean_file_name("   ") == "file"
    long_name = clean_file_name("a" * 300 + ".xlsx")
    assert len(long_name) == 255 and long_name.endswith(".xlsx")


# ---------------------------------------------------------------------------
# Setup errors and audit rules
# ---------------------------------------------------------------------------


def test_missing_tables_return_setup_hint(alice, store):
    store.fail_with = MessengerStorageError(MIGRATION_HINT, missing_tables=True)
    response = alice.get("/api/v1/messenger/conversations")
    assert response.status_code == 503
    assert "create_messenger_chat.sql" in response.json()["detail"]


def test_audit_skips_message_traffic_but_records_actions():
    cid = str(uuid.uuid4())
    assert should_audit("POST", f"/api/v1/messenger/conversations/{cid}/messages") is False
    assert should_audit("POST", f"/api/v1/messenger/conversations/{cid}/read") is False
    assert should_audit("POST", f"/api/v1/messenger/conversations/{cid}/attachments") is False
    assert should_audit("POST", f"/api/v1/messenger/conversations/{cid}/attachments/discard") is False
    assert describe("POST", "/api/v1/messenger/conversations").action == "team_chat.conversation_create"
    assert describe("POST", f"/api/v1/messenger/conversations/{cid}/leave").action == "team_chat.leave"
    assert describe("POST", f"/api/v1/messenger/conversations/{cid}/hide").action == "team_chat.hide"
    assert describe("PATCH", f"/api/v1/messenger/conversations/{cid}/preferences").action == "team_chat.preferences"
    assert describe("PATCH", f"/api/v1/messenger/conversations/{cid}").action == "team_chat.conversation_update"
    assert describe("PUT", f"/api/v1/messenger/conversations/{cid}/image").action == "team_chat.image"
    assert describe("DELETE", f"/api/v1/messenger/conversations/{cid}/image").action == "team_chat.image_remove"
    assert describe("PUT", f"/api/v1/messenger/conversations/{cid}/members").action == "team_chat.members"
    assert describe("PATCH", f"/api/v1/messenger/messages/{cid}").action == "team_chat.edit"
    assert describe("DELETE", f"/api/v1/messenger/messages/{cid}").action == "team_chat.unsend"
    assert describe("POST", f"/api/v1/messenger/messages/{cid}/pin").action == "team_chat.pin"


# ---------------------------------------------------------------------------
# Channels, rename, icons, posting lock
# ---------------------------------------------------------------------------


def _start_channel(client, **overrides):
    body = {"kind": "channel", "title": "announcements", "icon": "📢", **overrides}
    response = client.post("/api/v1/messenger/conversations", json=body)
    assert response.status_code == 201, response.text
    return response.json()


def test_channel_is_created_with_the_selected_members(alice, bob, store):
    channel = _start_channel(alice, member_ids=[BOB, CARA])
    assert channel["kind"] == "channel"
    assert channel["is_group"] is True
    assert channel["title"] == "announcements"
    assert channel["icon"] == "📢"
    assert channel["posting_restricted"] is False
    assert channel["can_post"] is True
    assert channel["can_manage"] is True
    assert {m["id"] for m in channel["members"]} == {ALICE, BOB, CARA}
    assert PENDING not in {m["id"] for m in channel["members"]}

    bob_list = bob.get("/api/v1/messenger/conversations").json()["conversations"]
    assert [c["id"] for c in bob_list] == [channel["id"]]
    assert bob_list[0]["can_manage"] is False
    assert bob_list[0]["can_post"] is True

    cara = _client_for(CARA, "cara@example.com")
    cara_list = cara.get("/api/v1/messenger/conversations").json()["conversations"]
    assert cara_list[0]["id"] == channel["id"]
    assert cara_list[0]["can_manage"] is True


def test_new_channel_without_members_stays_with_the_creator(alice, bob):
    channel = _start_channel(alice, title="ops")
    assert {m["id"] for m in channel["members"]} == {ALICE}
    bob_list = bob.get("/api/v1/messenger/conversations").json()["conversations"]
    assert channel["id"] not in [c["id"] for c in bob_list]
    missing = bob.get(f"/api/v1/messenger/conversations/{channel['id']}")
    assert missing.status_code == 404


def test_channel_admins_can_set_and_edit_members(alice, bob, store):
    channel = _start_channel(alice, title="floor", member_ids=[BOB])
    denied = bob.put(
        f"/api/v1/messenger/conversations/{channel['id']}/members",
        json={"member_ids": [ALICE, BOB, CARA]},
    )
    assert denied.status_code == 403

    updated = alice.put(
        f"/api/v1/messenger/conversations/{channel['id']}/members",
        json={"member_ids": [BOB, CARA]},
    )
    assert updated.status_code == 200
    assert {m["id"] for m in updated.json()["members"]} == {ALICE, BOB, CARA}

    removed = alice.put(
        f"/api/v1/messenger/conversations/{channel['id']}/members",
        json={"member_ids": [CARA]},
    )
    assert removed.status_code == 200
    assert {m["id"] for m in removed.json()["members"]} == {ALICE, CARA}
    assert not any(m["conversation_id"] == channel["id"] and m["user_id"] == BOB for m in store.members)
    bob_list = bob.get("/api/v1/messenger/conversations").json()["conversations"]
    assert channel["id"] not in [c["id"] for c in bob_list]
    assert channel["id"] in store.conversations

    pending = alice.put(
        f"/api/v1/messenger/conversations/{channel['id']}/members",
        json={"member_ids": [PENDING]},
    )
    assert pending.status_code == 400


def test_channel_names_are_required_unique_and_strip_hashes(alice):
    assert alice.post("/api/v1/messenger/conversations", json={"kind": "channel", "title": "  "}).status_code == 400
    first = _start_channel(alice, title="#Warehouse News")
    assert first["title"] == "Warehouse News"
    duplicate = alice.post("/api/v1/messenger/conversations", json={"kind": "channel", "title": "warehouse news"})
    assert duplicate.status_code == 400
    assert "#warehouse news already exists" in duplicate.json()["detail"].lower()


def test_restricted_channel_blocks_other_members_until_unlocked(alice, bob):
    channel = _start_channel(alice, posting_restricted=True, member_ids=[BOB, CARA])
    bob_view = bob.get(f"/api/v1/messenger/conversations/{channel['id']}").json()
    assert bob_view["posting_restricted"] is True
    assert bob_view["can_post"] is False
    blocked = bob.post(f"/api/v1/messenger/conversations/{channel['id']}/messages", json={"body": "hello"})
    assert blocked.status_code == 403
    upload = bob.post(
        f"/api/v1/messenger/conversations/{channel['id']}/attachments",
        json={"file_name": "note.txt", "size": 12},
    )
    assert upload.status_code == 403
    _send(alice, channel["id"], "Staff update")

    cara = _client_for(CARA, "cara@example.com")
    _send(cara, channel["id"], "From admin")

    unlocked = alice.patch(
        f"/api/v1/messenger/conversations/{channel['id']}",
        json={"posting_restricted": False},
    )
    assert unlocked.status_code == 200
    assert unlocked.json()["posting_restricted"] is False
    assert unlocked.json()["can_post"] is True
    _send(bob, channel["id"], "Now I can reply")


def test_channel_and_group_can_be_renamed_and_given_icons(alice, bob):
    channel = _start_channel(alice, member_ids=[BOB])
    renamed = alice.patch(
        f"/api/v1/messenger/conversations/{channel['id']}",
        json={"title": "#Daily Brief", "icon": "📌"},
    )
    assert renamed.status_code == 200
    assert renamed.json()["title"] == "Daily Brief"
    assert renamed.json()["icon"] == "📌"
    denied = bob.patch(f"/api/v1/messenger/conversations/{channel['id']}", json={"title": "hijack"})
    assert denied.status_code == 403

    group = alice.post(
        "/api/v1/messenger/conversations",
        json={"member_ids": [BOB, CARA], "title": "Morning shift", "icon": "☀️"},
    ).json()
    assert group["kind"] == "group"
    assert group["icon"] == "☀️"
    assert group["can_manage"] is True
    updated = bob.patch(
        f"/api/v1/messenger/conversations/{group['id']}",
        json={"title": "Evening shift", "icon": "🌙"},
    )
    assert updated.status_code == 200
    assert updated.json()["title"] == "Evening shift"
    assert updated.json()["icon"] == "🌙"
    cleared = alice.patch(
        f"/api/v1/messenger/conversations/{group['id']}",
        json={"clear_icon": True},
    )
    assert cleared.json()["icon"] is None


def _upload_image(client, store, conversation_id, name="photo.png", size=1200, mime="image/png"):
    ticket = client.post(
        f"/api/v1/messenger/conversations/{conversation_id}/image",
        json={"file_name": name, "size": size},
    )
    assert ticket.status_code == 201, ticket.text
    body = ticket.json()
    store.files[body["path"]] = {"size": size, "mime_type": mime}
    return body


def test_channels_groups_and_direct_chats_can_use_a_custom_image(alice, bob, store):
    channel = _start_channel(alice, member_ids=[BOB])
    ticket = _upload_image(alice, store, channel["id"])
    saved = alice.put(
        f"/api/v1/messenger/conversations/{channel['id']}/image",
        json={"path": ticket["path"]},
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["image_url"]
    assert ticket["path"] in saved.json()["image_url"]
    listed = bob.get("/api/v1/messenger/conversations").json()["conversations"]
    assert listed[0]["image_url"]

    denied = bob.post(
        f"/api/v1/messenger/conversations/{channel['id']}/image",
        json={"file_name": "nope.png", "size": 20},
    )
    assert denied.status_code == 403

    group = alice.post(
        "/api/v1/messenger/conversations",
        json={"member_ids": [BOB, CARA], "title": "Morning shift"},
    ).json()
    group_ticket = _upload_image(bob, store, group["id"], name="group.webp", mime="image/webp")
    group_saved = bob.put(
        f"/api/v1/messenger/conversations/{group['id']}/image",
        json={"path": group_ticket["path"]},
    )
    assert group_saved.status_code == 200
    assert group_saved.json()["image_url"]

    direct = _start_direct(alice, BOB)
    assert direct["can_customize"] is True
    direct_ticket = _upload_image(bob, store, direct["id"], name="chat.jpg", mime="image/jpeg")
    direct_saved = bob.put(
        f"/api/v1/messenger/conversations/{direct['id']}/image",
        json={"path": direct_ticket["path"]},
    )
    assert direct_saved.status_code == 200
    assert direct_saved.json()["image_url"]
    alice_view = alice.get(f"/api/v1/messenger/conversations/{direct['id']}").json()
    assert alice_view["image_url"]

    cleared = alice.delete(f"/api/v1/messenger/conversations/{direct['id']}/image")
    assert cleared.status_code == 200
    assert cleared.json()["image_url"] is None
    assert direct_ticket["path"] not in store.files


def test_custom_chat_images_must_be_photos_and_belong_to_the_uploader(alice, bob, store):
    group = alice.post(
        "/api/v1/messenger/conversations",
        json={"member_ids": [BOB, CARA], "title": "Photos"},
    ).json()
    url = f"/api/v1/messenger/conversations/{group['id']}/image"
    assert alice.post(url, json={"file_name": "notes.pdf", "size": 20}).status_code == 400
    assert alice.post(url, json={"file_name": "huge.png", "size": MAX_IMAGE_BYTES + 1}).status_code == 413
    ticket = _upload_image(alice, store, group["id"])
    stolen = bob.put(url, json={"path": ticket["path"]})
    assert stolen.status_code == 400
    unfinished = alice.post(url, json={"file_name": "later.png", "size": 20}).json()
    missing = alice.put(url, json={"path": unfinished["path"]})
    assert missing.status_code == 400
    store.files[ticket["path"]]["mime_type"] = "application/pdf"
    rejected = alice.put(url, json={"path": ticket["path"]})
    assert rejected.status_code == 400
    assert ticket["path"] not in store.files


def test_channels_cannot_be_left_and_direct_chats_cannot_be_renamed(alice):
    channel = _start_channel(alice, title="info")
    leave = alice.post(f"/api/v1/messenger/conversations/{channel['id']}/leave")
    assert leave.status_code == 400
    direct = _start_direct(alice, BOB)
    rename = alice.patch(f"/api/v1/messenger/conversations/{direct['id']}", json={"title": "Nope"})
    assert rename.status_code == 400


def test_missing_channel_columns_return_setup_hint(alice, store):
    store.fail_with = MessengerStorageError(CHANNELS_HINT, missing_tables=True)
    response = alice.get("/api/v1/messenger/conversations")
    assert response.status_code == 503
    assert "add_messenger_channels.sql" in response.json()["detail"]


def test_hiding_a_chat_removes_it_from_my_list_only(alice, bob, store):
    conv = _start_direct(alice, BOB)
    _send(alice, conv["id"], "Keep this history")
    hidden = alice.post(f"/api/v1/messenger/conversations/{conv['id']}/hide")
    assert hidden.status_code == 200
    assert hidden.json() == {"hidden": True}

    alice_list = alice.get("/api/v1/messenger/conversations").json()["conversations"]
    bob_list = bob.get("/api/v1/messenger/conversations").json()["conversations"]
    assert conv["id"] not in [c["id"] for c in alice_list]
    assert conv["id"] in [c["id"] for c in bob_list]
    assert conv["id"] in store.conversations
    assert any(m["conversation_id"] == conv["id"] and m["user_id"] == ALICE for m in store.members)
    messages = alice.get(f"/api/v1/messenger/conversations/{conv['id']}/messages")
    assert messages.status_code == 200
    assert messages.json()["messages"][0]["body"] == "Keep this history"

    restored = alice.post("/api/v1/messenger/conversations", json={"member_ids": [BOB]})
    assert restored.status_code == 201
    assert restored.json()["id"] == conv["id"]
    alice_list = alice.get("/api/v1/messenger/conversations").json()["conversations"]
    assert conv["id"] in [c["id"] for c in alice_list]


def test_new_message_restores_a_hidden_chat_and_channel(alice, bob):
    conv = _start_direct(alice, BOB)
    alice.post(f"/api/v1/messenger/conversations/{conv['id']}/hide")
    _send(bob, conv["id"], "Are you there?")
    alice_list = alice.get("/api/v1/messenger/conversations").json()["conversations"]
    assert conv["id"] in [c["id"] for c in alice_list]

    channel = _start_channel(alice, title="floor", member_ids=[BOB])
    bob.post(f"/api/v1/messenger/conversations/{channel['id']}/hide")
    bob_list = bob.get("/api/v1/messenger/conversations").json()["conversations"]
    assert channel["id"] not in [c["id"] for c in bob_list]
    opened = bob.get(f"/api/v1/messenger/conversations/{channel['id']}")
    assert opened.status_code == 200
    bob_list = bob.get("/api/v1/messenger/conversations").json()["conversations"]
    assert channel["id"] in [c["id"] for c in bob_list]
    bob.post(f"/api/v1/messenger/conversations/{channel['id']}/hide")
    _send(alice, channel["id"], "Standup in 5")
    bob_list = bob.get("/api/v1/messenger/conversations").json()["conversations"]
    assert channel["id"] in [c["id"] for c in bob_list]


def test_channel_manager_delete_removes_the_channel_for_everyone(alice, bob, store):
    channel = _start_channel(alice, title="Announcements", member_ids=[BOB])
    _send(alice, channel["id"], "Hello team")
    deleted = alice.post(f"/api/v1/messenger/conversations/{channel['id']}/hide")
    assert deleted.status_code == 200
    assert channel["id"] not in store.conversations
    assert alice.get("/api/v1/messenger/conversations").json()["conversations"] == []
    assert channel["id"] not in [
        c["id"] for c in bob.get("/api/v1/messenger/conversations").json()["conversations"]
    ]
    assert bob.get(f"/api/v1/messenger/conversations/{channel['id']}").status_code == 404

    recreated = alice.post("/api/v1/messenger/conversations", json={"kind": "channel", "title": "Announcements"})
    assert recreated.status_code == 201
    assert recreated.json()["title"] == "Announcements"
    assert recreated.json()["id"] != channel["id"]


def test_hidden_managed_channel_name_can_be_reused(alice, store):
    channel = _start_channel(alice, title="Announcements")
    for member in store.members:
        if member["conversation_id"] == channel["id"] and member["user_id"] == ALICE:
            member["hidden_at"] = "2026-12-24T00:00:00+00:00"
    recreated = alice.post("/api/v1/messenger/conversations", json={"kind": "channel", "title": "Announcements"})
    assert recreated.status_code == 201
    assert channel["id"] not in store.conversations
    assert recreated.json()["id"] != channel["id"]


def test_mute_stops_unread_badge_until_notifications_are_allowed(alice, bob):
    conv = _start_direct(alice, BOB)
    muted = bob.patch(
        f"/api/v1/messenger/conversations/{conv['id']}/preferences",
        json={"muted": True},
    )
    assert muted.status_code == 200
    assert muted.json()["muted"] is True
    _send(alice, conv["id"], "Ping")
    assert bob.get("/api/v1/messenger/unread-count").json()["count"] == 0
    listed = bob.get("/api/v1/messenger/conversations").json()["conversations"]
    assert listed[0]["muted"] is True
    assert listed[0]["unread_count"] == 1

    unmuted = bob.patch(
        f"/api/v1/messenger/conversations/{conv['id']}/preferences",
        json={"muted": False},
    )
    assert unmuted.status_code == 200
    assert unmuted.json()["muted"] is False
    assert bob.get("/api/v1/messenger/unread-count").json()["count"] == 1


def test_only_the_sender_can_edit_a_message(alice, bob):
    conv = _start_direct(alice, BOB)
    message = _send(alice, conv["id"], "helo")
    assert bob.patch(
        f"/api/v1/messenger/messages/{message['id']}", json={"body": "hijacked"}
    ).status_code == 403

    edited = alice.patch(f"/api/v1/messenger/messages/{message['id']}", json={"body": "  hello  "})
    assert edited.status_code == 200, edited.text
    assert edited.json()["body"] == "hello"
    assert edited.json()["edited"] is True
    assert edited.json()["edited_at"]

    listed = bob.get(f"/api/v1/messenger/conversations/{conv['id']}/messages").json()["messages"]
    assert listed[0]["body"] == "hello" and listed[0]["edited"] is True
    summary = bob.get("/api/v1/messenger/conversations").json()["conversations"][0]
    assert summary["last_message"]["body"] == "hello"

    assert alice.patch(
        f"/api/v1/messenger/messages/{message['id']}", json={"body": "   "}
    ).status_code == 400

    alice.delete(f"/api/v1/messenger/messages/{message['id']}")
    blocked = alice.patch(f"/api/v1/messenger/messages/{message['id']}", json={"body": "too late"})
    assert blocked.status_code == 400


def test_members_can_pin_and_unpin_chat_and_channel_messages(alice, bob):
    conv = _start_direct(alice, BOB)
    message = _send(alice, conv["id"], "Keep this handy")
    pinned = alice.post(f"/api/v1/messenger/messages/{message['id']}/pin", json={"pinned": True})
    assert pinned.status_code == 200, pinned.text
    assert pinned.json()["pinned"] is True
    assert pinned.json()["pinned_by"] == ALICE

    bob_page = bob.get(f"/api/v1/messenger/conversations/{conv['id']}/messages").json()
    assert bob_page["messages"][0]["pinned"] is True
    assert [row["id"] for row in bob_page["pins"]] == [message["id"]]

    unpinned = bob.post(f"/api/v1/messenger/messages/{message['id']}/pin", json={"pinned": False})
    assert unpinned.status_code == 200
    assert unpinned.json()["pinned"] is False
    assert bob.get(f"/api/v1/messenger/conversations/{conv['id']}/messages").json()["pins"] == []

    channel = _start_channel(alice, title="Technical Issues", member_ids=[BOB])
    welcome = _send(alice, channel["id"], "Welcome to Technical Issues")
    channel_pin = bob.post(f"/api/v1/messenger/messages/{welcome['id']}/pin", json={"pinned": True})
    assert channel_pin.status_code == 200
    assert channel_pin.json()["pinned"] is True
    pins = alice.get(f"/api/v1/messenger/conversations/{channel['id']}/messages").json()["pins"]
    assert pins[0]["body"] == "Welcome to Technical Issues"

    outsider = _client_for(CARA, "cara@example.com")
    # Cara is not a member of this direct chat.
    assert outsider.post(
        f"/api/v1/messenger/messages/{message['id']}/pin", json={"pinned": True}
    ).status_code == 404

    alice.delete(f"/api/v1/messenger/messages/{welcome['id']}")
    assert alice.get(f"/api/v1/messenger/conversations/{channel['id']}/messages").json()["pins"] == []
    blocked = bob.post(f"/api/v1/messenger/messages/{welcome['id']}/pin", json={"pinned": True})
    assert blocked.status_code == 400
