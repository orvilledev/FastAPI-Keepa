export interface User {
  id: string
  email?: string
  role?: string
  display_name?: string
  has_keepa_access?: boolean
  can_manage_tools?: boolean
  user_metadata?: Record<string, any>
}

export interface Profile {
  id: string
  email?: string
  role?: string
  full_name?: string
  company_name?: string
  phone?: string
  address?: string
  city?: string
  state?: string
  zip_code?: string
  country?: string
  created_at?: string
  updated_at?: string
}

export interface PublicTool {
  id: string
  name: string
  description?: string
  url: string
  video_url?: string
  category?: string
  icon?: string
  developer?: string
  created_by?: string
  created_at: string
  updated_at: string
}

export interface JobAid {
  id: string
  name: string
  description?: string
  url: string
  video_url?: string
  category?: string
  icon?: string
  developer?: string
  created_by?: string
  created_at: string
  updated_at: string
}

export interface UserTool {
  id: string
  user_id: string
  name: string
  description?: string
  url: string
  category?: string
  icon?: string
  developer?: string
  created_at: string
  updated_at: string
}

/** A registered shipment the team uploads FBA exports into, API snake_case. */
export interface ShipmentRecord {
  id: string
  name: string
  notes?: string | null
  vendor: string
  status: 'open' | 'in_progress' | 'ready' | 'closed'
  /** Optional folder this shipment is clustered under. */
  folder_id?: string | null
  folder_name?: string | null
  sort_order?: number
  /** Vendor checklist completion map (item id -> entry). Empty for vendors without a checklist. */
  checklist?: Record<
    string,
    | boolean
    | {
        completed: boolean
        completed_by?: string
        completed_by_name?: string
        completed_at?: string | null
      }
  >
  /** Template steps for this shipment's vendor (from DB or built-in defaults). */
  checklist_steps?: Array<{ id: string; label: string }>
  /** Superadmin-only: can edit the vendor checklist template. */
  can_edit_checklist?: boolean
  created_by: string
  created_by_email: string
  created_by_name: string
  created_at: string
  updated_at: string
  upload_count: number
  contributor_count: number
  row_count: number
  unique_upc_count: number
  total_units: number
  can_delete: boolean
  /** Per-user follow — shows in Starred section. */
  starred?: boolean
  /** Set when this shipment is in Archive. */
  archived_at?: string | null
}

/** Editable cluster of related shipments in Shipment Manager. */
export interface ShipmentFolder {
  id: string
  name: string
  sort_order?: number
  /** Link to this cluster's own ledger. Empty when none is saved. */
  ledger_url?: string | null
  created_by: string
  created_by_email: string
  created_at: string
  updated_at: string
  shipment_count: number
  /** Per-user follow — shows in Starred section. */
  starred?: boolean
  /** Set when the group is in Archive. */
  archived_at?: string | null
}

/** One FBA export added to a shipment. */
export interface ShipmentUpload {
  id: string
  shipment_id: string
  filename: string
  amazon_shipment_id: string
  amazon_shipment_name: string
  ship_to: string
  box_count: number
  row_count: number
  total_units: number
  uploaded_by: string
  uploaded_by_email: string
  uploaded_by_name: string
  created_at: string
}

export interface ShipmentCompiledRow {
  sku: string
  description: string
  upc: string
  fnsku: string
}

export interface ShipmentDetail extends ShipmentRecord {
  uploads: ShipmentUpload[]
  compiled_rows: ShipmentCompiledRow[]
}

export interface ShipmentUploadResult {
  upload: ShipmentUpload
  rows_added: number
  duplicates_in_file: number
  duplicates_against_shipment: number
  unique_upc_count: number
}

/** Persisted Micro Tool (user-owned), API snake_case. */
export interface MicroToolRecord {
  id: string
  user_id: string
  name: string
  description?: string | null
  url: string
  action_label?: string | null
  tags?: string[] | null
  extra_links?: { label: string; url: string }[] | null
  created_at: string
  updated_at: string
}

/** CLI / Assistant chat session (API returns snake_case dates). */
export interface CliChatSession {
  id: string
  title?: string | null
  created_at: string
  updated_at: string
}

export interface CliChatMessage {
  id: string
  role: string
  content: string
  created_at: string
}

export interface BatchJob {
  id: string
  job_name: string
  status: 'pending' | 'processing' | 'completed' | 'failed' | 'cancelled'
  total_batches: number
  completed_batches: number
  total_upcs: number
  created_by?: string
  initiated_by?: string
  created_at: string
  completed_at?: string
  error_message?: string
  description?: string
  email_recipients?: string
  keepa_offers_limit?: number
  off_price_scope?: 'buybox_only' | 'buybox_and_non_buybox_below_map'
  /** MAP vendor (map_prices.vendor_type) used for off-price detection for this job */
  map_vendor_type?: MapVendorType
  keepa_token_summary?: {
    tokens_used?: number
    tokens_source?: string
    tokens_per_upc?: number | null
    upc_count?: number
    products_returned?: number
    keepa_requests?: number
    duration_seconds?: number
    duration_minutes?: number
    spend_tpm?: number
    pool_tpm?: number
    pool_keys?: number
    token_load_percent?: number | null
    token_load_degree?: number
    token_load_label?: string
    offers_limit?: number | null
    challenge_note?: string
  } | null
}

