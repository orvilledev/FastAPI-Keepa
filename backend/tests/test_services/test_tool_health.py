"""Tool Health matching, occupancy grouping, and scoring."""

from datetime import datetime, timedelta, timezone

from app.services.tool_health import (
    aggregate_audit_by_tool,
    group_presence_by_tool,
    match_tool_for_audit,
    match_tool_for_route,
    score_health,
    summarize_tools,
    working_state_from_sources,
)


NOW = datetime(2026, 12, 22, 12, 0, tzinfo=timezone.utc)


def test_label_station_ii_is_not_counted_as_label_station():
    assert match_tool_for_route("/label-station-2") == "label-station-2"
    assert match_tool_for_route("/label-station") == "label-station"
    assert match_tool_for_route("/label-station/print") == "label-station"


def test_nested_job_and_shipment_routes_map_to_parent_tools():
    assert match_tool_for_route("/jobs/abc-123") == "express-jobs"
    assert match_tool_for_route("/reports/abc-123") == "express-jobs"
    assert match_tool_for_route("/daily-run/dnk") == "daily-runs"
    assert match_tool_for_route("/shipment-manager/ship-1") == "shipment-manager"


def test_audit_actions_and_unnamed_api_paths_map_to_tools():
    assert match_tool_for_audit("label_station.print", None) == "label-station"
    assert match_tool_for_audit("bin_counter.scan", "/api/v1/bin-counter/sessions/1/scan") == "bin-counter"
    assert match_tool_for_audit("post.fba_shipment_library_import", "/api/v1/fba-shipment-library/import") == "fba-order-checker"
    assert match_tool_for_audit(
        "fba_box_contents.stamp_obz2_carton_numbers",
        "/api/v1/fba-box-contents/stamp-obz2-carton-numbers",
    ) == "stamp-carton-numbers"


def test_presence_groups_open_active_and_idle_users():
    grouped = group_presence_by_tool(
        [
            {
                "path": "/label-station",
                "status": "active",
                "client_type": "electron",
                "display_name": "Ana",
                "email": "ana@example.com",
            },
            {
                "path": "/label-station",
                "status": "idle",
                "client_type": "web",
                "display_name": "Ben",
                "email": "ben@example.com",
            },
            {
                "path": "/dashboard",
                "status": "active",
                "client_type": "web",
                "display_name": "Cara",
                "email": "cara@example.com",
            },
        ]
    )
    station = grouped["label-station"]
    assert station["open_count"] == 2
    assert station["active_count"] == 1
    assert station["idle_count"] == 1
    assert station["electron_count"] == 1
    assert grouped["dashboard"]["open_count"] == 1


def test_audit_aggregation_counts_errors_and_recent_work():
    logs = [
        {
            "action": "bin_counter.scan",
            "path": "/api/v1/bin-counter/sessions/1/scan",
            "status_code": 200,
            "label": "Scanned an item in Bin Counter",
            "user_email": "ana@example.com",
            "created_at": (NOW - timedelta(seconds=30)).isoformat(),
        },
        {
            "action": "bin_counter.scan",
            "path": "/api/v1/bin-counter/sessions/1/scan",
            "status_code": 500,
            "label": "Scanned an item in Bin Counter (failed)",
            "detail": "Scan failed",
            "user_email": "ana@example.com",
            "created_at": (NOW - timedelta(minutes=10)).isoformat(),
        },
    ]
    grouped = aggregate_audit_by_tool(logs, now=NOW)
    stats = grouped["bin-counter"]
    assert stats["runs_24h"] == 2
    assert stats["errors_24h"] == 1
    assert stats["recent_work"] is True
    assert stats["last_failed"] is False
    assert stats["last_error"] == "Scan failed"


def test_health_scoring_prefers_down_over_degraded():
    status, percent, label = score_health(
        runs_24h=4,
        errors_24h=0,
        last_failed=False,
        stuck=True,
        dependency_down=False,
        client_side=False,
        app_healthy=True,
        has_any_signal=True,
    )
    assert status == "down"
    assert percent <= 20
    assert label == "Down"

    status, percent, label = score_health(
        runs_24h=10,
        errors_24h=1,
        last_failed=False,
        stuck=False,
        dependency_down=False,
        client_side=False,
        app_healthy=True,
        has_any_signal=True,
    )
    assert (status, percent, label) == ("healthy", 100, "Healthy")

    status, percent, label = score_health(
        runs_24h=10,
        errors_24h=1,
        last_failed=True,
        stuck=False,
        dependency_down=False,
        client_side=False,
        app_healthy=True,
        has_any_signal=True,
    )
    assert status == "degraded"
    assert 35 <= percent <= 72

    status, percent, label = score_health(
        runs_24h=6,
        errors_24h=0,
        last_failed=False,
        stuck=False,
        dependency_down=False,
        client_side=False,
        app_healthy=True,
        has_any_signal=True,
    )
    assert (status, percent, label) == ("healthy", 100, "Healthy")


def test_stuck_express_jobs_are_flagged():
    working = working_state_from_sources(
        jobs=[
            {
                "job_name": "Express batch",
                "status": "processing",
                "created_at": (NOW - timedelta(hours=4)).isoformat(),
            }
        ],
        bin_sessions=[],
        dimensioner_latest=None,
        scheduler_running=True,
        now=NOW,
    )
    assert working["express-jobs"]["working"] is True
    assert working["express-jobs"]["stuck"] is True


def test_summary_lists_attention_tools():
    summary = summarize_tools(
        [
            {
                "id": "label-station",
                "name": "Label Station",
                "health_status": "healthy",
                "health_label": "Healthy",
                "health_percent": 100,
                "open_count": 1,
                "working": False,
                "stuck": False,
                "dependencies_down": [],
            },
            {
                "id": "express-jobs",
                "name": "Express Jobs",
                "health_status": "down",
                "health_label": "Down",
                "health_percent": 12,
                "open_count": 0,
                "working": True,
                "stuck": True,
                "last_error": None,
                "working_detail": "1 Express job(s) stuck",
                "dependencies_down": [],
            },
        ]
    )
    assert summary["healthy_count"] == 1
    assert summary["down_count"] == 1
    assert summary["in_use_count"] == 1
    assert summary["attention"][0]["id"] == "express-jobs"
