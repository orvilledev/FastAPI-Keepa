"""FastAPI application entry point."""
from fastapi import Depends, FastAPI, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.exceptions import RequestValidationError
from slowapi.errors import RateLimitExceeded
from app.config import settings
from app.database import init_db
from app.api import auth, jobs, batches, reports, upcs, scheduler, tools, quick_access, dashboard, map, notifications, sellers, email_recipients, cli_chat, public, feedback, tracking_scanner, warehouse_products, label_station2_products, keepa_import_export, analytics, presence, manifest_generator, dnk_all_inventory, freight_class_calculator, audit, catalog_upc_dims, catalog_ship_to, catalog_old_skus, master_sheet, notes, shipments, fnsku_box_pivot, fba_box_contents, fba_shipment_library, product_catalog_formatter, obz_smw_fba_inv, label_format_checker, ltl_label_format_checker, dimensioner, messenger, buy_box, bin_counter, purchase_price_catalog
from app.scheduler import (
    setup_scheduler,
    setup_completed_jobs_retention_cleanup,
    setup_dimensioner_trash_purge,
    start_scheduler,
    shutdown_scheduler,
    run_completed_jobs_retention_cleanup,
    run_dimensioner_trash_purge,
)
from app.dependencies import (
    get_buy_box_user,
    get_label_format_checker_user,
    get_ltl_label_format_checker_user,
    get_shipment_manager_user,
    get_team_chat_user,
    require_app_access,
)
from app.maintenance import get_maintenance_state
from app.force_logout import get_force_logout_state
from app.force_reload import get_force_reload_state
from app.middleware.audit_logger import AuditLogMiddleware
from app.middleware.rate_limiter import limiter, log_rate_limit_exceeded, RATE_LIMIT_ERROR_MESSAGE
import logging
import json

# Configure logging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

# Field names whose values must never be written to logs even on validation failures.
# Matched case-insensitively against the *last* path segment of each error location.
_SENSITIVE_FIELD_NAMES = frozenset({
    "password",
    "current_password",
    "new_password",
    "old_password",
    "confirm_password",
    "token",
    "access_token",
    "refresh_token",
    "id_token",
    "jwt",
    "authorization",
    "api_key",
    "apikey",
    "secret",
    "client_secret",
    "private_key",
    "credentials",
    "otp",
    "code",
})

# Maximum characters of a single string value to keep in a logged body.
_MAX_LOGGED_STRING_LEN = 256


def _redact_for_logging(value, key: str | None = None):
    """Return a copy of ``value`` with sensitive fields masked and large strings truncated.

    Used only by the validation error logger so unexpected payloads (which can include
    passwords or tokens) never end up in application logs in plaintext.
    """
    if key is not None and key.lower() in _SENSITIVE_FIELD_NAMES:
        return "***REDACTED***"
    if isinstance(value, dict):
        # Pydantic validation error items carry the offending value under ``input`` and
        # the field path under ``loc``; redact the input when the field name at the tail
        # of the path is sensitive, regardless of the input's type.
        loc = value.get("loc") if "input" in value else None
        sensitive_loc = (
            isinstance(loc, (list, tuple))
            and loc
            and isinstance(loc[-1], str)
            and loc[-1].lower() in _SENSITIVE_FIELD_NAMES
        )
        result = {}
        for k, v in value.items():
            if sensitive_loc and k == "input":
                result[k] = "***REDACTED***"
            else:
                result[k] = _redact_for_logging(v, k)
        return result
    if isinstance(value, list):
        return [_redact_for_logging(item, key) for item in value]
    if isinstance(value, str) and len(value) > _MAX_LOGGED_STRING_LEN:
        return f"{value[:_MAX_LOGGED_STRING_LEN]}...<truncated {len(value) - _MAX_LOGGED_STRING_LEN} chars>"
    return value

# Initialize FastAPI app
app = FastAPI(
    title="MSW Overwatch API",
    description="API for MSW Overwatch productivity platform",
    version="2.0.0",
)

# Attach rate limiter to app state
app.state.limiter = limiter