/** Ready-to-send daily-run email draft for a report, from GET /reports/{job_id}/email-draft */
export interface ManualEmailDraft {
  job_id: string
  job_name: string
  from_address: string
  from_name: string
  to: string[]
  cc: string[]
  bcc: string[]
  recipients_source: 'job' | 'scheduler_settings' | 'none'
  subject: string
  body: string
  vendor: string
  brand: string
  report_date: string
  report_date_long: string
  off_price_count: number
  total_upcs: number
  attachment_filename: string
  /** Signed-in Outlook Web compose (primary deeplink fallback). */
  compose_url: string
  compose_url_signed_in_mailbox: string
  compose_url_overwatch_mailbox?: string
  mailto_url: string
  /** True when POST /email-draft/open can create a real Overwatch Graph draft. */
  graph_draft_available: boolean
  used_custom_subject: boolean
  used_custom_body: boolean
}

export interface ManualEmailDraftOpenResult {
  job_id: string
  draft_id?: string
  open_url: string
  from_address: string
  to: string[]
  cc: string[]
  bcc: string[]
  subject: string
  attachment_filename: string
}

export interface UPCBatch {
  id: string
  batch_job_id: string
  batch_number: number
  status: string
  upc_count: number
  processed_count: number
  created_at: string
  completed_at?: string
  error_message?: string
}

export interface PriceAlert {
  id: string
  batch_job_id: string
  upc: string
  seller_name?: string
  current_price?: number
  historical_price?: number
  price_change_percent?: number
  keepa_data?: any
  detected_at: string
}

export interface ComprehensiveReportRow {
  UPC: string
  ASIN: string
  'Product Title': string
  Brand: string
  'Off Price Listing': string
  MSRP: string
  'Current Amazon Price': string
  'Price Difference': string
  'Seller Offer Price': string
  Seller: string
  'Discount %': string
  'Amazon URL': string
}

export interface JobStatus {
  job_id: string
  status: string
  total_batches: number
  completed_batches: number
  progress_percent: number
  batches: UPCBatch[]
}

export interface UPC {
  id: string
  upc: string
  category: string
  created_at: string
}

/** MAP vendor / UPC category code (lowercase; server validates 1–32 chars). */
export type MapVendorType = string

/** Row from `seller_names` — maps Keepa seller IDs to display names for reports. */
export interface SellerName {
  id: string
  seller_id: string
  seller_name: string
  created_at?: string
  updated_at?: string
}

export interface MAP {
  id: string
  upc: string
  map_price: number
  vendor_type: MapVendorType
  created_at: string
  updated_at: string
}

export interface SchedulerStatus {
  next_run_time: string | null
  next_run_time_taipei: string | null
  scheduled_time: string
  timezone: string
  run_mode?: 'daily' | 'every_other_day' | 'custom_days'
  custom_days?: string[]
  seconds_until: number | null
  is_running: boolean
  message?: string
}

export interface SchedulerSettings {
  timezone: string
  hour: number
  minute: number
  enabled: boolean
  run_mode: 'daily' | 'every_other_day' | 'custom_days'
  input_mode?: 'api' | 'uploaded'
  uploaded_wait_timeout_seconds?: number
  custom_days: string[]
  anchor_date?: string | null
  email_recipients?: string | null
  email_bcc_recipients?: string | null
  /** Optional per-vendor custom email subject. Blank/null = default. */
  email_subject_template?: string | null
  /** Optional per-vendor custom email body. Blank/null = default. */
  email_body_template?: string | null
  category: string
}

export interface QuickAccessLink {
  id: string
  user_id: string
  title: string
  url: string
  icon?: string
  display_order: number
  created_at: string
  updated_at: string
  group_id?: string | null
  added_by_email?: string | null
  added_by_name?: string | null
  can_edit?: boolean
}

export interface QuickAccessPerson {
  id: string
  email: string
  display_name?: string | null
}

export interface QuickAccessGroupMember {
  user_id: string
  email: string
  display_name?: string | null
}

export interface QuickAccessGroup {
  id: string
  title: string
  owner_id: string
  owner_email: string
  owner_name?: string | null
  is_owner: boolean
  members: QuickAccessGroupMember[]
  links: QuickAccessLink[]
}

/** Personal note in My Space. Content may include markdown links and bare URLs. */
export interface MySpaceNote {
  id: string
  user_id: string
  title: string
  content: string
  created_at: string
  updated_at: string
}

