"""FastAPI dependencies."""
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from supabase import Client
from app.database import get_supabase
from app.config import settings
from app.maintenance import is_maintenance_active_for_client
from uuid import UUID
import httpx
import logging
from app.utils.jwt_utils import get_jwt_aal, get_jwt_iat
from app.force_logout import SIGNED_OUT_BY_ADMIN_DETAIL, token_was_force_logged_out
from app.constants.warehouse_stations import FLOOR_STATION_EMAILS
from app.services.audit_log_service import client_type_from_request

logger = logging.getLogger(__name__)

security = HTTPBearer()

WAREHOUSE_ROLE = "warehouse"

# MFA-exempt shared stations: Label Station only (password-only login, no full Keepa access).
MFA_EXEMPT_STATION_GRANTS: dict[str, object] = {
    "is_active": True,
    "role": WAREHOUSE_ROLE,
    "has_keepa_access": False,
    "can_run_jobs": False,
}

# Back-compat alias for auth approval paths that import MFA_EXEMPT_ACCESS_GRANTS.
MFA_EXEMPT_ACCESS_GRANTS = MFA_EXEMPT_STATION_GRANTS


def is_mfa_exempt_user(current_user: dict) -> bool:
    """Return True when this account skips TOTP MFA (password-only sign-in)."""
    user_email = (current_user.get("email") or "").strip().lower()
    return user_email in set(settings.mfa_exempt_emails_list)


def is_warehouse_role(profile: dict) -> bool:
    """True when the profile is restricted to Label Station and general pages."""
    return (profile.get("role") or "").lower() == WAREHOUSE_ROLE


def ensure_mfa_exempt_profile_access(
    db: Client, user_data: dict, profile: dict
) -> dict:
    """Persist warehouse-station access for MFA-exempt accounts (Label Station only)."""
    if not is_mfa_exempt_user(user_data):
        return profile

    updates: dict[str, object] = {}
    for key, value in MFA_EXEMPT_STATION_GRANTS.items():
        if profile.get(key) != value:
            updates[key] = value

    if not updates:
        return profile

    from datetime import datetime

    updates["updated_at"] = datetime.utcnow().isoformat()
    user_id = profile.get("id") or user_data.get("id")
    response = db.table("profiles").update(updates).eq("id", user_id).execute()
    if response.data:
        return response.data[0]
    return {**profile, **updates}


def _ensure_profile_row_for_access(db: Client, user_data: dict) -> dict:
    """Ensure a profile exists for access checks; new signups default to inactive pending approval."""
    from datetime import datetime

    user_id = user_data.get("id")
    user_email = (user_data.get("email") or "").lower()
    response = db.table("profiles").select("*").eq("id", user_id).execute()
    if response.data:
        return ensure_mfa_exempt_profile_access(db, user_data, response.data[0])

    is_legacy_superadmin = user_email == "orvillebarba@gmail.com"
    profile_data = {
        "id": user_id,
        "email": user_data.get("email"),
        "role": "superadmin" if is_legacy_superadmin else "user",
        "is_active": True if is_legacy_superadmin else False,
        "has_keepa_access": True if is_legacy_superadmin else False,
        "can_manage_tools": True if is_legacy_superadmin else False,
        "can_assign_tasks": True if is_legacy_superadmin else False,
        "created_at": datetime.utcnow().isoformat(),
        "updated_at": datetime.utcnow().isoformat(),
    }
    if is_mfa_exempt_user(user_data):
        profile_data.update(MFA_EXEMPT_STATION_GRANTS)
    created = db.table("profiles").insert(profile_data).execute()
    if created.data:
        return created.data[0]

    retry = db.table("profiles").select("*").eq("id", user_id).execute()
    if retry.data:
        return ensure_mfa_exempt_profile_access(db, user_data, retry.data[0])
    return profile_data