# Configure CORS
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=[
        "Content-Disposition",
        "X-Manifest-File-Count",
        "X-Manifest-Primary-Vendor",
        "X-Manifest-Sku-Count",
        "X-Manifest-Total-Units",
        "X-Manifest-Zip-Filename",
        "X-Dnk-Filename",
        "X-Dnk-Row-Count",
        "X-Dnk-Po-Count",
        "X-Dnk-Available-Lines",
        "X-Dnk-Date-Stamp",
        "X-Freight-Shipment-Count",
        "X-Freight-Summary",
        "X-Shipment-Filename",
        "X-Shipment-Name",
        "X-Shipment-Sku-Count",
        "X-Shipment-Collected-Rows",
        "X-Shipment-Duplicates-Removed",
        "X-Shipment-Po-Number",
        "X-Shipment-Supplier",
        "X-Shipment-Reference-Number",
        "X-Shipment-Ship-To-Code",
        "X-Shipment-Upload-Count",
        "X-Shipment-Text-Filename",
        "X-Box-Pivot-Filename",
        "X-Box-Pivot-Row-Count",
        "X-Box-Pivot-Sku-Count",
        "X-Box-Pivot-Unmatched-Count",
        "X-Box-Pivot-Unmatched-Fnskus",
        "X-Fba-Filename",
        "X-Fba-Row-Count",
        "X-Fba-Box-Count",
        "X-Fba-Upc-Count",
        "X-Fba-Total-Qty",
        "X-Fba-Shipment-Id",
        "X-Fba-Remapped-Count",
        "X-Fba-Added-Count",
        "X-Fba-Added-Qty",
        "X-Fba-Removed-Count",
        "X-Fba-Removed-Qty",
        "X-Fba-Last-Box",
        "X-Fba-Zero-Corrected-Count",
        "X-Fba-Shipment-Count",
        "X-Fba-Skipped-Count",
        "X-Fba-Shipment-Summary",
        "X-Fba-Stamped-Count",
        "X-Fba-Unmatched-Sheets",
        "X-Sku-Check-Filename",
        "X-Sku-Check-Total",
        "X-Sku-Check-Found",
        "X-Sku-Check-Missing",
        "X-Catalog-Filename",
        "X-Catalog-File-Count",
        "X-Catalog-Row-Count",
        "X-Catalog-Source-Rows",
        "X-Catalog-Duplicates-Removed",
        "X-Catalog-Skipped-Rows",
        "X-Obz-Smw-Zip-Filename",
        "X-Obz-Smw-Weekly-Filename",
        "X-Obz-Smw-Master-Filename",
        "X-Obz-Smw-Ledger-Date",
        "X-Obz-Smw-Source-Rows",
        "X-Obz-Smw-Obz-Rows",
        "X-Obz-Smw-Smw-Rows",
        "X-Obz-Smw-Dropped-Amzn-Rows",
        "X-Obz-Smw-Skipped-Other-Rows",
        "X-Ltl-Reorder-Filename",
        "X-Ltl-Reorder-Pages",
        "X-Ltl-Reorder-Moved",
        "X-Ltl-Reorder-First-Box",
        "X-Ltl-Reorder-Last-Box",
        "X-Ltl-Reorder-Missing",
        "X-Buy-Box-Filename",
        "X-Buy-Box-Row-Count",
        "X-Buy-Box-High-Price-Count",
        "X-Buy-Box-Clear-Count",
        "X-Buy-Box-Unchecked-Count",
        "X-Bin-Counter-Filename",
        "X-Bin-Counter-Difference-Count",
        "X-Bin-Counter-Overage-Count",
        "X-Bin-Counter-Shortage-Count",
        "X-Bin-Counter-Adjustment-Rows",
        "X-Bin-Counter-Bins-Counted",
    ],
)

# Records mutating requests and downloads for the superadmin audit log. Added
# after CORS so preflight requests are answered before reaching it.
app.add_middleware(AuditLogMiddleware)

# Custom exception handler for validation errors
@app.exception_handler(RequestValidationError)
async def validation_exception_handler(request: Request, exc: RequestValidationError):
    """Handle validation errors with detailed logging for debugging.

    Request bodies and Pydantic error payloads can contain user-supplied passwords,
    tokens, and other secrets. We mask known-sensitive field names and truncate
    long string values before they reach the log pipeline.
    """
    errors = exc.errors()

    redacted_errors = _redact_for_logging(errors)

    body_repr: object = "<unavailable>"
    try:
        body = await request.body()
        if body:
            try:
                body_json = json.loads(body)
                body_repr = _redact_for_logging(body_json)
            except json.JSONDecodeError:
                body_repr = f"<non-json body, {len(body)} bytes>"
        else:
            body_repr = "<empty>"
    except Exception as e:
        body_repr = f"<could not read body: {e}>"

    logger.error(
        "Validation error for %s %s | body=%s | errors=%s",
        request.method,
        request.url.path,
        json.dumps(body_repr, default=str),
        json.dumps(redacted_errors, default=str),
    )

    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
        content={"detail": errors}
    )