export interface DashboardWidget {
  id: string
  user_id: string
  widget_id: string
  display_order: number
  is_visible: boolean
  created_at: string
  updated_at: string
}

export interface Notification {
  id: string
  user_id: string
  type: string
  title: string
  message: string
  priority?: 'critical' | 'warning' | 'info' | string
  related_id?: string
  related_type?: string
  is_read: boolean
  read_at?: string
  metadata?: Record<string, any>
  action_label?: string
  action_url?: string
  expires_at?: string
  created_at: string
}

export interface TrackingScannerRow {
  source_file: string
  odd_page: number | null
  even_page: number | null
  vendor: string
  shipment_id: string
  box_code: string
  tracking_number: string
  tracking_number_raw: string
  carrier: string
  status: string
  notes: string
}

export interface TrackingHistorySummary {
  id: string
  user_id: string
  created_by_name?: string | null
  name?: string | null
  source_count: number
  file_count: number
  pair_count: number
  matched_count: number
  needs_review_count: number
  row_count: number
  created_at: string
}

export interface TrackingHistoryDetail extends TrackingHistorySummary {
  rows: TrackingScannerRow[]
}

export interface WarehouseProduct {
  id: string
  upc: string
  sku: string
  fnsku: string
  style_name: string
  condition: string
  created_at: string
  updated_at: string
}

export interface WarehouseProductLookup {
  upc: string
  sku: string
  fnsku: string
  style_name: string
  condition: string
}

export interface WarehouseProductImportResult {
  imported: number
  updated: number
  skipped: number
  invalid: number
  total_in_file: number
}

export interface LabelStation2Lookup {
  upc: string
  external_id: string
  description: string
  vendor_name: string
  size: string
  color: string
  mpn: string
  /** Looked up from the Label Station catalog by UPC; empty when not found there. */
  fnsku: string
}

export interface LabelStation2Product extends LabelStation2Lookup {
  id: string
  created_at: string
  updated_at: string
}

export interface LabelStation2ImportResult {
  imported: number
  invalid: number
  total_in_file: number
  missing_fnsku: number
}

export interface WarehouseSkuCheckResult {
  blob: Blob
  filename: string
  total: number
  found: number
  missing: number
}

export interface CatalogShipToRecord {
  id: string
  code: string
  full_address: string
  address_1: string
  city: string
  state: string
  postal_code: string
  row_data: Record<string, string>
  created_at: string
  updated_at: string
}

export interface CatalogShipToListResponse {
  items: CatalogShipToRecord[]
  total: number
  limit: number
  offset: number
  columns: string[]
}

export interface CatalogShipToImportResult {
  imported: number
  inserted: number
  replaced: number
  invalid: number
  total_in_file: number
}

export interface CatalogShipToImportPreview {
  valid_rows: number
  new_count: number
  replace_count: number
  replace_codes: string[]
  invalid: number
  total_in_file: number
}

export interface CatalogOldSkusRecord {
  id: string
  old_sku: string
  vendor_name: string
  upc_code: string
  row_data: Record<string, string>
  created_at: string
  updated_at: string
}

export interface CatalogOldSkusListResponse {
  items: CatalogOldSkusRecord[]
  total: number
  limit: number
  offset: number
  columns: string[]
}

export interface CatalogOldSkusImportResult {
  imported: number
  invalid: number
  total_in_file: number
  replaced: boolean
}

export interface PurchasePriceCatalogRecord {
  id: string
  item: string
  purchase_price: number | string
  created_at: string
  updated_at: string
}

export interface PurchasePriceCatalogListResponse {
  items: PurchasePriceCatalogRecord[]
  total: number
  limit: number
  offset: number
  columns: string[]
}

export interface PurchasePriceCatalogImportResult {
  imported: number
  invalid: number
  total_in_file: number
  replaced: boolean
}

export interface GrCatalogRecord {
  id: string
  external_id: string
  upc_code: string
  vendor: string
  name: string
  price: number | string
  created_at: string
  updated_at: string
}

export interface GrCatalogListResponse {
  items: GrCatalogRecord[]
  total: number
  limit: number
  offset: number
  columns: string[]
}

export interface GrCatalogImportResult {
  imported: number
  invalid: number
  total_in_file: number
  added: number
  updated: number
  /** Uploaded UPCs now on more than one External ID, so they cannot be scanned. */
  shared_upcs: string[]
  /** False until add_gr_catalog_label_details.sql has been run. */
  label_details_saved?: boolean
}

export interface GrCatalogDeleteResult {
  deleted: number
}

/** Label fields for one UPC, read from the GRS Catalog. */
export interface GradeResellLookup {
  upc: string
  external_id: string
  vendor: string
  style: string
  color: string
  size: string
  price: number
}