async def get_current_user(
    credentials: HTTPAuthorizationCredentials = Depends(security),
    db: Client = Depends(get_supabase)
) -> dict:
    """Verify JWT token and return current user."""
    token = credentials.credentials
    
    try:
        # Verify token with Supabase by making HTTP request to auth endpoint
        auth_url = f"{settings.supabase_url}/auth/v1/user"
        headers = {
            "Authorization": f"Bearer {token}",
            "apikey": settings.supabase_key,
        }
        
        async with httpx.AsyncClient() as client:
            response = await client.get(auth_url, headers=headers, timeout=10.0)
            
            if response.status_code != 200:
                logger.warning(f"Supabase auth returned status {response.status_code}: {response.text}")
                raise HTTPException(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    detail="Invalid authentication credentials",
                )
            
            user_data = response.json()
            if not user_data or "id" not in user_data:
                logger.warning("Invalid user data from Supabase auth")
                raise HTTPException(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    detail="Invalid authentication credentials",
                )

            if token_was_force_logged_out(str(user_data.get("id") or ""), get_jwt_iat(token)):
                raise HTTPException(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    detail=SIGNED_OUT_BY_ADMIN_DETAIL,
                )
            
            import asyncio
            profile = await asyncio.to_thread(_ensure_profile_row_for_access, db, user_data)
            is_active = profile.get("is_active", False)
            user_email = (user_data.get("email") or "").lower()
            role = (profile.get("role") or "").lower()
            is_superadmin = user_email == "orvillebarba@gmail.com" or role == "superadmin"
            if not is_active and not is_superadmin and not is_mfa_exempt_user(user_data):
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Your account is pending superadmin approval.",
                )

            mfa_enabled = bool(profile.get("mfa_enabled", False))
            token_aal = get_jwt_aal(token)
            if mfa_enabled and token_aal != "aal2" and not is_mfa_exempt_user(user_data):
                raise HTTPException(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    detail="MFA verification required",
                )

            return user_data
    except HTTPException:
        raise
    except httpx.TimeoutException:
        logger.error("Timeout connecting to Supabase auth")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Authentication service unavailable",
        )
    except Exception as e:
        # Log the actual error for debugging
        logger.error(f"Authentication error: {type(e).__name__}: {str(e)}", exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid authentication credentials",
        )


def get_admin_user(
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase)
) -> dict:
    """Verify user is admin."""
    # Check user role in profiles table
    profile_response = db.table("profiles").select("role").eq("id", current_user["id"]).execute()
    
    if not profile_response.data or profile_response.data[0].get("role") != "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not enough permissions"
        )
    
    return current_user


def is_superadmin_user(current_user: dict, db: Client) -> bool:
    """True if this user may perform superadmin-only actions (legacy email or profiles.role)."""
    user_email = (current_user.get("email") or "").lower()
    if user_email == "orvillebarba@gmail.com":
        return True
    profile_response = db.table("profiles").select("role").eq("id", current_user["id"]).execute()
    if profile_response.data and profile_response.data[0].get("role") == "superadmin":
        return True
    return False


def get_superadmin_user(
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase)
) -> dict:
    """Verify user is superadmin (legacy email or profiles.role = superadmin)."""
    if not is_superadmin_user(current_user, db):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only superadmin can perform this action"
        )

    return current_user


_DEFAULT_BIN_COUNTER_BLOCKED = frozenset(
    {
        "hello@warehouserepublic.com",
    }
)


_TOOL_HEALTH_ALLOWED = frozenset(
    {
        "stephanie@metroshoewarehouse.com",
        "sunshine@metroshoewarehouse.com",
    }
)

_PACK_LIST_MANIFEST_ALLOWED = frozenset(
    {
        "stephanie@metroshoewarehouse.com",
        "sunshine@metroshoewarehouse.com",
    }
)

_GRADE_RESELL_ALLOWED = frozenset(
    {
        "stephanie@metroshoewarehouse.com",
        "sunshine@metroshoewarehouse.com",
    }
)


def is_tool_health_allowed_user(current_user: dict, db: Client) -> bool:
    """True for superadmin or Stephanie and Sunshine (Tool Health)."""
    if is_superadmin_user(current_user, db):
        return True
    email = (current_user.get("email") or "").strip().lower()
    return bool(email) and email in _TOOL_HEALTH_ALLOWED


def get_tool_health_user(
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase),
) -> dict:
    """Verify user may view Tool Health."""
    if not is_tool_health_allowed_user(current_user, db):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Tool Health is restricted to authorized users",
        )
    return current_user


