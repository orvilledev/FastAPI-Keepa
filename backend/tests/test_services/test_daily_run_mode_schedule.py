"""Automatic mode schedule selection for recurring Daily Runs."""
from datetime import date
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.scheduler import run_daily_job_for_category
from app.services.daily_run_mode_schedule import (
    ModeScheduleValidationError,
    group_run_days_by_time,
    resolve_mode_for_date,
    resolve_recipients_for_date,
    resolve_recurring_run_mode,
    validate_schedule_payload,
)


WEEKDAY_MODES = {
    "mon": "uploaded",
    "tue": "uploaded",
    "wed": "uploaded",
    "thu": "uploaded",
    "fri": "uploaded",
    "sat": "api",
    "sun": "api",
}


def test_weekday_schedule_switches_between_import_and_api():
    schedule = {"enabled": True, "weekday_modes": WEEKDAY_MODES, "date_overrides": []}
    # 2026-12-21 is Monday, 2026-12-25 Friday, 2026-12-26 Saturday, 2026-12-27 Sunday.
    assert resolve_mode_for_date(schedule, date(2026, 12, 21), "api") == "uploaded"
    assert resolve_mode_for_date(schedule, date(2026, 12, 25), "api") == "uploaded"
    assert resolve_mode_for_date(schedule, date(2026, 12, 26), "uploaded") == "api"
    assert resolve_mode_for_date(schedule, date(2026, 12, 27), "uploaded") == "api"
    assert resolve_mode_for_date(schedule, date(2026, 12, 28), "api") == "uploaded"


def test_disabled_schedule_keeps_manual_mode():
    schedule = {"enabled": False, "weekday_modes": WEEKDAY_MODES, "date_overrides": []}
    assert resolve_mode_for_date(schedule, date(2026, 12, 26), "uploaded") == "uploaded"
    assert resolve_mode_for_date(None, date(2026, 12, 21), "api") == "api"


def test_date_override_takes_priority_over_weekday():
    schedule = {
        "enabled": True,
        "weekday_modes": WEEKDAY_MODES,
        "date_overrides": [{"date": "2026-12-25", "mode": "api"}],
    }
    assert resolve_mode_for_date(schedule, date(2026, 12, 25), "uploaded") == "api"
    assert resolve_mode_for_date(schedule, date(2026, 12, 24), "api") == "uploaded"


def test_custom_weekday_times_group_run_days():
    weekday_times = {
        "sat": {"custom": True, "hour": 21, "minute": 30},
        "sun": {"custom": True, "hour": 21, "minute": 30},
    }
    groups = group_run_days_by_time("daily", [], weekday_times, 20, 0)
    assert groups[(20, 0)] == ["mon", "tue", "wed", "thu", "fri"]
    assert groups[(21, 30)] == ["sat", "sun"]


def test_weekday_without_custom_time_keeps_vendor_time():
    groups = group_run_days_by_time("custom_days", ["mon", "wed"], {}, 7, 15)
    assert groups == {(7, 15): ["mon", "wed"]}


def test_validation_accepts_custom_weekday_times_and_rejects_bad_clock():
    payload = validate_schedule_payload(
        True,
        WEEKDAY_MODES,
        [],
        weekday_times={
            day: (
                {"custom": True, "hour": 18, "minute": 45}
                if day == "fri"
                else {"custom": False, "hour": None, "minute": None}
            )
            for day in WEEKDAY_MODES
        },
    )
    assert payload["weekday_times"]["fri"] == {"custom": True, "hour": 18, "minute": 45}
    assert payload["weekday_times"]["mon"]["custom"] is False

    with pytest.raises(ModeScheduleValidationError):
        validate_schedule_payload(
            True,
            WEEKDAY_MODES,
            [],
            weekday_times={
                day: {"custom": True, "hour": 24, "minute": 0}
                for day in WEEKDAY_MODES
            },
        )


