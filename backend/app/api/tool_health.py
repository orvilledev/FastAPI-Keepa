"""Tool occupancy and health snapshot for superadmin, Stephanie, and Sunshine."""
from __future__ import annotations

import asyncio
import logging

from fastapi import APIRouter, Depends
from supabase import Client

from app.database import get_supabase
from app.dependencies import get_tool_health_user
from app.services.keepa_client import MultiKeyKeepaClient
from app.services.tool_health_snapshot import assemble_snapshot, collect_database_snapshot
from app.utils.error_handler import handle_api_errors

logger = logging.getLogger(__name__)

router = APIRouter()


async def _keepa_status() -> dict:
    try:
        return await MultiKeyKeepaClient.fetch_product_pool_token_status()
    except Exception as exc:
        logger.warning("tool health Keepa token fetch failed: %s", exc)
        return {"keys": [], "pool_size": 0, "error": "Keepa token meters unavailable"}


@router.get("/admin/tool-health")
@handle_api_errors("load tool health")
async def get_tool_health(
    _current_user: dict = Depends(get_tool_health_user),
    db: Client = Depends(get_supabase),
):
    """Live occupancy and health for every tracked tool. Superadmin, Stephanie, and Sunshine."""
    keepa_task = asyncio.create_task(_keepa_status())
    db_snapshot = await asyncio.to_thread(collect_database_snapshot, db)
    keepa = await keepa_task
    return assemble_snapshot(db_snapshot, keepa)