def is_pack_list_manifest_allowed_user(current_user: dict, db: Client) -> bool:
    """True for superadmin or Stephanie and Sunshine (Pack List and Manifest Generator)."""
    if is_superadmin_user(current_user, db):
        return True
    email = (current_user.get("email") or "").strip().lower()
    return bool(email) and email in _PACK_LIST_MANIFEST_ALLOWED


def get_pack_list_manifest_user(
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase),
) -> dict:
    """Verify user may use Pack List and Manifest Generator."""
    if not is_pack_list_manifest_allowed_user(current_user, db):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Pack List and Manifest Generator is restricted to authorized users",
        )
    return current_user


def is_grade_resell_allowed_user(current_user: dict, db: Client) -> bool:
    """True for superadmin or Stephanie and Sunshine (Grade & Resell SKUs)."""
    if is_superadmin_user(current_user, db):
        return True
    email = (current_user.get("email") or "").strip().lower()
    return bool(email) and email in _GRADE_RESELL_ALLOWED


def get_grade_resell_user(
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase),
) -> dict:
    """Verify user may use Grade & Resell SKUs."""
    if not is_grade_resell_allowed_user(current_user, db):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Grade & Resell SKUs is restricted to authorized users",
        )
    return current_user


def is_bin_counter_allowed_user(current_user: dict, db: Client) -> bool:
    """True for signed-in users except Hello@warehouserepublic."""
    email = (current_user.get("email") or "").strip().lower()
    blocked = set(settings.bin_counter_blocked_emails_list) or set(
        _DEFAULT_BIN_COUNTER_BLOCKED
    )
    if email in blocked:
        return False
    if is_superadmin_user(current_user, db):
        return True
    return bool(email)


def get_bin_counter_user(
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase),
) -> dict:
    """Verify user may use Bin Counter."""
    if not is_bin_counter_allowed_user(current_user, db):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Bin Counter is not available for this account",
        )
    return current_user


def is_purchase_price_catalog_allowed_user(current_user: dict, db: Client) -> bool:
    """Same access as Bin Counter: every signed-in user except Hello@warehouserepublic."""
    return is_bin_counter_allowed_user(current_user, db)


def get_purchase_price_catalog_user(
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase),
) -> dict:
    """Verify user may use the Purchase Price Catalog."""
    if not is_purchase_price_catalog_allowed_user(current_user, db):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Purchase Price Catalog is not available for this account",
        )
    return current_user


def is_gr_catalog_allowed_user(current_user: dict, db: Client) -> bool:
    """Same access as Grade & Resell SKUs, the page the GRS Catalog lives in."""
    return is_grade_resell_allowed_user(current_user, db)


def get_gr_catalog_user(
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase),
) -> dict:
    """Verify user may use the GRS Catalog."""
    if not is_gr_catalog_allowed_user(current_user, db):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="GRS Catalog is not available for this account",
        )
    return current_user


def is_master_sheet_allowed_user(current_user: dict, db: Client) -> bool:
    """True for superadmin or emails on the Master Sheet allowlist."""
    if is_superadmin_user(current_user, db):
        return True
    email = (current_user.get("email") or "").strip().lower()
    if not email:
        return False
    allowed = set(settings.master_sheet_allowed_emails_list)
    return email in allowed


def get_master_sheet_user(
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase),
) -> dict:
    """Verify user may use the Master Sheet generate/download tool."""
    if not is_master_sheet_allowed_user(current_user, db):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Master Sheet is restricted to authorized users",
        )
    return current_user


_DEFAULT_FREIGHT_CLASS_BLOCKED = frozenset(
    {
        "hello@warehouserepublic.com",
    }
)


def is_freight_class_allowed_user(current_user: dict, db: Client) -> bool:
    """True for signed-in users except Hello@warehouserepublic."""
    email = (current_user.get("email") or "").strip().lower()
    blocked = set(settings.freight_class_blocked_emails_list) or set(
        _DEFAULT_FREIGHT_CLASS_BLOCKED
    )
    if email in blocked:
        return False
    if is_superadmin_user(current_user, db):
        return True
    return bool(email)


def get_freight_class_user(
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase),
) -> dict:
    """Verify user may use the Freight Class Calculator."""
    if not is_freight_class_allowed_user(current_user, db):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Freight Class Calculator is not available for this account",
        )
    return current_user