def test_validation_rejects_bad_mode_and_duplicate_dates():
    with pytest.raises(ModeScheduleValidationError):
        validate_schedule_payload(True, {**WEEKDAY_MODES, "mon": "other"}, [])
    with pytest.raises(ModeScheduleValidationError):
        validate_schedule_payload(
            True,
            WEEKDAY_MODES,
            [
                {"date": "2026-12-25", "mode": "api"},
                {"date": "2026-12-25", "mode": "uploaded"},
            ],
        )


def test_weekday_and_date_recipients_override_vendor_recipients():
    schedule = {
        "enabled": False,
        "weekday_modes": WEEKDAY_MODES,
        "weekday_recipients": {
            "mon": {
                "custom": True,
                "email_recipients": "monday@example.com",
                "email_bcc_recipients": "bcc@example.com",
            },
            "fri": {
                "custom": True,
                "email_recipients": "friday@example.com",
                "email_bcc_recipients": "",
            },
        },
        "date_overrides": [
            {
                "date": "2026-12-25",
                "mode": "api",
                "custom_recipients": True,
                "email_recipients": "holiday@example.com",
                "email_bcc_recipients": "",
            }
        ],
    }
    assert resolve_recipients_for_date(schedule, date(2026, 12, 21), "vendor@example.com", None) == (
        "monday@example.com",
        "bcc@example.com",
        "weekday",
    )
    assert resolve_recipients_for_date(schedule, date(2026, 12, 25), "vendor@example.com", None) == (
        "holiday@example.com",
        None,
        "date",
    )
    assert resolve_recipients_for_date(schedule, date(2026, 12, 22), "vendor@example.com", "copy@example.com") == (
        "vendor@example.com",
        "copy@example.com",
        "vendor",
    )


def test_custom_empty_recipient_list_is_kept_empty():
    schedule = {
        "weekday_recipients": {
            "mon": {"custom": True, "email_recipients": "", "email_bcc_recipients": ""},
        },
        "date_overrides": [],
    }
    assert resolve_recipients_for_date(schedule, date(2026, 12, 21), "vendor@example.com", None) == (
        None,
        None,
        "weekday",
    )


def test_validation_keeps_custom_recipients():
    payload = validate_schedule_payload(
        False,
        WEEKDAY_MODES,
        [{
            "date": "2026-12-25",
            "mode": "api",
            "custom_recipients": True,
            "email_recipients": "Holiday@Example.com",
            "email_bcc_recipients": "",
        }],
        {
            "mon": {
                "custom": True,
                "email_recipients": "monday@example.com, shared@example.com",
                "email_bcc_recipients": "shared@example.com",
            }
        },
    )
    assert payload["date_overrides"][0]["custom_recipients"] is True
    assert payload["date_overrides"][0]["email_recipients"] == "holiday@example.com"
    assert payload["weekday_recipients"]["mon"]["email_recipients"] == "monday@example.com"
    assert payload["weekday_recipients"]["mon"]["email_bcc_recipients"] == "shared@example.com"
    assert payload["weekday_recipients"]["tue"]["custom"] is False


def test_missing_storage_keeps_manual_mode():
    db = MagicMock()
    db.table.return_value.select.return_value.eq.return_value.limit.return_value.execute.side_effect = RuntimeError(
        "Could not find the table 'public.daily_run_mode_schedules' in the schema cache"
    )
    from datetime import datetime

    assert resolve_recurring_run_mode(db, "dnk", "uploaded", datetime(2026, 12, 26, 6, 0)) == "uploaded"


