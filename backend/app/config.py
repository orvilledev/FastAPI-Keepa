"""Application configuration settings."""
from pydantic_settings import BaseSettings
from typing import List
from pathlib import Path
import os

from app.constants.warehouse_stations import FLOOR_STATION_EMAILS

# Find .env file relative to backend directory, not current working directory
# This ensures .env is found regardless of where the command is run from
BACKEND_DIR = Path(__file__).parent.parent
ENV_FILE = BACKEND_DIR / ".env"

# Production frontend origins that must always be allowed even when the host
# ``CORS_ORIGINS`` env var is missing or stale. Keep this list short and only
# include canonical first-party origins.
_ALWAYS_ALLOWED_CORS_ORIGINS = (
    "https://www.mswoverwatch.com",
    "https://mswoverwatch.com",
)

class Settings(BaseSettings):
    """Application settings loaded from environment variables."""
    
    # Keepa API Configuration
    keepa_api_key: str
    keepa_api_keys: str = ""
    # Optional dedicated key pool for the Keepa Import File tool only. When set
    # (comma-separated), that tool uses ONLY these keys instead of the full
    # keepa_api_keys pool. Leave empty to fall back to the full key pool for
    # Import File.
    keepa_import_api_keys: str = ""
    # Optional dedicated key pool for API Mode Daily Run and Express Jobs.
    # When set, those product-API jobs use ONLY these keys.
    # Leave empty to reuse KEEPA_IMPORT_API_KEYS, then the full pool.
    keepa_daily_api_keys: str = ""
    keepa_api_url: str = "https://api.keepa.com/"
    # Local helper scripts read RENDER_API_KEY from backend/.env. Accept it here so
    # Settings startup does not fail on that extra key; the API itself does not use it.
    render_api_key: str = ""
    # Keepa request-shape tuning for performance
    keepa_domain: str = "1"
    keepa_stats_window_days: int = 180
    keepa_include_history: bool = False
    keepa_offers_limit: int = 50
    keepa_include_buybox: bool = True
    keepa_rate_limit_delay_seconds: float = 0.8
    keepa_min_rate_limit_delay_seconds: float = 0.15
    keepa_delay_offers_reference: int = 50
    keepa_max_retries: int = 3
    keepa_retry_delay_seconds: float = 2.0
    keepa_retry_max_delay_seconds: float = 30.0
    keepa_retry_jitter_seconds: float = 0.5
    keepa_429_cooldown_max_delay_seconds: float = 5.0
    keepa_cancel_check_every_items: int = 10
    batch_inter_delay_seconds: float = 0.0

    # Keepa offer-level filters used when merging offers[] into the unified
    # seller list (backend/app/services/keepa_sellers.py). These eliminate
    # false-positive "off-price" sellers that are not actually listing the UPC
    # right now (used/refurb, addon-only, scam, out of stock, stale). Gates
    # apply only to entries from offers[]; current_sellers entries are trusted.
    # Defaults are permissive when Keepa omits the underlying field, so legit
    # offers without these fields are not lost. Set to false to disable a gate.
    keepa_offer_require_new_condition: bool = True
    keepa_offer_drop_disqualifying_flags: bool = True
    keepa_offer_drop_zero_stock: bool = True
    # Reject offers whose Keepa lastSeen is older than this many minutes.
    # Default: 48h. Set to 0 to disable freshness gating.
    keepa_offer_max_age_minutes: int = 60 * 24 * 2
    
    @property
    def keepa_api_keys_list(self) -> List[str]:
        """Return deduplicated Keepa keys, always including primary key."""
        keys: List[str] = []
        seen = set()

        for raw in (self.keepa_api_keys or "").split(","):
            key = raw.strip()
            if key and key not in seen:
                seen.add(key)
                keys.append(key)

        primary = (self.keepa_api_key or "").strip()
        if primary and primary not in seen:
            keys.append(primary)

        # Keep at least one value for downstream client construction.
        return keys if keys else [self.keepa_api_key]

    @property
    def keepa_import_api_keys_list(self) -> List[str]:
        """Dedicated Keepa Import File keys, or [] when not configured.

        Returns an empty list (not the full pool) when ``keepa_import_api_keys``
        is unset, so callers can explicitly fall back to the full key pool.
        """
        keys: List[str] = []
        seen = set()
        for raw in (self.keepa_import_api_keys or "").split(","):
            key = raw.strip()
            if key and key not in seen:
                seen.add(key)
                keys.append(key)
        return keys

    @property
    def keepa_daily_api_keys_list(self) -> List[str]:
        """Dedicated API Mode Daily Run keys, or [] when not configured."""
        keys: List[str] = []
        seen = set()
        for raw in (self.keepa_daily_api_keys or "").split(","):
            key = raw.strip()
            if key and key not in seen:
                seen.add(key)
                keys.append(key)
        return keys

    # Supabase Configuration
    supabase_url: str
    supabase_key: str
    # PostgREST read timeout (seconds); large reports need more than the library default (5s).
    supabase_postgrest_timeout_seconds: int = 180
    
    # Email Configuration
    email_smtp_host: str = "smtp.gmail.com"
    email_smtp_port: int = 587
    email_from: str  # Bare mailbox only, e.g. overwatch@metroshoewarehouse.com (not "Name <addr>")
    email_from_name: str = "MSW Overwatch"  # Display name shown in the From header
    email_password: str = ""  # SMTP only; leave empty when using Graph (EMAIL_TRANSPORT=graph)
    email_to: str  # Can be comma-separated for multiple recipients
    # Email transport: auto (Graph when Azure vars set), graph, or smtp.
    email_transport: str = "auto"
    # Microsoft Graph (application Mail.Send) — no tenant SMTP AUTH required.
    azure_tenant_id: str = ""
    azure_client_id: str = ""
    azure_client_secret: str = ""
    
    # Application Configuration
    environment: str = "development"
    api_v1_str: str = "/api/v1"

    # Optional: HTTPS URL to the Windows desktop installer (.exe). Exposed via
    # GET /api/v1/public/client-config so the navbar download link works without
    # rebuilding the frontend (set on Render/host env as DESKTOP_APP_DOWNLOAD_URL).
    desktop_app_download_url: str = ""

    # Shared secret the QBOID M2 sends in its ``Authorization`` header when it
    # uploads a scan to ``POST /api/v1/dimensioner/new-entry``. The device cannot
    # sign in, so this is the only credential it has. Empty (the default) keeps
    # the receiver switched off: it answers 503 and stores nothing.
    dimensioner_api_key: str = ""
    
    # CORS Configuration
    # CORS_ORIGINS may be overridden on the host (Render env var). The canonical
    # production frontend origins in ``_ALWAYS_ALLOWED_CORS_ORIGINS`` below are
    # appended in ``cors_origins_list`` so the live UI keeps working even if the
    # env var is missing or stale.
    cors_origins: str = "http://localhost:5173,http://localhost:3000"
    
    # Scheduler Configuration
    scheduler_hour: int = 2  # Default: 2 AM
    scheduler_minute: int = 0
    # Uploaded-report runs use the latest file regardless of upload date/timezone.
    # This guard prevents accidentally running against very old files.
    scheduler_uploaded_report_max_age_days: int = 7
    # Auto-delete completed Express / Daily jobs older than this many days.
    # Set to 0 to disable the retention cleanup job.
    completed_jobs_retention_days: int = 7
    # When (America/Chicago) the retention cleanup cron runs each day.
    completed_jobs_cleanup_hour: int = 3
    completed_jobs_cleanup_minute: int = 15
    # Dimensioner Trash: hard-delete soft-deleted scans older than this many days.
    # Set to 0 to disable the Dimensioner trash purge job.
    dimensioner_trash_retention_days: int = 15

    # CLI chat (OpenAI + Supabase session memory); optional until OPENAI_API_KEY is set
    openai_api_key: str = ""
    cli_chat_model: str = "gpt-4o-mini"
    cli_chat_history_limit: int = 30

    # Maintenance mode controls
    # Legacy: MAINTENANCE_MODE=true turns on both web and Electron when the
    # specific flags below are unset (false).
    maintenance_mode: bool = False
    maintenance_web: bool = False
    maintenance_electron: bool = False
    maintenance_message: str = "App is currently under maintenance. Please try again later."
    # Comma-separated extra emails that bypass maintenance. User Management stores the editable list.
    maintenance_allowlist_emails: str = ""

    # Comma-separated emails that skip TOTP MFA (password-only sign-in for shared stations).
    # Setting MFA_EXEMPT_EMAILS in the environment replaces this whole list.
    mfa_exempt_emails: str = ",".join(
        (
            *FLOOR_STATION_EMAILS,
            "hello@warehouserepublic.com",
            "cameron@pmshoesinc.com",
            "corp1997@pmshoesinc.com",
            "ap@pmshoesinc.com",
            "brittany@metroshoewarehouse.com",
        )
    )

    # Comma-separated emails blocked from Off-Price Analytics (web API).
    # Everyone else with Keepa access can use it. Empty falls back to defaults.
    # Setting ANALYTICS_BLOCKED_EMAILS in the environment replaces this whole list.
    analytics_blocked_emails: str = ",".join(
        (
            "hello@warehouserepublic.com",
            *FLOOR_STATION_EMAILS,
            "cameron@pmshoesinc.com",
            "corp1997@pmshoesinc.com",
            "ap@pmshoesinc.com",
            "brittany@metroshoewarehouse.com",
        )
    )

    # Comma-separated emails allowed to use the Master Sheet tool (plus superadmin).
    master_sheet_allowed_emails: str = (
        "sunshine@metroshoewarehouse.com,"
        "stephanie@metroshoewarehouse.com,"
        "paolo@metroshoewarehouse.com,"
        "paulo@metroshoewarehouse.com,"
        "johnbernard@metroshoewarehouse.com"
    )

    # Comma-separated emails blocked from the Freight Class Calculator.
    # Everyone else who is signed in can use it. Empty falls back to defaults.
    freight_class_blocked_emails: str = (
        "hello@warehouserepublic.com"
    )

    # Comma-separated emails blocked from the Dimensioner page.
    # Everyone else who is signed in can use it. Empty falls back to defaults.
    dimensioner_blocked_emails: str = (
        "hello@warehouserepublic.com"
    )

    # Comma-separated emails allowed to view Live App Sessions and the Audit Log
    # (plus superadmin). Empty falls back to Stephanie and Sunshine.
    session_audit_allowed_emails: str = (
        "stephanie@metroshoewarehouse.com,"
        "sunshine@metroshoewarehouse.com"
    )

    # Approximate city/region/ISP lookup for Live App Sessions IPs.
    # Set IP_GEOLOCATION_ENABLED=false to skip outbound lookups.
    ip_geolocation_enabled: bool = True
    ip_geolocation_timeout_seconds: float = 2.5

    # Comma-separated emails blocked from Bin Counter.
    # Everyone else who is signed in can use it. Empty falls back to defaults.
    bin_counter_blocked_emails: str = (
        "hello@warehouserepublic.com"
    )

    # Comma-separated emails allowed to use FBA Box Contents (plus superadmin).
    fba_box_contents_allowed_emails: str = (
        "sunshine@metroshoewarehouse.com,"
        "stephanie@metroshoewarehouse.com,"
        "paolo@metroshoewarehouse.com,"
        "paulo@metroshoewarehouse.com,"
        "johnbernard@metroshoewarehouse.com"
    )

    # Comma-separated emails allowed to use the Old SKUs catalog (plus superadmin).
    old_skus_allowed_emails: str = (
        "sunshine@metroshoewarehouse.com,"
        "stephanie@metroshoewarehouse.com,"
        "paolo@metroshoewarehouse.com,"
        "paulo@metroshoewarehouse.com,"
        "johnbernard@metroshoewarehouse.com"
    )

    # Comma-separated emails allowed to use Team Chat (plus superadmin).
    # Includes the Label / Pack / Warehouse1 floor stations.
    # Set TEAM_CHAT_ALLOWED_EMAILS to an empty value to open it to every active user.
    team_chat_allowed_emails: str = ",".join(
        (
            "sunshine@metroshoewarehouse.com",
            "stephanie@metroshoewarehouse.com",
            "paolo@metroshoewarehouse.com",
            "paulo@metroshoewarehouse.com",
            "johnbernard@metroshoewarehouse.com",
            "matt@metroshoewarehouse.com",
            "marquez@metroshoewarehouse.com",
            "rhett@metroshoewarehouse.com",
            *FLOOR_STATION_EMAILS,
        )
    )

    # Comma-separated emails blocked from LTL Label Format Checker.
    # Everyone else who is signed in can use it. Empty falls back to defaults.
    ltl_label_format_checker_blocked_emails: str = (
        "hello@warehouserepublic.com"
    )

    # Report: comma-separated substrings matched case-insensitively (after removing
    # spaces/punctuation) against resolved seller display text. Rows for matching
    # sellers are omitted from off-price Excel/CSV. Default drops MetroShoe variants.
    # Set empty to disable: REPORT_EXCLUDED_SELLER_SUBSTRINGS=
    report_excluded_seller_substrings: str = "metroshoe"
    
    @property
    def cors_origins_list(self) -> List[str]:
        """Convert CORS origins string to an explicit allowlist.

        We refuse the wildcard ``*`` here because the API is mounted with
        ``allow_credentials=True``; combining the two would let any origin make
        authenticated cross-origin calls and is forbidden by the CORS spec.
        Any ``*`` token in ``CORS_ORIGINS`` is dropped with a warning.

        The canonical production frontend origins are always appended so a
        missing/stale ``CORS_ORIGINS`` env var on the host does not break the
        live UI.
        """
        import logging

        logger = logging.getLogger(__name__)
        raw_origins = [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]
        safe_origins = [origin for origin in raw_origins if origin != "*"]
        if len(safe_origins) != len(raw_origins):
            logger.warning(
                "CORS_ORIGINS contained '*'; ignoring because allow_credentials=True. "
                "Set explicit origins like https://your-frontend.example.com."
            )
        seen = {origin for origin in safe_origins}
        for origin in _ALWAYS_ALLOWED_CORS_ORIGINS:
            if origin not in seen:
                safe_origins.append(origin)
                seen.add(origin)
        return safe_origins

    @property
    def report_excluded_seller_pattern_list(self) -> List[str]:
        """Non-empty substring patterns for seller exclusion in reports."""
        raw = (self.report_excluded_seller_substrings or "").strip()
        if not raw:
            return []
        return [p.strip() for p in raw.split(",") if p.strip()]

    @property
    def maintenance_allowlist_emails_list(self) -> List[str]:
        """Normalized allowlist emails that bypass maintenance mode."""
        raw = (self.maintenance_allowlist_emails or "").strip()
        if not raw:
            return []
        return [email.strip().lower() for email in raw.split(",") if email.strip()]

    @property
    def mfa_exempt_emails_list(self) -> List[str]:
        """Normalized emails that skip TOTP MFA enrollment and verification."""
        raw = (self.mfa_exempt_emails or "").strip()
        if not raw:
            return []
        return [email.strip().lower() for email in raw.split(",") if email.strip()]

    @property
    def analytics_blocked_emails_list(self) -> List[str]:
        """Normalized emails blocked from Off-Price Analytics endpoints."""
        raw = (self.analytics_blocked_emails or "").strip()
        if not raw:
            return []
        return [email.strip().lower() for email in raw.split(",") if email.strip()]

    @property
    def master_sheet_allowed_emails_list(self) -> List[str]:
        """Normalized emails allowed to use the Master Sheet tool."""
        raw = (self.master_sheet_allowed_emails or "").strip()
        if not raw:
            return []
        return [email.strip().lower() for email in raw.split(",") if email.strip()]

    @property
    def freight_class_blocked_emails_list(self) -> List[str]:
        """Normalized emails blocked from the Freight Class Calculator."""
        raw = (self.freight_class_blocked_emails or "").strip()
        if not raw:
            return []
        return [email.strip().lower() for email in raw.split(",") if email.strip()]

    @property
    def dimensioner_blocked_emails_list(self) -> List[str]:
        """Normalized emails blocked from the Dimensioner page."""
        raw = (self.dimensioner_blocked_emails or "").strip()
        if not raw:
            return []
        return [email.strip().lower() for email in raw.split(",") if email.strip()]

    @property
    def session_audit_allowed_emails_list(self) -> List[str]:
        """Normalized emails allowed to view Live App Sessions and the Audit Log."""
        raw = (self.session_audit_allowed_emails or "").strip()
        if not raw:
            return []
        return [email.strip().lower() for email in raw.split(",") if email.strip()]

    @property
    def bin_counter_blocked_emails_list(self) -> List[str]:
        """Normalized emails blocked from Bin Counter."""
        raw = (self.bin_counter_blocked_emails or "").strip()
        if not raw:
            return []
        return [email.strip().lower() for email in raw.split(",") if email.strip()]

    @property
    def fba_box_contents_allowed_emails_list(self) -> List[str]:
        """Normalized emails allowed to use the FBA Box Contents tool."""
        raw = (self.fba_box_contents_allowed_emails or "").strip()
        if not raw:
            return []
        return [email.strip().lower() for email in raw.split(",") if email.strip()]

    @property
    def old_skus_allowed_emails_list(self) -> List[str]:
        """Normalized emails allowed to use the Old SKUs catalog."""
        raw = (self.old_skus_allowed_emails or "").strip()
        if not raw:
            return []
        return [email.strip().lower() for email in raw.split(",") if email.strip()]

    @property
    def team_chat_allowed_emails_list(self) -> List[str]:
        """Normalized emails allowed to use Team Chat. Empty means everyone."""
        raw = (self.team_chat_allowed_emails or "").strip()
        if not raw:
            return []
        return [email.strip().lower() for email in raw.split(",") if email.strip()]

    @property
    def ltl_label_format_checker_blocked_emails_list(self) -> List[str]:
        """Normalized emails blocked from LTL Label Format Checker."""
        raw = (self.ltl_label_format_checker_blocked_emails or "").strip()
        if not raw:
            return []
        return [email.strip().lower() for email in raw.split(",") if email.strip()]

    @property
    def graph_email_configured(self) -> bool:
        """True when Azure app credentials for Graph Mail.Send are present."""
        return bool(
            (self.azure_tenant_id or "").strip()
            and (self.azure_client_id or "").strip()
            and (self.azure_client_secret or "").strip()
        )

    @property
    def effective_email_transport(self) -> str:
        """Resolved outbound mail transport: graph or smtp."""
        mode = (self.email_transport or "auto").strip().lower()
        if mode == "graph":
            return "graph"
        if mode == "smtp":
            return "smtp"
        return "graph" if self.graph_email_configured else "smtp"

    class Config:
        # Use absolute path to .env file relative to backend directory
        # Falls back to ".env" in current directory if backend/.env doesn't exist
        env_file = str(ENV_FILE) if ENV_FILE.exists() else ".env"
        case_sensitive = False


# Global settings instance
settings = Settings()