# Custom exception handler for rate limit exceeded
@app.exception_handler(RateLimitExceeded)
async def rate_limit_handler(request: Request, exc: RateLimitExceeded):
    """Handle rate limit exceeded errors with user-friendly messages."""
    # Log the rate limit violation
    log_rate_limit_exceeded(request)

    return JSONResponse(
        status_code=status.HTTP_429_TOO_MANY_REQUESTS,
        content=RATE_LIMIT_ERROR_MESSAGE,
        headers={
            "Retry-After": str(exc.retry_after) if hasattr(exc, 'retry_after') else "60"
        }
    )


@app.on_event("startup")
async def startup_event():
    """Initialize database on startup."""
    logger.info("Initializing database connection...")
    init_db()
    logger.info("Setting up scheduler...")
    # Try to load scheduler settings from database for DNK, CLK, OBZ, REF, BOR, SFF, TEV, CHA, and JFS
    try:
        from app.database import get_supabase
        db = get_supabase()

        for category in ("dnk", "clk", "obz", "ref", "bor", "sff", "tev", "cha", "jfs"):
            settings_response = (
                db.table("scheduler_settings").select("*").eq("category", category).execute()
            )
            if settings_response.data:
                category_settings = settings_response.data[0]
                if category_settings.get("enabled", True):
                    setup_scheduler(
                        timezone_str=category_settings.get("timezone", "America/Chicago"),
                        hour=category_settings.get("hour", 6),
                        minute=category_settings.get("minute", 0),
                        category=category,
                        run_mode=category_settings.get("run_mode", "daily"),
                        custom_days=category_settings.get("custom_days", []),
                        anchor_date=category_settings.get("anchor_date"),
                    )
                else:
                    logger.info(f"{category.upper()} scheduler is disabled, skipping setup")
            else:
                setup_scheduler(category=category)  # Use category defaults
    except Exception as e:
        logger.warning(f"Failed to load scheduler settings, using defaults: {e}")
        setup_scheduler(category='dnk')  # Use DNK defaults
        setup_scheduler(category='clk')  # Use CLK defaults
        setup_scheduler(category='obz')  # Use OBZ defaults
        setup_scheduler(category='ref')  # Use REF defaults
        setup_scheduler(category='bor')  # Use BOR defaults
        setup_scheduler(category='sff')  # Use SFF defaults
        setup_scheduler(category='tev')  # Use TEV defaults
        setup_scheduler(category='cha')  # Use CHA defaults
        setup_scheduler(category='jfs')  # Use JFS defaults
    setup_completed_jobs_retention_cleanup()
    setup_dimensioner_trash_purge()
    start_scheduler()
    try:
        deleted = await run_completed_jobs_retention_cleanup()
        if deleted:
            logger.info("Startup retention cleanup removed %s completed job(s)", deleted)
    except Exception as e:
        logger.warning("Startup completed-jobs retention cleanup failed: %s", e)
    try:
        purged = await run_dimensioner_trash_purge()
        if purged:
            logger.info("Startup Dimensioner trash purge removed %s scan(s)", purged)
    except Exception as e:
        logger.warning("Startup Dimensioner trash purge failed: %s", e)
    try:
        from app.services.keepa_import_build_runner import (
            reconcile_stale_keepa_import_builds,
            start_keepa_import_build_sweeper,
        )

        reconciled = await reconcile_stale_keepa_import_builds(get_supabase())
        if reconciled:
            logger.info("Reconciled %d orphaned Keepa Import build(s) on startup", reconciled)
        start_keepa_import_build_sweeper()
    except Exception as e:
        logger.warning("Failed to reconcile stale Keepa Import builds: %s", e)
    try:
        from app.keepa_import_off_price_scheduler import (
            load_all_keepa_import_off_price_schedulers_from_db,
        )

        load_all_keepa_import_off_price_schedulers_from_db(get_supabase())
        logger.info("Keepa Import off-price schedulers loaded")
    except Exception as e:
        logger.warning("Failed to load Keepa Import off-price schedulers: %s", e)
    try:
        from app.keepa_import_scheduler import load_all_keepa_import_schedulers_from_db

        load_all_keepa_import_schedulers_from_db(get_supabase())
        logger.info("Keepa Import File schedulers loaded")
    except Exception as e:
        logger.warning("Failed to load Keepa Import schedulers: %s", e)
    logger.info("Application startup complete")