class _FakeQuery:
    def __init__(self, db, table_name):
        self.db = db
        self.table_name = table_name

    def select(self, *_args, **_kwargs):
        return self

    def eq(self, *_args, **_kwargs):
        return self

    def limit(self, *_args, **_kwargs):
        return self

    def order(self, *_args, **_kwargs):
        return self

    def insert(self, payload):
        self.db.inserts.append((self.table_name, payload))
        return self

    def update(self, payload):
        self.db.updates.append((self.table_name, payload))
        return self

    def execute(self):
        self.db.tables_hit.append(self.table_name)
        if self.table_name == "scheduler_settings":
            return SimpleNamespace(data=[{
                "input_mode": self.db.input_mode,
                "email_recipients": None,
                "uploaded_wait_timeout_seconds": 0,
            }])
        if self.table_name == "daily_run_mode_schedules":
            return SimpleNamespace(data=[{
                "category": "dnk",
                "enabled": self.db.schedule_enabled,
                "weekday_modes": {day: "uploaded" for day in ("mon", "tue", "wed", "thu", "fri", "sat", "sun")},
                "date_overrides": [],
            }])
        if self.table_name == "scheduler_uploaded_reports":
            return SimpleNamespace(data=[])
        if self.table_name == "profiles":
            return SimpleNamespace(data=[{"id": "00000000-0000-0000-0000-000000000001"}])
        return SimpleNamespace(data=[])


class _FakeDB:
    def __init__(self, input_mode="api", schedule_enabled=True):
        self.input_mode = input_mode
        self.schedule_enabled = schedule_enabled
        self.tables_hit = []
        self.inserts = []
        self.updates = []

    def table(self, name):
        return _FakeQuery(self, name)


@pytest.mark.asyncio
async def test_recurring_run_uses_automatic_schedule_without_changing_saved_mode():
    db = _FakeDB(input_mode="api", schedule_enabled=True)
    with patch("app.scheduler.create_notification", return_value=None), patch(
        "app.scheduler.BatchProcessor", return_value=SimpleNamespace()
    ), patch("app.scheduler.get_supabase", return_value=db), patch(
        "app.scheduler.UPCRepository", return_value=MagicMock()
    ), patch(
        "app.scheduler.fail_abandoned_uploaded_daily_jobs"
    ), patch(
        "app.scheduler.scheduled_uploaded_run_completed_today", return_value=False
    ), patch(
        "app.scheduler.uploaded_daily_run_in_progress", return_value=False
    ), patch(
        "app.scheduler.try_claim_scheduled_uploaded_run", return_value=True
    ), patch(
        "app.scheduler.release_scheduled_uploaded_run_claim"
    ):
        await run_daily_job_for_category("dnk", apply_mode_schedule=True)

    assert "scheduler_uploaded_reports" in db.tables_hit
    assert not any(table == "scheduler_settings" for table, _ in db.updates)


@pytest.mark.asyncio
async def test_non_recurring_call_ignores_automatic_schedule():
    db = _FakeDB(input_mode="api", schedule_enabled=True)
    upc_repo = MagicMock()
    upc_repo.get_all_upc_codes.return_value = []
    with patch("app.scheduler.create_notification", return_value=None), patch(
        "app.scheduler.BatchProcessor", return_value=SimpleNamespace()
    ), patch("app.scheduler.get_supabase", return_value=db), patch(
        "app.scheduler.UPCRepository", return_value=upc_repo
    ), patch(
        "app.scheduler.api_keepa_exclusive_start"
    ) as exclusive:
        exclusive.return_value.__aenter__ = AsyncMock(return_value=None)
        exclusive.return_value.__aexit__ = AsyncMock(return_value=None)
        await run_daily_job_for_category("dnk")

    assert "daily_run_mode_schedules" not in db.tables_hit
    assert "scheduler_uploaded_reports" not in db.tables_hit


@pytest.mark.asyncio
async def test_forced_import_rerun_ignores_automatic_schedule():
    db = _FakeDB(input_mode="api", schedule_enabled=True)
    with patch("app.scheduler.create_notification", return_value=None), patch(
        "app.scheduler.BatchProcessor", return_value=SimpleNamespace()
    ), patch("app.scheduler.get_supabase", return_value=db), patch(
        "app.scheduler.UPCRepository", return_value=MagicMock()
    ):
        await run_daily_job_for_category(
            "dnk",
            forced_input_mode="uploaded",
            apply_mode_schedule=True,
        )

    assert "daily_run_mode_schedules" not in db.tables_hit
    assert "scheduler_uploaded_reports" in db.tables_hit