_DEFAULT_DIMENSIONER_BLOCKED = frozenset(
    {
        "hello@warehouserepublic.com",
    }
)


def is_dimensioner_allowed_user(current_user: dict, db: Client) -> bool:
    """True for signed-in users except Hello@warehouserepublic."""
    email = (current_user.get("email") or "").strip().lower()
    blocked = set(settings.dimensioner_blocked_emails_list) or set(
        _DEFAULT_DIMENSIONER_BLOCKED
    )
    if email in blocked:
        return False
    if is_superadmin_user(current_user, db):
        return True
    return bool(email)


def get_dimensioner_user(
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase),
) -> dict:
    """Verify user may use the Dimensioner page."""
    if not is_dimensioner_allowed_user(current_user, db):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Dimensioner is not available for this account",
        )
    return current_user


_DEFAULT_FBA_ORDER_CHECKER_BLOCKED = frozenset({"hello@warehouserepublic.com"})


def is_fba_order_checker_allowed_user(current_user: dict, db: Client) -> bool:
    """True for signed-in users except Hello@warehouserepublic."""
    email = (current_user.get("email") or "").strip().lower()
    if email in _DEFAULT_FBA_ORDER_CHECKER_BLOCKED:
        return False
    if is_superadmin_user(current_user, db):
        return True
    return bool(email)


def get_fba_order_checker_user(
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase),
) -> dict:
    """Verify user may use FBA Order Checker."""
    if not is_fba_order_checker_allowed_user(current_user, db):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="FBA Order Checker is not available for this account",
        )
    return current_user


def is_old_skus_allowed_user(current_user: dict, db: Client) -> bool:
    """True for superadmin or emails on the Old SKUs catalog allowlist."""
    if is_superadmin_user(current_user, db):
        return True
    email = (current_user.get("email") or "").strip().lower()
    if not email:
        return False
    allowed = set(settings.old_skus_allowed_emails_list)
    return email in allowed


def get_old_skus_user(
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase),
) -> dict:
    """Verify user may use the Old SKUs catalog."""
    if not is_old_skus_allowed_user(current_user, db):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Old SKUs catalog is restricted to authorized users",
        )
    return current_user


def is_team_chat_allowed_user(current_user: dict, db: Client) -> bool:
    """True for superadmin or emails on the Team Chat allowlist (everyone when it is empty)."""
    allowed = settings.team_chat_allowed_emails_list
    if not allowed:
        return True
    email = (current_user.get("email") or "").strip().lower()
    if email and email in allowed:
        return True
    return is_superadmin_user(current_user, db)


def get_team_chat_user(
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase),
) -> dict:
    """Verify user may use Team Chat."""
    if not is_team_chat_allowed_user(current_user, db):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Team Chat is not available for this account yet",
        )
    return current_user


def is_fba_box_contents_allowed_user(current_user: dict, db: Client) -> bool:
    """True for superadmin or emails on the FBA Box Contents allowlist."""
    if is_superadmin_user(current_user, db):
        return True
    email = (current_user.get("email") or "").strip().lower()
    if not email:
        return False
    allowed = set(settings.fba_box_contents_allowed_emails_list)
    return email in allowed


def get_fba_box_contents_user(
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase),
) -> dict:
    """Verify user may use the FBA Box Contents tool."""
    if not is_fba_box_contents_allowed_user(current_user, db):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="FBA Box Contents is restricted to authorized users",
        )
    return current_user


_SHIPMENT_MANAGER_BLOCKED = frozenset(
    {
        "hello@warehouserepublic.com",
        *FLOOR_STATION_EMAILS,
    }
)

_LABEL_FORMAT_CHECKER_BLOCKED = frozenset(
    {
        "hello@warehouserepublic.com",
    }
)

_DEFAULT_LTL_LABEL_FORMAT_CHECKER_BLOCKED = frozenset(
    {
        "hello@warehouserepublic.com",
    }
)


def is_shipment_manager_allowed_user(current_user: dict) -> bool:
    """True for every signed-in account except Hello and the floor stations."""
    email = (current_user.get("email") or "").strip().lower()
    return bool(email) and email not in _SHIPMENT_MANAGER_BLOCKED