@app.on_event("shutdown")
async def shutdown_event():
    """Cleanup on shutdown."""
    logger.info("Shutting down scheduler...")
    shutdown_scheduler()
    try:
        from app.services.keepa_import_build_runner import stop_keepa_import_build_sweeper

        await stop_keepa_import_build_sweeper()
    except Exception as e:
        logger.warning("Failed to stop Keepa Import build sweeper: %s", e)
    logger.info("Application shutdown")


@app.get("/")
async def root():
    """Root endpoint."""
    return {"message": "MSW Overwatch API", "version": "2.0.0"}


@app.get("/health")
async def health_check():
    """Health check endpoint."""
    return {"status": "healthy"}


@app.get(f"{settings.api_v1_str}/system/maintenance-status")
async def maintenance_status(request: Request):
    """Public maintenance status for frontend routing (scoped by X-Client-Type)."""
    from app.services.audit_log_service import client_type_from_request

    return get_maintenance_state(for_client=client_type_from_request(request))


@app.get(f"{settings.api_v1_str}/system/force-logout-status")
async def force_logout_status():
    """Public cutoff so open browsers can sign themselves out."""
    return get_force_logout_state()


@app.get(f"{settings.api_v1_str}/system/force-reload-status")
async def force_reload_status():
    """Public signal so open browsers can reload after a superadmin refresh."""
    return get_force_reload_state()


