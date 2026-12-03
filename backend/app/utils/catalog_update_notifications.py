"""Superadmin-only in-app notifications for Manage UPCs / Manage MAP catalog changes."""
from __future__ import annotations

import logging
from typing import Any, Dict, Optional

from supabase import Client

from app.services.audit_log_service import display_name_for_user
from app.utils.notifications import create_team_feed_notifications_for_superadmins

logger = logging.getLogger(__name__)


def _actor_label(db: Client, current_user: dict) -> str:
    name = display_name_for_user(current_user, db)
    if name:
        return name
    email = (current_user.get("email") or "").strip()
    return email or "Someone"


def _vendor_label(vendor: Optional[str]) -> str:
    code = (vendor or "").strip()
    if not code:
        return "all vendors"
    return code.upper()


def _format_count(n: int) -> str:
    return f"{int(n):,}"


def _count_change_phrase(
    *,
    noun_singular: str,
    noun_plural: str,
    added: int = 0,
    removed: int = 0,
    replaced: int = 0,
) -> str:
    parts = []
    if added > 0:
        label = noun_singular if added == 1 else noun_plural
        parts.append(f"added {_format_count(added)} {label}")
    if removed > 0:
        label = noun_singular if removed == 1 else noun_plural
        parts.append(f"removed {_format_count(removed)} {label}")
    if replaced > 0 and added == 0 and removed == 0:
        label = "price" if replaced == 1 else "prices"
        parts.append(f"replaced {_format_count(replaced)} existing {label}")
    elif replaced > 0:
        label = "price" if replaced == 1 else "prices"
        parts.append(f"replaced {_format_count(replaced)} {label}")
    if not parts:
        return "made no net count change"
    if len(parts) == 1:
        return parts[0]
    if len(parts) == 2:
        return f"{parts[0]} and {parts[1]}"
    return ", ".join(parts[:-1]) + f", and {parts[-1]}"


def notify_upc_catalog_updated(
    db: Client,
    current_user: dict,
    *,
    vendor: Optional[str],
    previous_count: int,
    new_count: int,
    added: int = 0,
    removed: int = 0,
) -> None:
    """Best-effort superadmin-only notification after a Manage UPCs add/delete."""
    try:
        if added <= 0 and removed <= 0 and previous_count == new_count:
            return
        actor = _actor_label(db, current_user)
        vendor_label = _vendor_label(vendor)
        change = _count_change_phrase(
            noun_singular="UPC",
            noun_plural="UPCs",
            added=max(0, added),
            removed=max(0, removed),
        )
        title = f"Manage UPCs updated: {vendor_label}"
        message = (
            f"{actor} updated Manage UPCs for {vendor_label}: {change}. "
            f"Previous: {_format_count(previous_count)} → now {_format_count(new_count)}."
        )
        metadata: Dict[str, Any] = {
            "actor_name": actor,
            "actor_email": (current_user.get("email") or "").strip() or None,
            "vendor": (vendor or "").strip().lower() or None,
            "added": int(max(0, added)),
            "removed": int(max(0, removed)),
            "previous_count": int(previous_count),
            "new_count": int(new_count),
            "audience": "superadmin",
        }
        action_url = (
            f"/upcs?category={vendor.strip().lower()}"
            if vendor and str(vendor).strip()
            else "/manage-upcs"
        )
        create_team_feed_notifications_for_superadmins(
            db,
            notification_type="upc_catalog_updated",
            title=title,
            message=message,
            priority="info",
            related_type="upc_catalog",
            metadata=metadata,
            action_label="Open Manage UPCs",
            action_url=action_url,
        )
    except Exception as exc:  # noqa: BLE001 — never fail the catalog write
        logger.warning("Failed to create Manage UPCs catalog notification: %s", exc, exc_info=True)


def notify_map_catalog_updated(
    db: Client,
    current_user: dict,
    *,
    vendor: Optional[str],
    previous_count: int,
    new_count: int,
    added: int = 0,
    removed: int = 0,
    replaced: int = 0,
) -> None:
    """Best-effort superadmin-only notification after a Manage MAP add/delete."""
    try:
        if (
            added <= 0
            and removed <= 0
            and replaced <= 0
            and previous_count == new_count
        ):
            return
        actor = _actor_label(db, current_user)
        vendor_label = _vendor_label(vendor)
        change = _count_change_phrase(
            noun_singular="MAP entry",
            noun_plural="MAP entries",
            added=max(0, added),
            removed=max(0, removed),
            replaced=max(0, replaced),
        )
        title = f"Manage MAP updated: {vendor_label}"
        message = (
            f"{actor} updated Manage MAP for {vendor_label}: {change}. "
            f"Previous: {_format_count(previous_count)} → now {_format_count(new_count)}."
        )
        metadata: Dict[str, Any] = {
            "actor_name": actor,
            "actor_email": (current_user.get("email") or "").strip() or None,
            "vendor": (vendor or "").strip().lower() or None,
            "added": int(max(0, added)),
            "removed": int(max(0, removed)),
            "replaced": int(max(0, replaced)),
            "previous_count": int(previous_count),
            "new_count": int(new_count),
            "audience": "superadmin",
        }
        create_team_feed_notifications_for_superadmins(
            db,
            notification_type="map_catalog_updated",
            title=title,
            message=message,
            priority="info",
            related_type="map_catalog",
            metadata=metadata,
            action_label="Open Manage MAP",
            action_url="/map",
        )
    except Exception as exc:  # noqa: BLE001 — never fail the catalog write
        logger.warning("Failed to create Manage MAP catalog notification: %s", exc, exc_info=True)