def get_shipment_manager_user(
    current_user: dict = Depends(get_current_user),
) -> dict:
    """Verify user may open Shipment Manager."""
    if not is_shipment_manager_allowed_user(current_user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Shipment Manager is not available for this account",
        )
    return current_user


def is_label_format_checker_allowed_user(current_user: dict) -> bool:
    """True for every signed-in account except Hello@warehouserepublic."""
    email = (current_user.get("email") or "").strip().lower()
    return bool(email) and email not in _LABEL_FORMAT_CHECKER_BLOCKED


def get_label_format_checker_user(
    current_user: dict = Depends(get_current_user),
) -> dict:
    """Verify user may use SPD Label Format Checker."""
    if not is_label_format_checker_allowed_user(current_user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="SPD Label Format Checker is not available for this account",
        )
    return current_user


def is_ltl_label_format_checker_allowed_user(current_user: dict, db: Client) -> bool:
    """True for signed-in users except Hello@warehouserepublic."""
    email = (current_user.get("email") or "").strip().lower()
    blocked = set(settings.ltl_label_format_checker_blocked_emails_list) or set(
        _DEFAULT_LTL_LABEL_FORMAT_CHECKER_BLOCKED
    )
    if email in blocked:
        return False
    if is_superadmin_user(current_user, db):
        return True
    return bool(email)


def get_ltl_label_format_checker_user(
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase),
) -> dict:
    """Verify user may use LTL Label Format Checker."""
    if not is_ltl_label_format_checker_allowed_user(current_user, db):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="LTL Label Format Checker is not available for this account",
        )
    return current_user


def get_keepa_access_user(
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase)
) -> dict:
    """Verify user has MSW Overwatch access (has_keepa_access = true)."""
    # Check user's Keepa access in profiles table
    profile_response = db.table("profiles").select("has_keepa_access, role").eq("id", current_user["id"]).execute()
    
    if not profile_response.data:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied"
        )
    
    profile = profile_response.data[0]
    has_keepa_access = profile.get("has_keepa_access", False)
    is_admin = profile.get("role") == "admin"
    
    if not has_keepa_access and not is_admin:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="MSW Overwatch access required"
        )
    
    return current_user


def get_label_station_user(
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase)
) -> dict:
    """Verify user may use Label Station (warehouse role or full Keepa access)."""
    profile_response = db.table("profiles").select("has_keepa_access, role").eq("id", current_user["id"]).execute()

    if not profile_response.data:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied"
        )

    profile = profile_response.data[0]
    has_keepa_access = profile.get("has_keepa_access", False)
    role = (profile.get("role") or "").lower()
    is_admin = role == "admin"

    if (
        not has_keepa_access
        and not is_admin
        and not is_warehouse_role(profile)
        and not is_superadmin_user(current_user, db)
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Label Station access required"
        )

    return current_user


def get_catalog_manager_user(
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase),
) -> dict:
    """Verify user may import or delete the shared Label Station product catalog."""
    profile_response = (
        db.table("profiles")
        .select("has_keepa_access, role")
        .eq("id", current_user["id"])
        .execute()
    )

    if not profile_response.data:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied",
        )

    profile = profile_response.data[0]
    has_keepa_access = profile.get("has_keepa_access", False)
    role = (profile.get("role") or "").lower()
    is_admin = role in ("admin", "superadmin")

    if not has_keepa_access and not is_admin and not is_superadmin_user(current_user, db):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="MSW Overwatch access is required to manage the product catalog",
        )

    return current_user


def get_tools_manager_user(
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase)
) -> dict:
    """Verify user can manage Public Tools and Job Aids (can_manage_tools = true or admin)."""
    # Check user's tools management permission in profiles table
    profile_response = db.table("profiles").select("can_manage_tools, role").eq("id", current_user["id"]).execute()
    
    if not profile_response.data:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied"
        )
    
    profile = profile_response.data[0]
    can_manage_tools = profile.get("can_manage_tools", False)
    is_admin = profile.get("role") == "admin"
    
    # Allow if user has can_manage_tools permission OR is admin
    if not can_manage_tools and not is_admin:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Permission to manage tools required"
        )
    
    return current_user