# Include API routers
app.include_router(public.router, prefix=settings.api_v1_str, tags=["public"])
app.include_router(auth.router, prefix=f"{settings.api_v1_str}/auth", tags=["auth"])
app.include_router(presence.router, prefix=f"{settings.api_v1_str}/auth", tags=["presence"])
app.include_router(jobs.router, prefix=settings.api_v1_str, tags=["jobs"], dependencies=[Depends(require_app_access)])
app.include_router(batches.router, prefix=settings.api_v1_str, tags=["batches"], dependencies=[Depends(require_app_access)])
app.include_router(reports.router, prefix=settings.api_v1_str, tags=["reports"], dependencies=[Depends(require_app_access)])
app.include_router(upcs.router, prefix=settings.api_v1_str, tags=["upcs"], dependencies=[Depends(require_app_access)])
app.include_router(map.router, prefix=settings.api_v1_str, tags=["map"], dependencies=[Depends(require_app_access)])
app.include_router(scheduler.router, prefix=settings.api_v1_str, tags=["scheduler"], dependencies=[Depends(require_app_access)])
app.include_router(tools.router, prefix=settings.api_v1_str, tags=["tools"], dependencies=[Depends(require_app_access)])
app.include_router(quick_access.router, prefix=settings.api_v1_str, tags=["quick-access"], dependencies=[Depends(require_app_access)])
app.include_router(dashboard.router, prefix=settings.api_v1_str, tags=["dashboard"], dependencies=[Depends(require_app_access)])
app.include_router(notifications.router, prefix=settings.api_v1_str, tags=["notifications"], dependencies=[Depends(require_app_access)])
app.include_router(sellers.router, prefix=settings.api_v1_str, tags=["sellers"], dependencies=[Depends(require_app_access)])
app.include_router(email_recipients.router, prefix=settings.api_v1_str, tags=["email-recipients"], dependencies=[Depends(require_app_access)])
app.include_router(cli_chat.router, prefix=settings.api_v1_str, tags=["cli-chat"], dependencies=[Depends(require_app_access)])
app.include_router(feedback.router, prefix=settings.api_v1_str, tags=["feedback"], dependencies=[Depends(require_app_access)])
app.include_router(
    messenger.router,
    prefix=settings.api_v1_str,
    tags=["team-chat"],
    dependencies=[Depends(require_app_access), Depends(get_team_chat_user)],
)
app.include_router(tracking_scanner.router, prefix=settings.api_v1_str, tags=["tracking-scanner"], dependencies=[Depends(require_app_access)])
app.include_router(warehouse_products.router, prefix=settings.api_v1_str, tags=["warehouse-products"], dependencies=[Depends(require_app_access)])
app.include_router(label_station2_products.router, prefix=settings.api_v1_str, tags=["label-station-2"], dependencies=[Depends(require_app_access)])
app.include_router(keepa_import_export.router, prefix=settings.api_v1_str, tags=["keepa-import-export"], dependencies=[Depends(require_app_access)])
app.include_router(manifest_generator.router, prefix=settings.api_v1_str, tags=["manifest-generator"], dependencies=[Depends(require_app_access)])
app.include_router(product_catalog_formatter.router, prefix=settings.api_v1_str, tags=["product-catalog-formatter"], dependencies=[Depends(require_app_access)])
app.include_router(obz_smw_fba_inv.router, prefix=settings.api_v1_str, tags=["obz-smw-fba-inv"], dependencies=[Depends(require_app_access)])
app.include_router(
    buy_box.router,
    prefix=settings.api_v1_str,
    tags=["buy-box"],
    dependencies=[Depends(require_app_access), Depends(get_buy_box_user)],
)
app.include_router(
    label_format_checker.router,
    prefix=settings.api_v1_str,
    tags=["label-format-checker"],
    dependencies=[Depends(require_app_access), Depends(get_label_format_checker_user)],
)
app.include_router(
    ltl_label_format_checker.router,
    prefix=settings.api_v1_str,
    tags=["ltl-label-format-checker"],
    dependencies=[Depends(require_app_access), Depends(get_ltl_label_format_checker_user)],
)
app.include_router(fnsku_box_pivot.router, prefix=settings.api_v1_str, tags=["fnsku-pack-station"], dependencies=[Depends(require_app_access)])
app.include_router(fba_box_contents.router, prefix=settings.api_v1_str, tags=["fba-box-contents"], dependencies=[Depends(require_app_access)])
app.include_router(fba_shipment_library.router, prefix=settings.api_v1_str, tags=["fba-shipment-library"], dependencies=[Depends(require_app_access)])
app.include_router(dnk_all_inventory.router, prefix=settings.api_v1_str, tags=["dnk-all-inventory"], dependencies=[Depends(require_app_access)])
app.include_router(bin_counter.router, prefix=settings.api_v1_str, tags=["bin-counter"], dependencies=[Depends(require_app_access)])
app.include_router(freight_class_calculator.router, prefix=settings.api_v1_str, tags=["freight-class-calculator"], dependencies=[Depends(require_app_access)])
app.include_router(
    shipments.router,
    prefix=settings.api_v1_str,
    tags=["shipments"],
    dependencies=[Depends(require_app_access), Depends(get_shipment_manager_user)],
)
# Off-price analytics (web). Electron hides the UI; API remains auth-gated.
app.include_router(analytics.router, prefix=settings.api_v1_str, tags=["analytics"], dependencies=[Depends(require_app_access)])
# Audit log (web-app actions). Record endpoints need auth; list is gated in-router.
app.include_router(audit.router, prefix=settings.api_v1_str, tags=["audit"], dependencies=[Depends(require_app_access)])
app.include_router(catalog_upc_dims.router, prefix=settings.api_v1_str, tags=["catalog-upc-dims"], dependencies=[Depends(require_app_access)])
app.include_router(catalog_ship_to.router, prefix=settings.api_v1_str, tags=["catalog-ship-to"], dependencies=[Depends(require_app_access)])
app.include_router(catalog_old_skus.router, prefix=settings.api_v1_str, tags=["catalog-old-skus"], dependencies=[Depends(require_app_access)])
app.include_router(purchase_price_catalog.router, prefix=settings.api_v1_str, tags=["purchase-price-catalog"], dependencies=[Depends(require_app_access)])
app.include_router(master_sheet.router, prefix=settings.api_v1_str, tags=["master-sheet"], dependencies=[Depends(require_app_access)])
app.include_router(notes.router, prefix=settings.api_v1_str, tags=["my-space-notes"], dependencies=[Depends(require_app_access)])
# QBOID M2 dimensioner. The receiver is called by the device (no user session), so it is
# not behind require_app_access; it authenticates with DIMENSIONER_API_KEY inside the route.
app.include_router(dimensioner.receiver_router, prefix=settings.api_v1_str, tags=["dimensioner-receiver"])
app.include_router(dimensioner.router, prefix=settings.api_v1_str, tags=["dimensioner"], dependencies=[Depends(require_app_access)])