def get_job_runner_user(
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase)
) -> dict:
    """Verify user can run Express jobs (can_run_jobs = true, has_keepa_access = true, or admin)."""
    profile_response = db.table("profiles").select("can_run_jobs, has_keepa_access, role").eq("id", current_user["id"]).execute()
    
    if not profile_response.data:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied"
        )
    
    profile = profile_response.data[0]
    can_run_jobs = profile.get("can_run_jobs", False)
    has_keepa_access = profile.get("has_keepa_access", False)
    is_admin = profile.get("role") == "admin"
    
    if (
        not can_run_jobs
        and not has_keepa_access
        and not is_admin
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Express job access required. Contact an admin to enable this permission."
        )
    
    return current_user


def _is_maintenance_bypass_user(current_user: dict, db: Client) -> bool:
    """Return True when user can bypass maintenance mode."""
    if is_superadmin_user(current_user, db):
        return True
    from app.services.maintenance_bypass_allowlist import is_maintenance_bypass_allowed

    return is_maintenance_bypass_allowed(db, current_user.get("email"))


def require_app_access(
    request: Request,
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase),
) -> dict:
    """Block non-bypass users while maintenance is enabled for their client.

    Scoped by X-Client-Type (web vs electron). Background schedulers (Daily Run
    and Keepa Import off-price processing/emails) never use this dependency and
    keep running during maintenance.
    """
    client = client_type_from_request(request)
    if not is_maintenance_active_for_client(client):
        return current_user
    if _is_maintenance_bypass_user(current_user, db):
        return current_user
    from app.maintenance import get_maintenance_state

    maintenance = get_maintenance_state()
    raise HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        detail={
            "message": maintenance.get("message") or settings.maintenance_message,
            "maintenance_mode": True,
            "maintenance_web": bool(maintenance.get("maintenance_web")),
            "maintenance_electron": bool(maintenance.get("maintenance_electron")),
            "scope": maintenance.get("scope") or "both",
            "allowlisted": False,
        },
    )


def check_is_admin(
    current_user: dict,
    db: Client
) -> bool:
    """
    Check if current user is admin.
    
    Args:
        current_user: Current user dict
        db: Supabase client
        
    Returns:
        True if user is admin, False otherwise
    """
    profile_response = db.table("profiles").select("role").eq("id", current_user["id"]).execute()
    return profile_response.data and profile_response.data[0].get("role") == "admin"


def verify_job_access(
    job_id: UUID,
    current_user: dict = Depends(get_job_runner_user),
    db: Client = Depends(get_supabase)
) -> dict:
    """
    Verify user has access to job and return job data.
    
    Args:
        job_id: UUID of the job
        current_user: Current authenticated user
        db: Supabase client
        
    Returns:
        Job data dictionary
        
    Raises:
        HTTPException: 404 if job not found, 403 if user doesn't have access
    """
    job_response = db.table("batch_jobs").select("*").eq("id", str(job_id)).execute()
    
    if not job_response.data:
        raise HTTPException(status_code=404, detail="Job not found")
    
    job = job_response.data[0]
    
    return job


def verify_batch_access(
    batch_id: UUID,
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_supabase)
) -> dict:
    """
    Verify user has access to batch and return batch data.
    
    Args:
        batch_id: UUID of the batch
        current_user: Current authenticated user
        db: Supabase client
        
    Returns:
        Batch data dictionary
        
    Raises:
        HTTPException: 404 if batch not found, 403 if user doesn't have access
    """
    batch_response = db.table("upc_batches").select("*").eq("id", str(batch_id)).execute()
    
    if not batch_response.data:
        raise HTTPException(status_code=404, detail="Batch not found")
    
    batch = batch_response.data[0]
    
    # Check permissions - verify user has access to the parent job
    job_response = db.table("batch_jobs").select("created_by").eq(
        "id", batch["batch_job_id"]
    ).execute()
    
    if not job_response.data:
        raise HTTPException(status_code=404, detail="Parent job not found")
    
    job = job_response.data[0]
    
    is_admin = check_is_admin(current_user, db)
    
    if not is_admin and job["created_by"] != current_user["id"]:
        raise HTTPException(status_code=403, detail="Not authorized to view this batch")
    
    return batch


