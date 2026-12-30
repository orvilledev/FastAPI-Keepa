import axios from 'axios'
import JSZip from 'jszip'
import { signOutThisBrowser, supabase } from '../lib/supabase'
import { isMfaAuthRoute, redirectForIncompleteMfa } from '../lib/mfa'
import { isElectronDesktop } from '../lib/privatePath'
import type {
  MapVendorType, BatchJob, JobStatus, PriceAlert, UPC, MAP, SchedulerStatus, SchedulerSettings, PublicTool, QuickAccessLink, QuickAccessGroup, QuickAccessPerson, DashboardWidget, UserTool, MicroToolRecord, JobAid, Notification, ComprehensiveReportRow, SellerName, CliChatSession, CliChatMessage, TrackingHistorySummary, TrackingHistoryDetail, TrackingScannerRow,
  ManualEmailDraft,
  ManualEmailDraftOpenResult,
  WarehouseProductLookup, WarehouseProductImportResult, WarehouseProduct, WarehouseSkuCheckResult,
  LabelStation2Product, LabelStation2Lookup, LabelStation2ImportResult,
  CatalogShipToListResponse, CatalogShipToImportResult, CatalogShipToImportPreview, CatalogOldSkusListResponse, CatalogOldSkusImportResult, PurchasePriceCatalogListResponse, PurchasePriceCatalogImportResult, PurchasePriceCatalogRecord, GrCatalogListResponse, GrCatalogImportResult, GradeResellLookup, MySpaceNote,
  ShipmentRecord, ShipmentDetail, ShipmentUploadResult, ShipmentFolder } from '../types'

/** All request paths begin with `/api/v1`. Strip a mistaken `/api/v1` suffix from env to avoid doubled paths (404 Not Found). */
function normalizeApiBaseUrl(raw: string): string {
  let base = raw.trim().replace(/\/+$/, '')
  const lower = base.toLowerCase()
  const suffix = '/api/v1'
  if (lower.endsWith(suffix)) {
    base = base.slice(0, base.length - suffix.length).replace(/\/+$/, '')
  }
  return base || 'http://localhost:8000'
}

const API_URL = normalizeApiBaseUrl(
  typeof import.meta.env.VITE_API_URL === 'string' && import.meta.env.VITE_API_URL.length > 0
    ? import.meta.env.VITE_API_URL
    : 'http://localhost:8000'
)

/** API origin baked in at build time (for error messages). */
export function getApiBaseUrl(): string {
  return API_URL
}

export type ToolHealthStatus = 'healthy' | 'degraded' | 'down' | 'unknown'

export interface ToolHealthUser {
  display_name: string | null
  email: string | null
  status: string
  client_type: string
  path: string | null
  last_activity_at: string | null
}

export interface ToolHealthEvent {
  action: string | null
  label: string | null
  user_display_name: string | null
  user_email: string | null
  status_code: number | null
  failed: boolean
  created_at: string | null
  client_type: string | null
}

export interface ToolHealthTool {
  id: string
  name: string
  section: string
  icon: string
  path: string
  client_side: boolean
  depends_on: string[]
  dependencies_down: string[]
  health_status: ToolHealthStatus | string
  health_percent: number
  health_label: string
  open_count: number
  active_count: number
  idle_count: number
  web_count: number
  electron_count: number
  users: ToolHealthUser[]
  working: boolean
  stuck: boolean
  working_detail: string | null
  runs_24h: number
  errors_24h: number
  unique_users_24h: number
  last_used_at: string | null
  last_success_at: string | null
  last_error_at: string | null
  last_error: string | null
  last_label: string | null
  hourly_runs: number[]
  hourly_errors: number[]
  recent_events: ToolHealthEvent[]
}

export interface ToolHealthSnapshot {
  as_of: string
  summary: {
    tool_count: number
    healthy_count: number
    degraded_count: number
    down_count: number
    unknown_count: number
    in_use_count: number
    working_count: number
    attention: Array<{
      id: string
      name: string
      health_status: string
      health_label: string
      health_percent: number
      reason: string
    }>
  }
  app: {
    api: { ok: boolean }
    database: { ok: boolean; latency_ms: number | null }
    keepa: {
      keys: Array<{
        index: number
        label: string
        fingerprint: string
        ok: boolean
        tokens_left: number | null
        refill_rate: number | null
        refill_in_ms: number | null
        bucket_max: number | null
      }>
      pool_size: number
      ok_keys: number
      error?: string
    }
    email: {
      effective_transport?: string
      smtp_configured?: boolean
      graph_configured?: boolean
    }
    scheduler: { ok: boolean; running: boolean; job_count: number }
    maintenance: {
      maintenance_mode: boolean
      maintenance_web?: boolean
      maintenance_electron?: boolean
      message?: string | null
    }
    jobs: { processing: number; failed_24h: number }
    presence: {
      online_total: number
      web_count: number
      electron_count: number
      active_count: number
      idle_count: number
    }
    dimensioner: { ok: boolean; last_scan_at: string | null }
  }
  tools: ToolHealthTool[]
  audit_available: boolean
  audit_sample_size: number
}

export interface AuditLogEntry {
  id: string | null
  action: string
  category: string
  label: string | null
  user_id: string | null
  user_display_name: string | null
  user_email: string | null
  client_type: string
  ip_address: string | null
  method: string | null
  path: string | null
  status_code: number | null
  detail: string | null
  metadata: Record<string, unknown>
  created_at: string | null
}

function redirectToLogin(): void {
  if (typeof window === 'undefined') return
  if (window.location.protocol === 'file:') {
    window.location.hash = '#/login'
  } else {
    window.location.href = '/login'
  }
}

const api = axios.create({
  baseURL: API_URL,
  timeout: 25_000,
  headers: {
    'Content-Type': 'application/json',
  },
})

// Cache for auth token to avoid repeated getSession calls
let cachedToken: string | null = null
let tokenExpiresAt: number = 0

/** Force the next API request to read a fresh Supabase session (e.g. after MFA step-up). */
export function invalidateAuthTokenCache() {
  cachedToken = null
  tokenExpiresAt = 0
}

const SESSION_ENDED_NOTICE = 'This station was signed out. Sign in to continue.'

let authRecovery: Promise<string | null> | null = null
let leavingForLogin = false

function leaveForLogin(notice: string) {
  if (leavingForLogin) return
  leavingForLogin = true
  try {
    sessionStorage.setItem('auth_notice', notice)
  } catch {
    // Login still works without the notice.
  }
  invalidateAuthTokenCache()
  const alreadyOnLogin =
    typeof window !== 'undefined' &&
    (window.location.pathname.startsWith('/login') || window.location.hash.includes('/login'))
  void signOutThisBrowser().finally(() => {
    leavingForLogin = false
    if (!alreadyOnLogin) redirectToLogin()
  })
}

/** One refresh shared by every request that just got a 401. */
function recoverAccessToken(): Promise<string | null> {
  if (!authRecovery) {
    authRecovery = (async () => {
      const { data, error } = await supabase.auth.refreshSession()
      if (error || !data.session?.access_token) return null
      cachedToken = data.session.access_token
      tokenExpiresAt = (data.session.expires_at || 0) * 1000 - 5 * 60 * 1000
      return cachedToken
    })().finally(() => {
      authRecovery = null
    })
  }
  return authRecovery
}

function authorizationToken(headers: unknown): string {
  if (!headers || typeof headers !== 'object') return ''
  const bag = headers as { Authorization?: unknown; get?: (name: string) => unknown }
  const value = typeof bag.get === 'function' ? bag.get('Authorization') : bag.Authorization
  if (typeof value !== 'string') return ''
  return value.replace(/^Bearer\s+/i, '')
}

async function syncAuthTokenFromSession() {
  const { data: { session } } = await supabase.auth.getSession()
  if (session?.access_token) {
    cachedToken = session.access_token
    tokenExpiresAt = (session.expires_at || 0) * 1000 - 5 * 60 * 1000
    return session.access_token
  }
  cachedToken = null
  tokenExpiresAt = 0
  return null
}

// Listen for auth changes to update cached token
supabase.auth.onAuthStateChange((_event, session) => {
  if (session?.access_token) {
    cachedToken = session.access_token
    // Set expiry 5 minutes before actual expiry for safety
    tokenExpiresAt = (session.expires_at || 0) * 1000 - 5 * 60 * 1000
  } else {
    cachedToken = null
    tokenExpiresAt = 0
  }
})

// Initialize token on load
supabase.auth.getSession().then(({ data: { session } }) => {
  if (session?.access_token) {
    cachedToken = session.access_token
    tokenExpiresAt = (session.expires_at || 0) * 1000 - 5 * 60 * 1000
  }
})

// Add auth token to requests (using cached token)
api.interceptors.request.use(async (config) => {
  // Only fetch fresh session if token is expired or missing
  if (!cachedToken || Date.now() > tokenExpiresAt) {
    await syncAuthTokenFromSession()
  }
  
  if (cachedToken) {
    config.headers.Authorization = `Bearer ${cachedToken}`
  }

  // Distinguish web vs Electron for presence and audit.
  if (config.headers) {
    config.headers['X-Client-Type'] = isElectronDesktop() ? 'electron' : 'web'
  }

  // Let axios/browser set multipart boundary automatically for FormData.
  // A global JSON content-type breaks FastAPI UploadFile parsing (422).
  if (config.data instanceof FormData && config.headers) {
    delete config.headers['Content-Type']
  }
  return config
})

// Centralized error handling
api.interceptors.response.use(
  (response) => response,
  async (error) => {
    // Extract error message from response
    const message = error.response?.data?.detail || error.message || 'An error occurred'
    const signedOutByAdmin =
      error.response?.status === 401 &&
      typeof message === 'string' &&
      message.toLowerCase().includes('signed out by an administrator')

    if (signedOutByAdmin) {
      leaveForLogin('You were signed out by an administrator.')
      return Promise.reject(error)
    }

    const mfaRequired =
      error.response?.status === 401 &&
      typeof message === 'string' &&
      message.toLowerCase().includes('mfa verification required')

    if (mfaRequired) {
      // Do not refreshSession here — it cannot promote AAL1→AAL2 and may invalidate the login session.
      if (!isMfaAuthRoute()) {
        void redirectForIncompleteMfa()
      }
      return Promise.reject(error)
    }
    
    const invalidCredentials =
      error.response?.status === 401 &&
      typeof message === 'string' &&
      message.toLowerCase().includes('invalid authentication credentials')

    // The browser still has a token Supabase has deleted (another station signed
    // this shared account out). Refresh once; if that fails, go to the login page
    // instead of treating the next scan as "not in catalog".
    if (invalidCredentials && error.config && !leavingForLogin) {
      if (!error.config._retry) {
        error.config._retry = true
        try {
          const nextToken = await recoverAccessToken()
          const used = authorizationToken(error.config.headers)
          if (nextToken && nextToken !== used) {
            error.config.headers.Authorization = `Bearer ${nextToken}`
            return api.request(error.config)
          }
        } catch {
          // Session cannot be restored.
        }
      }
      leaveForLogin(SESSION_ENDED_NOTICE)
      return Promise.reject(error)
    }

    // Handle 401 Unauthorized - try to refresh token
    if (error.response?.status === 401 && error.config && !error.config._retry) {
      error.config._retry = true
      
      try {
        // Get fresh session from Supabase
        const { data: { session } } = await supabase.auth.getSession()
        
        if (session?.access_token) {
          // Update cached token
          cachedToken = session.access_token
          tokenExpiresAt = (session.expires_at || 0) * 1000 - 5 * 60 * 1000
          
          // Retry the request with new token
          error.config.headers.Authorization = `Bearer ${cachedToken}`
          return api.request(error.config)
        } else {
          // No valid session, redirect to login
          console.error('No valid session found, redirecting to login')
          redirectToLogin()
          return Promise.reject(error)
        }
      } catch (refreshError) {
        // Failed to refresh, redirect to login
        console.error('Failed to refresh token:', refreshError)
        redirectToLogin()
        return Promise.reject(error)
      }
    }
    
    // Log error for debugging
    console.error('API Error:', {
      url: error.config?.url,
      method: error.config?.method,
      status: error.response?.status,
      message,
    })
    
    // You could add toast notifications here in the future
    // toast.error(message)
    
    return Promise.reject(error)
  }
)

// Auth API
export const authApi = {
  getCurrentUser: async () => {
    const response = await api.get('/api/v1/auth/me')
    return response.data
  },
  getProfile: async () => {
    const response = await api.get('/api/v1/auth/profile')
    return response.data
  },
  getAllUsers: async () => {
    const response = await api.get<{ users: Array<{ id: string; email: string; role: string; display_name?: string; has_keepa_access: boolean; can_manage_tools: boolean; is_active?: boolean; created_at: string }> }>('/api/v1/auth/users')
    return response.data
  },
  createUser: async (payload: {
    email: string
    password: string
    has_keepa_access?: boolean
    is_active?: boolean
  }) => {
    const response = await api.post<{
      user_id: string
      email: string
      is_active: boolean
      has_keepa_access: boolean
      message: string
    }>('/api/v1/auth/users', payload)
    return response.data
  },
  approveUser: async (userId: string) => {
    const response = await api.post<{ user_id: string; message: string }>(`/api/v1/auth/users/${userId}/approve`)
    return response.data
  },
  deactivateUser: async (userId: string) => {
    const response = await api.post<{ user_id: string; message: string }>(`/api/v1/auth/users/${userId}/deactivate`)
    return response.data
  },
  forceLogoutUsers: async () => {
    const response = await api.post<{
      forced_at: number
      exempt_user_id: string
      sessions_revoked: boolean
      sessions_removed: number
      message: string
    }>('/api/v1/auth/users/force-logout')
    return response.data
  },
  forceReloadUsers: async () => {
    const response = await api.post<{
      forced_at: number
      exempt_user_id: string
      message: string
    }>('/api/v1/auth/users/force-reload')
    return response.data
  },
  updateUserKeepaAccess: async (userId: string, hasKeepaAccess: boolean) => {
    const response = await api.put<{ user_id: string; has_keepa_access: boolean; message: string }>(`/api/v1/auth/users/${userId}/keepa-access`, { has_keepa_access: hasKeepaAccess })
    return response.data
  },
  updateUserToolsAccess: async (userId: string, canManageTools: boolean) => {
    const response = await api.put<{ user_id: string; can_manage_tools: boolean; message: string }>(`/api/v1/auth/users/${userId}/tools-access`, { can_manage_tools: canManageTools })
    return response.data
  },
  getMaintenanceMode: async () => {
    const response = await api.get<{
      maintenance_mode: boolean
      maintenance_web?: boolean
      maintenance_electron?: boolean
      scope?: 'web' | 'electron' | 'both'
      message: string
      effective_message: string
      duration_hours?: number | null
      expected_end_at?: string | null
      scheduled_start_at?: string | null
      schedule_timezone?: string | null
    }>('/api/v1/auth/maintenance')
    return response.data
  },
  updateMaintenanceMode: async (
    maintenance_mode: boolean,
    message?: string,
    duration_hours?: number,
    options?: {
      scheduled_start_at?: string | null
      scheduled_end_at?: string | null
      schedule_timezone?: string | null
      update_schedule?: boolean
      scope?: 'web' | 'electron' | 'both'
    }
  ) => {
    const response = await api.put<{
      maintenance_mode: boolean
      maintenance_web?: boolean
      maintenance_electron?: boolean
      scope?: 'web' | 'electron' | 'both'
      message: string
      effective_message: string
      duration_hours?: number | null
      expected_end_at?: string | null
      scheduled_start_at?: string | null
      schedule_timezone?: string | null
    }>('/api/v1/auth/maintenance', {
      maintenance_mode,
      message,
      duration_hours,
      scheduled_start_at: options?.scheduled_start_at ?? null,
      scheduled_end_at: options?.scheduled_end_at ?? null,
      schedule_timezone: options?.schedule_timezone ?? null,
      update_schedule: Boolean(options?.update_schedule),
      scope: options?.scope,
    })
    return response.data
  },
  getEmailTransport: async () => {
    const response = await api.get<{
      transport: 'auto' | 'graph' | 'smtp'
      effective_transport: 'graph' | 'smtp'
      env_transport: 'auto' | 'graph' | 'smtp'
      smtp_configured: boolean
      graph_configured: boolean
      email_from: string
      smtp_host: string
    }>('/api/v1/auth/email-transport')
    return response.data
  },
  updateEmailTransport: async (transport: 'auto' | 'graph' | 'smtp') => {
    const response = await api.put<{
      transport: 'auto' | 'graph' | 'smtp'
      effective_transport: 'graph' | 'smtp'
      env_transport: 'auto' | 'graph' | 'smtp'
      smtp_configured: boolean
      graph_configured: boolean
      email_from: string
      smtp_host: string
    }>('/api/v1/auth/email-transport', { transport })
    return response.data
  },
  getUpcDnkPrintIdAllowlist: async () => {
    const response = await api.get<{ emails: string[] }>('/api/v1/auth/upc-dnk-print-id-allowlist')
    return response.data
  },
  getUpcDnkPrintIdAccess: async () => {
    const response = await api.get<{ allowed: boolean }>('/api/v1/auth/upc-dnk-print-id-access')
    return response.data
  },
  updateUpcDnkPrintIdAllowlist: async (emails: string[]) => {
    const response = await api.put<{ emails: string[] }>(
      '/api/v1/auth/upc-dnk-print-id-allowlist',
      { emails },
    )
    return response.data
  },
  getMaintenanceBypassAllowlist: async () => {
    const response = await api.get<{ emails: string[] }>('/api/v1/auth/maintenance-bypass-allowlist')
    return response.data
  },
  getMaintenanceBypassAccess: async () => {
    const response = await api.get<{ allowed: boolean }>('/api/v1/auth/maintenance-bypass-access')
    return response.data
  },
  updateMaintenanceBypassAllowlist: async (emails: string[]) => {
    const response = await api.put<{ emails: string[] }>(
      '/api/v1/auth/maintenance-bypass-allowlist',
      { emails },
    )
    return response.data
  },
  presenceHeartbeat: async (payload: {
    session_id: string
    client_type: 'web' | 'electron'
    is_active: boolean
    path?: string
  }) => {
    const response = await api.post<{ ok: boolean; session_id: string; status: string }>(
      '/api/v1/auth/presence/heartbeat',
      payload,
    )
    return response.data
  },
  presenceLeave: async (session_id: string) => {
    const response = await api.post<{ ok: boolean; deleted: boolean }>(
      '/api/v1/auth/presence/leave',
      { session_id },
    )
    return response.data
  },
  getPresenceSessions: async () => {
    const response = await api.get<{
      as_of: string
      online_total: number
      web_count: number
      electron_count: number
      active_count: number
      idle_count: number
      online_grace_seconds: number
      active_seconds: number
      sessions: Array<{
        session_id: string
        user_id: string
        email: string | null
        display_name: string | null
        client_type: 'web' | 'electron' | string
        ip_address: string | null
        location: string | null
        location_city: string | null
        location_region: string | null
        location_country: string | null
        location_isp: string | null
        location_status?: string | null
        path: string | null
        status: 'active' | 'idle' | string
        last_heartbeat_at: string
        last_activity_at: string
        created_at: string
      }>
    }>('/api/v1/auth/presence/sessions')
    return response.data
  },
  recordAuditEvent: async (
    action: string,
    detail?: string,
    metadata?: Record<string, unknown>,
  ) => {
    const response = await api.post<{ ok: boolean; recorded: boolean }>(
      '/api/v1/audit/events',
      { action, detail, metadata },
    )
    return response.data
  },
  getToolHealth: async () => {
    const response = await api.get<ToolHealthSnapshot>('/api/v1/admin/tool-health', {
      timeout: 35_000,
    })
    return response.data
  },
  listAuditEvents: async (params?: {
    limit?: number
    action?: string
    category?: string
    search?: string
  }) => {
    const response = await api.get<{
      logs: AuditLogEntry[]
      available: boolean
      categories: string[]
      detail?: string
    }>('/api/v1/audit/events', {
      params: {
        limit: params?.limit ?? 200,
        ...(params?.action ? { action: params.action } : {}),
        ...(params?.category ? { category: params.category } : {}),
        ...(params?.search ? { search: params.search } : {}),
      },
    })
    return response.data
  },
  updateProfile: async (profileData: any) => {
    const response = await api.put('/api/v1/auth/profile', profileData)
    return response.data
  },
  updateDisplayName: async (displayName: string) => {
    const response = await api.patch('/api/v1/auth/me/display-name', {
      display_name: displayName
    })
    return response.data
  },
  confirmMfaEnrollment: async () => {
    const response = await api.post<{ message: string; mfa_enabled: boolean }>(
      '/api/v1/auth/mfa/confirm-enrollment'
    )
    return response.data
  },
}

// Jobs API
export const jobsApi = {
  createJob: async (jobData: {
    job_name: string
    upcs?: string[]
    use_managed_upcs?: boolean
    email_recipients?: string
    map_vendor_type?: MapVendorType
    keepa_offers_limit: number
    off_price_scope?: 'buybox_only' | 'buybox_and_non_buybox_below_map'
  }) => {
    const response = await api.post<BatchJob>('/api/v1/jobs', jobData)
    return response.data
  },
  
  listJobs: async (
    limit: number = 20,
    offset: number = 0,
    options?: { includeEnrichment?: boolean }
  ) => {
    const includeEnrichment = options?.includeEnrichment ?? true
    const response = await api.get<BatchJob[]>('/api/v1/jobs', {
      params: { limit, offset, include_enrichment: includeEnrichment }
    })
    return response.data
  },

  getJobStats: async () => {
    const response = await api.get<{
      total: number
      processing: number
      completed: number
      express_completed?: number
      failed: number
    }>('/api/v1/jobs/stats')
    return response.data
  },

  getKeepaTokenMeters: async () => {
    const response = await api.get<{
      pool_size: number
      keys: Array<{
        index: number
        label: string
        fingerprint: string
        ok: boolean
        tokens_left: number | null
        refill_rate: number | null
        refill_in_ms: number | null
        bucket_max: number | null
      }>
    }>('/api/v1/jobs/keepa-tokens')
    return response.data
  },
  
  getJob: async (jobId: string) => {
    const response = await api.get<BatchJob>(`/api/v1/jobs/${jobId}`)
    return response.data
  },
  
  updateJob: async (jobId: string, jobData: { job_name?: string; description?: string; email_recipients?: string }) => {
    const response = await api.put<BatchJob>(`/api/v1/jobs/${jobId}`, jobData)
    return response.data
  },
  
  getJobStatus: async (jobId: string) => {
    const response = await api.get<JobStatus>(`/api/v1/jobs/${jobId}/status`)
    return response.data
  },
  
  triggerJob: async (jobId: string) => {
    const response = await api.post(`/api/v1/jobs/${jobId}/trigger`)
    return response.data
  },

  stopJob: async (jobId: string) => {
    const response = await api.post(`/api/v1/jobs/${jobId}/stop`)
    return response.data
  },
  
  deleteJob: async (jobId: string) => {
    const response = await api.delete(`/api/v1/jobs/${jobId}`)
    return response.data
  },

  deleteCompletedJobs: async () => {
    const response = await api.delete<{ message: string; deleted_count: number }>(
      '/api/v1/jobs/completed'
    )
    return response.data
  },
}

export type EmailPoolEntry = { id: string; email: string; display_name?: string | null }
export type EmailGroupMemberRole = 'to' | 'bcc'
export type EmailGroupMember = { email: string; role: EmailGroupMemberRole }
export type EmailSavedList = {
  id: string
  name: string
  members: EmailGroupMember[]
  emails: string[]
}

export const emailRecipientsApi = {
  syncUsedToPool: async (): Promise<{ ok: boolean; discovered: number; inserted: number }> => {
    const response = await api.post<{ ok: boolean; discovered: number; inserted: number }>(
      '/api/v1/email-recipients/pool/sync-used'
    )
    return response.data
  },
  getRegistered: async (): Promise<string[]> => {
    const response = await api.get<{ emails: string[] }>('/api/v1/email-recipients/registered')
    return response.data.emails
  },
  getPool: async (): Promise<EmailPoolEntry[]> => {
    const response = await api.get<EmailPoolEntry[]>('/api/v1/email-recipients/pool')
    return response.data
  },
  addToPool: async (email: string, display_name?: string): Promise<EmailPoolEntry> => {
    const response = await api.post<EmailPoolEntry>('/api/v1/email-recipients/pool', { email, display_name })
    return response.data
  },
  updatePoolEntry: async (
    entryId: string,
    updates: { display_name?: string }
  ): Promise<EmailPoolEntry> => {
    const response = await api.patch<EmailPoolEntry>(`/api/v1/email-recipients/pool/${entryId}`, updates)
    return response.data
  },
  deletePoolEntry: async (entryId: string): Promise<void> => {
    await api.delete(`/api/v1/email-recipients/pool/${entryId}`)
  },
  getLists: async (): Promise<EmailSavedList[]> => {
    const response = await api.get<EmailSavedList[]>('/api/v1/email-recipients/lists')
    return response.data.map(normalizeEmailGroup)
  },
  createList: async (name: string, members: EmailGroupMember[]): Promise<EmailSavedList> => {
    const response = await api.post<EmailSavedList>('/api/v1/email-recipients/lists', { name, members })
    return normalizeEmailGroup(response.data)
  },
  updateList: async (
    listId: string,
    updates: { name?: string; members?: EmailGroupMember[] }
  ): Promise<EmailSavedList> => {
    const response = await api.patch<EmailSavedList>(`/api/v1/email-recipients/lists/${listId}`, updates)
    return normalizeEmailGroup(response.data)
  },
  deleteList: async (listId: string): Promise<void> => {
    await api.delete(`/api/v1/email-recipients/lists/${listId}`)
  },
}

function normalizeEmailGroup(raw: EmailSavedList | (Omit<EmailSavedList, 'members'> & { members?: EmailGroupMember[] })): EmailSavedList {
  const members: EmailGroupMember[] = Array.isArray(raw.members)
    ? raw.members.map((m) => ({
        email: String(m.email || '').trim().toLowerCase(),
        role: m.role === 'bcc' ? 'bcc' : 'to',
      })).filter((m) => m.email)
    : (raw.emails || []).map((email) => ({ email: String(email).trim().toLowerCase(), role: 'to' as const }))
  return {
    id: raw.id,
    name: raw.name,
    members,
    emails: members.map((m) => m.email),
  }
}

// Batches API
export const batchesApi = {
  stopBatch: async (batchId: string) => {
    const response = await api.post(`/api/v1/batches/${batchId}/stop`)
    return response.data
  },
}

// Reports API
export const reportsApi = {
  getPriceAlerts: async (jobId: string) => {
    const response = await api.get<ComprehensiveReportRow[]>(`/api/v1/reports/${jobId}`)
    return response.data
  },
  
  downloadExcel: async (jobId: string): Promise<{ blob: Blob; filename: string }> => {
    const response = await api.get(`/api/v1/reports/${jobId}/csv`, {
      responseType: 'blob',
    })
    const disposition = response.headers['content-disposition'] as string | undefined
    let filename = 'MSW_Overwatch_MAP_Report.xlsx'
    if (disposition) {
      const match = /filename="?([^";]+)"?/i.exec(disposition)
      if (match?.[1]) filename = match[1].trim()
    }
    // Report bytes are always XLSX; never save as .csv (Excel treats that as corrupt).
    if (!filename.toLowerCase().endsWith('.xlsx')) {
      filename = filename.replace(/\.[^.]+$/, '') + '.xlsx'
    }
    const blob =
      response.data instanceof Blob &&
      response.data.type ===
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        ? response.data
        : new Blob([response.data], {
            type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          })
    return { blob, filename }
  },
  
  resendEmail: async (jobId: string) => {
    const response = await api.post(`/api/v1/reports/${jobId}/email`)
    return response.data
  },

  getEmailDraft: async (jobId: string) => {
    const response = await api.get<ManualEmailDraft>(`/api/v1/reports/${jobId}/email-draft`)
    return response.data
  },

  openEmailDraft: async (jobId: string) => {
    const response = await api.post<ManualEmailDraftOpenResult>(
      `/api/v1/reports/${jobId}/email-draft/open`
    )
    return response.data
  },
}

// UPCs API
export const upcsApi = {
  listCategories: async () => {
    const response = await api.get<{ categories: string[] }>('/api/v1/upcs/categories')
    return response.data
  },

  addUPCs: async (upcs: string[], category: string = 'dnk') => {
    const upcsArray = Array.isArray(upcs) ? upcs : [upcs]
    const requestBody = { upcs: upcsArray, category }

    // Temporary debug logging
    console.log('addUPCs called with:', { upcs: upcsArray.length, category })
    console.log('Request body:', JSON.stringify(requestBody))

    try {
      const response = await api.post('/api/v1/upcs', requestBody)
      console.log('addUPCs success:', response.data)
      return response.data
    } catch (error: any) {
      console.error('addUPCs error:', error.response?.data)
      throw error
    }
  },
  
  listUPCs: async (limit: number = 100, offset: number = 0, category?: string, search?: string) => {
    const params: Record<string, string | number> = { limit, offset }
    if (category) params.category = category
    if (search && search.trim()) params.search = search.trim()
    const response = await api.get<UPC[]>('/api/v1/upcs', { params })
    return response.data
  },
  
  getUPCCount: async (category?: string, search?: string) => {
    const params: Record<string, string> = {}
    if (category) params.category = category
    if (search && search.trim()) params.search = search.trim()
    const response = await api.get<{ count: number }>('/api/v1/upcs/count', { params })
    return response.data
  },
  
  deleteUPC: async (upc: string, category?: string) => {
    const categoryParam = category ? `?category=${category}` : ''
    const response = await api.delete(`/api/v1/upcs/${upc}${categoryParam}`)
    return response.data
  },

  /** Bulk-delete listed UPCs for one vendor (one catalog notification for the batch). */
  deleteUPCsByList: async (upcs: string[], category: string) => {
    const response = await api.post<{
      deleted: number
      upcs_requested: number
      upcs_not_found: string[]
    }>('/api/v1/upcs/delete-by-upcs', { upcs, category })
    return response.data
  },
  
  deleteAllUPCs: async (category?: string) => {
    const categoryParam = category ? `?category=${category}` : ''
    const response = await api.delete(`/api/v1/upcs${categoryParam}`)
    return response.data
  },

  /** Download UPCs Excel (.xlsx) with one tab per vendor. Pass categories for a subset; omit/empty for all vendors. */
  exportUPCs: async (categories?: string[]) => {
    const params: Record<string, string> = {}
    if (categories?.length) {
      params.categories = categories.join(',')
    }
    const response = await api.get('/api/v1/upcs/export', {
      params,
      responseType: 'blob',
      timeout: 5 * 60 * 1000,
    })
    return response
  },
}

// MAP API
export const mapApi = {
  listVendors: async () => {
    const response = await api.get<{ vendors: string[] }>('/api/v1/map/vendors')
    return response.data
  },

  checkMAPDuplicates: async (
    maps: Array<{ upc: string; map_price: number; vendor_type: MapVendorType }>
  ) => {
    const response = await api.post('/api/v1/map/check-duplicates', maps)
    return response.data
  },

  /** UPCs from MAP rows that are not in Manage UPCs for the same vendor. */
  checkMissingManagedUPCs: async (
    maps: Array<{ upc: string; vendor_type: MapVendorType; map_price?: number }>
  ) => {
    const response = await api.post<{
      missing: Array<{ upc: string; vendor_type: string }>
      missing_count: number
      total_entries: number
      invalid: number
    }>('/api/v1/map/check-missing-managed-upcs', maps)
    return response.data
  },

  addMAPs: async (
    maps: Array<{ upc: string; map_price: number; vendor_type: MapVendorType }>,
    replaceDuplicates: boolean = false
  ) => {
    const response = await api.post(`/api/v1/map?replace_duplicates=${replaceDuplicates}`, maps)
    return response.data
  },

  listMAPs: async (
    limit: number = 100,
    offset: number = 0,
    search?: string,
    vendorType?: MapVendorType
  ) => {
    const params = new URLSearchParams()
    params.append('limit', limit.toString())
    params.append('offset', offset.toString())
    if (search && search.trim()) {
      params.append('search', search.trim())
    }
    if (vendorType) {
      params.append('vendor_type', vendorType)
    }
    const response = await api.get<MAP[]>(`/api/v1/map?${params.toString()}`)
    return response.data
  },

  getMAPCount: async (search?: string, vendorType?: MapVendorType) => {
    const params = new URLSearchParams()
    if (search && search.trim()) {
      params.append('search', search.trim())
    }
    if (vendorType) {
      params.append('vendor_type', vendorType)
    }
    const response = await api.get<{ count: number }>(`/api/v1/map/count?${params.toString()}`)
    return response.data
  },

  getMAPByUPC: async (upc: string, vendorType: MapVendorType = 'dnk') => {
    const params = new URLSearchParams()
    params.append('vendor_type', vendorType)
    const response = await api.get<MAP>(`/api/v1/map/${encodeURIComponent(upc)}?${params.toString()}`)
    return response.data
  },

  deleteMAP: async (upc: string, vendorType: MapVendorType) => {
    const params = new URLSearchParams()
    params.append('vendor_type', vendorType)
    const response = await api.delete(`/api/v1/map/${encodeURIComponent(upc)}?${params.toString()}`)
    return response.data
  },

  deleteAllMAPs: async (vendorType?: MapVendorType) => {
    const params = new URLSearchParams()
    if (vendorType) {
      params.append('vendor_type', vendorType)
    }
    const qs = params.toString()
    const response = await api.delete(`/api/v1/map${qs ? `?${qs}` : ''}`)
    return response.data
  },

  /** Delete all MAP rows for each UPC (DNK and CLK rows removed). */
  deleteMAPsByUpcs: async (upcs: string[]) => {
    const response = await api.post<{
      deleted_rows: number
      upcs_requested: number
      upcs_not_found: string[]
    }>('/api/v1/map/delete-by-upcs', { upcs })
    return response.data
  },

  /** Download MAP CSV. Pass vendorTypes for a subset; omit/empty for all vendors. */
  exportMAPs: async (vendorTypes?: string[]) => {
    const params: Record<string, string> = {}
    if (vendorTypes?.length) {
      params.vendor_types = vendorTypes.join(',')
    }
    const response = await api.get('/api/v1/map/export', {
      params,
      responseType: 'blob',
      timeout: 5 * 60 * 1000,
    })
    return response
  },
}

// Seller name mappings (Keepa seller ID → display name), stored in `seller_names`
export const sellersApi = {
  list: async () => {
    const response = await api.get<{ sellers: SellerName[]; total: number }>('/api/v1/sellers')
    return response.data
  },
  add: async (seller_id: string, seller_name: string) => {
    const response = await api.post('/api/v1/sellers', { seller_id, seller_name })
    return response.data
  },
  bulkUpsert: async (sellers: Array<{ seller_id: string; seller_name: string }>) => {
    const response = await api.post<{ message: string; count: number }>('/api/v1/sellers/bulk', { sellers })
    return response.data
  },
  update: async (seller_id: string, seller_name: string) => {
    const response = await api.put(`/api/v1/sellers/${encodeURIComponent(seller_id)}`, { seller_name })
    return response.data
  },
  delete: async (seller_id: string) => {
    const response = await api.delete(`/api/v1/sellers/${encodeURIComponent(seller_id)}`)
    return response.data
  },
  bulkDelete: async (seller_ids: string[]) => {
    const response = await api.post<{ message: string; count: number }>('/api/v1/sellers/bulk-delete', {
      seller_ids,
    })
    return response.data
  },
}

export type DailyRunInputMode = 'api' | 'uploaded'

export interface ModeScheduleRecipientRule {
  custom: boolean
  email_recipients: string
  email_bcc_recipients: string
}

export interface ModeScheduleTimeRule {
  custom: boolean
  hour: number | null
  minute: number | null
}

export interface ModeScheduleExtraRun {
  hour: number
  minute: number
  mode: DailyRunInputMode
  custom_recipients: boolean
  email_recipients: string
  email_bcc_recipients: string
}

export interface ModeScheduleDateOverride {
  date: string
  mode: DailyRunInputMode
  custom_recipients?: boolean
  email_recipients?: string
  email_bcc_recipients?: string
}

export interface ModeScheduleResponse {
  category: string
  enabled: boolean
  weekday_modes: Record<string, DailyRunInputMode>
  date_overrides: ModeScheduleDateOverride[]
  weekday_recipients?: Record<string, ModeScheduleRecipientRule>
  weekday_times?: Record<string, ModeScheduleTimeRule>
  weekday_extra_runs?: Record<string, ModeScheduleExtraRun[]>
  run_time?: string | null
  run_mode?: 'daily' | 'every_other_day' | 'custom_days' | string
  default_email_recipients?: string
  default_email_bcc_recipients?: string
  next_run_email_recipients?: string
  next_run_email_bcc_recipients?: string
  next_run_recipient_source?: 'vendor' | 'weekday' | 'date' | 'extra'
  storage_ready: boolean
  manual_input_mode: DailyRunInputMode
  timezone: string
  today: string
  today_mode: DailyRunInputMode
  next_run_date: string
  next_run_local: string | null
  next_run_mode: DailyRunInputMode
  uses_import_mode: boolean
  updated_at?: string | null
}

// Scheduler API
export const schedulerApi = {
  getNextRun: async (category: 'dnk' | 'clk' | 'obz' | 'ref' | 'bor' | 'sff' | 'tev' | 'cha' | 'jfs') => {
    const response = await api.get<SchedulerStatus>(`/api/v1/scheduler/next-run?category=${category}`)
    return response.data
  },
  getSettings: async (category: 'dnk' | 'clk' | 'obz' | 'ref' | 'bor' | 'sff' | 'tev' | 'cha' | 'jfs') => {
    const response = await api.get<SchedulerSettings>(`/api/v1/scheduler/settings?category=${category}`)
    return response.data
  },
  updateSettings: async (
    settings: {
      timezone?: string
      hour?: number
      minute?: number
      enabled?: boolean
      run_mode?: 'daily' | 'every_other_day' | 'custom_days'
      custom_days?: string[]
      anchor_date?: string | null
      email_recipients?: string | null
      email_bcc_recipients?: string | null
      input_mode?: 'api' | 'uploaded'
      uploaded_wait_timeout_seconds?: number
      email_subject_template?: string | null
      email_body_template?: string | null
    },
    category: 'dnk' | 'clk' | 'obz' | 'ref' | 'bor' | 'sff' | 'tev' | 'cha' | 'jfs'
  ) => {
    const response = await api.put<SchedulerSettings & { message: string }>(`/api/v1/scheduler/settings?category=${category}`, settings)
    return response.data
  },
  getCalendar: async () => {
    const response = await api.get<{
      generated_at: string
      vendors: Array<{
        category: string
        enabled: boolean
        timezone: string
        hour: number
        minute: number
        input_mode?: 'api' | 'uploaded'
        run_mode: 'daily' | 'every_other_day' | 'custom_days' | string
        custom_days: string[]
        anchor_date?: string | null
        scheduled_time: string
        next_run_time: string | null
        scheduler_job_present: boolean
        latest_job?: {
          id: string
          job_name: string
          status: string
          created_at: string
          completed_at?: string | null
        } | null
        is_ongoing: boolean
      }>
      ongoing_runs: Array<{
        id: string
        job_name: string
        category: string
        status: string
        created_at: string
        completed_at?: string | null
      }>
    }>('/api/v1/scheduler/calendar')
    return response.data
  },
  uploadReport: async (file: File, category: 'dnk' | 'clk' | 'obz' | 'ref' | 'bor' | 'sff' | 'tev' | 'cha' | 'jfs') => {
    const formData = new FormData()
    formData.append('file', file)
    // Let browser/axios set multipart boundary automatically.
    const response = await api.post(`/api/v1/scheduler/uploaded-report?category=${category}`, formData)
    return response.data as {
      message: string
      report_id: string
      category: string
      filename: string
      uploaded_for_date: string
      upc_count: number
      parse_status: 'pending' | 'processing' | 'completed' | 'failed'
    }
  },
  getLatestUploadedReport: async (category: 'dnk' | 'clk' | 'obz' | 'ref' | 'bor' | 'sff' | 'tev' | 'cha' | 'jfs') => {
    const response = await api.get(`/api/v1/scheduler/uploaded-report/latest?category=${category}`)
    return response.data as {
      report: null | {
        id: string
        category: string
        filename: string
        uploaded_for_date: string
        upc_count: number
        row_count?: number
        parse_status?: 'pending' | 'processing' | 'completed' | 'failed'
        parse_error?: string | null
        parsed_at?: string | null
        created_at: string
      }
    }
  },
  getLatestUploadedReportStatus: async (category: 'dnk' | 'clk' | 'obz' | 'ref' | 'bor' | 'sff' | 'tev' | 'cha' | 'jfs') => {
    const response = await api.get(`/api/v1/scheduler/uploaded-report/status?category=${category}`)
    return response.data as {
      report: null | {
        id: string
        parse_status?: 'pending' | 'processing' | 'completed' | 'failed'
        parse_error?: string | null
        upc_count?: number
        row_count?: number
        parsed_at?: string | null
        created_at: string
      }
    }
  },
  deleteUploadedReport: async (
    reportId: string,
    category: 'dnk' | 'clk' | 'obz' | 'ref' | 'bor' | 'sff' | 'tev' | 'cha' | 'jfs'
  ) => {
    const response = await api.delete(`/api/v1/scheduler/uploaded-report/${reportId}?category=${category}`)
    return response.data as { message: string; id: string; category: string }
  },
  rerunUploadedReport: async (category: 'dnk' | 'clk' | 'obz' | 'ref' | 'bor' | 'sff' | 'tev' | 'cha' | 'jfs') => {
    const response = await api.post(`/api/v1/scheduler/uploaded-report/rerun?category=${category}`)
    return response.data as { message: string }
  },
  getModeSchedule: async (category: 'dnk' | 'clk' | 'obz' | 'ref' | 'bor' | 'sff' | 'tev' | 'cha' | 'jfs') => {
    const response = await api.get<ModeScheduleResponse>(`/api/v1/scheduler/mode-schedule?category=${category}`)
    return response.data
  },
  updateModeSchedule: async (
    schedule: {
      enabled: boolean
      weekday_modes: Record<string, 'api' | 'uploaded'>
      date_overrides: ModeScheduleDateOverride[]
      weekday_recipients?: Record<string, ModeScheduleRecipientRule>
      weekday_times?: Record<string, ModeScheduleTimeRule>
      weekday_extra_runs?: Record<string, ModeScheduleExtraRun[]>
    },
    category: 'dnk' | 'clk' | 'obz' | 'ref' | 'bor' | 'sff' | 'tev' | 'cha' | 'jfs',
  ) => {
    const response = await api.put<ModeScheduleResponse & { message: string }>(
      `/api/v1/scheduler/mode-schedule?category=${category}`,
      schedule,
    )
    return response.data
  },
}

// Tools API
export const toolsApi = {
  getPublicTools: async () => {
    const response = await api.get<PublicTool[]>('/api/v1/tools/public')
    return response.data
  },
  
  createPublicTool: async (toolData: {
    name: string
    description: string
    url?: string
    video_url?: string
    developer: string
    category: string
    icon?: string
  }) => {
    const response = await api.post<PublicTool>('/api/v1/tools/public', toolData)
    return response.data
  },
  
  updatePublicTool: async (toolId: string, toolData: {
    name?: string
    description?: string
    url?: string
    video_url?: string
    developer?: string
    category?: string
    icon?: string
  }) => {
    const response = await api.put<PublicTool>(`/api/v1/tools/public/${toolId}`, toolData)
    return response.data
  },
  
  deletePublicTool: async (toolId: string) => {
    const response = await api.delete(`/api/v1/tools/public/${toolId}`)
    return response.data
  },
  
  starTool: async (toolId: string) => {
    const response = await api.post(`/api/v1/tools/public/${toolId}/star`)
    return response.data
  },
  
  unstarTool: async (toolId: string) => {
    const response = await api.delete(`/api/v1/tools/public/${toolId}/star`)
    return response.data
  },
  
  getStarredToolIds: async () => {
    const response = await api.get<{ starred_ids: string[] }>('/api/v1/tools/public/starred')
    return response.data.starred_ids
  },
  
  getMyToolbox: async () => {
    const response = await api.get<{ public_tools: PublicTool[]; job_aids: JobAid[] }>('/api/v1/tools/my-toolbox')
    return response.data
  },
  // User Tools (personal tools)
  getUserTools: async () => {
    const response = await api.get<UserTool[]>('/api/v1/tools/user')
    return response.data
  },
  createUserTool: async (toolData: {
    name: string
    description?: string
    url: string
    developer?: string
    category?: string
    icon?: string
  }) => {
    const response = await api.post<UserTool>('/api/v1/tools/user', toolData)
    return response.data
  },
  updateUserTool: async (toolId: string, toolData: {
    name?: string
    description?: string
    url?: string
    developer?: string
    category?: string
    icon?: string
  }) => {
    const response = await api.put<UserTool>(`/api/v1/tools/user/${toolId}`, toolData)
    return response.data
  },
  deleteUserTool: async (toolId: string) => {
    const response = await api.delete(`/api/v1/tools/user/${toolId}`)
    return response.data
  },
  getMicroTools: async () => {
    const response = await api.get<MicroToolRecord[]>('/api/v1/tools/micro-tools')
    return response.data
  },
  createMicroTool: async (toolData: {
    name: string
    description?: string
    url: string
    action_label?: string
    tags?: string[]
    extra_links?: { label: string; url: string }[]
  }) => {
    const response = await api.post<MicroToolRecord>('/api/v1/tools/micro-tools', toolData)
    return response.data
  },
  updateMicroTool: async (
    toolId: string,
    toolData: {
      name?: string
      description?: string
      url?: string
      action_label?: string
      tags?: string[]
      extra_links?: { label: string; url: string }[]
    }
  ) => {
    const response = await api.put<MicroToolRecord>(`/api/v1/tools/micro-tools/${toolId}`, toolData)
    return response.data
  },
  deleteMicroTool: async (toolId: string) => {
    const response = await api.delete(`/api/v1/tools/micro-tools/${toolId}`)
    return response.data
  },
  downloadMicroToolFile: async (toolId: string) => {
    const response = await api.get(`/api/v1/tools/micro-tools/${toolId}/download`, {
      responseType: 'blob',
    })
    return response
  },
  // Job Aids
  getJobAids: async () => {
    const response = await api.get<JobAid[]>('/api/v1/tools/job-aids')
    return response.data
  },
  createJobAid: async (aidData: {
    name: string
    description?: string
    url: string
    video_url?: string
    developer?: string
    category?: string
    icon?: string
  }) => {
    const response = await api.post<JobAid>('/api/v1/tools/job-aids', aidData)
    return response.data
  },
  updateJobAid: async (aidId: string, aidData: {
    name?: string
    description?: string
    url?: string
    video_url?: string
    developer?: string
    category?: string
    icon?: string
  }) => {
    const response = await api.put<JobAid>(`/api/v1/tools/job-aids/${aidId}`, aidData)
    return response.data
  },
  deleteJobAid: async (aidId: string) => {
    const response = await api.delete(`/api/v1/tools/job-aids/${aidId}`)
    return response.data
  },
  starJobAid: async (aidId: string) => {
    const response = await api.post(`/api/v1/tools/job-aids/${aidId}/star`)
    return response.data
  },
  unstarJobAid: async (aidId: string) => {
    const response = await api.delete(`/api/v1/tools/job-aids/${aidId}/star`)
    return response.data
  },
  getStarredJobAidIds: async () => {
    const response = await api.get<{ starred_ids: string[] }>('/api/v1/tools/job-aids/starred')
    return response.data.starred_ids
  },
}

// Quick Access Links API
export const quickAccessApi = {
  getLinks: async () => {
    const response = await api.get<QuickAccessLink[]>('/api/v1/quick-access')
    return response.data
  },
  createLink: async (linkData: {
    title: string
    url: string
    icon?: string
    display_order?: number
    group_id?: string | null
  }) => {
    const response = await api.post<QuickAccessLink>('/api/v1/quick-access', linkData)
    return response.data
  },
  updateLink: async (linkId: string, linkData: {
    title?: string
    url?: string
    icon?: string
    display_order?: number
    group_id?: string | null
    place_in_group?: boolean
  }) => {
    const response = await api.put<QuickAccessLink>(`/api/v1/quick-access/${linkId}`, linkData)
    return response.data
  },
  deleteLink: async (linkId: string) => {
    const response = await api.delete(`/api/v1/quick-access/${linkId}`)
    return response.data
  },
  getGroups: async () => {
    const response = await api.get<QuickAccessGroup[]>('/api/v1/quick-access/groups')
    return response.data
  },
  createGroup: async (title: string) => {
    const response = await api.post<QuickAccessGroup>('/api/v1/quick-access/groups', { title })
    return response.data
  },
  renameGroup: async (groupId: string, title: string) => {
    const response = await api.patch<QuickAccessGroup>(
      `/api/v1/quick-access/groups/${groupId}`,
      { title },
    )
    return response.data
  },
  shareGroup: async (groupId: string, emails: string[]) => {
    const response = await api.put<QuickAccessGroup>(
      `/api/v1/quick-access/groups/${groupId}/shares`,
      { emails },
    )
    return response.data
  },
  deleteGroup: async (groupId: string) => {
    const response = await api.delete(`/api/v1/quick-access/groups/${groupId}`)
    return response.data
  },
  searchPeople: async (q: string) => {
    const response = await api.get<QuickAccessPerson[]>('/api/v1/quick-access/people', {
      params: { q },
    })
    return response.data
  },
}

// Dashboard Widgets API
export const dashboardApi = {
  getWidgets: async () => {
    const response = await api.get<DashboardWidget[]>('/api/v1/dashboard/widgets')
    return response.data
  },
  updateWidgetOrder: async (widgets: { widget_id: string; display_order: number }[]) => {
    const response = await api.post<DashboardWidget[]>('/api/v1/dashboard/widgets/order', { widgets })
    return response.data
  },
}

/** Dev-only weekly/monthly/yearly off-price counts from daily runs (all vendors). */
export interface OffPriceAnalyticsVendor {
  code: string
  name: string
  off_price_count: number
  run_count: number
  scheduler_enabled: boolean
  sellers?: Array<{ seller_name: string; hits: number }>
}

export interface OffPriceAnalyticsResponse {
  period: 'daily' | 'weekly' | 'monthly' | 'yearly'
  period_key: string
  period_label: string
  offset?: number
  start: string
  end: string
  total_off_price_count: number
  total_run_count: number
  distinct_sellers?: number
  vendors_with_hits?: number
  vendors: OffPriceAnalyticsVendor[]
  archived?: boolean
  source?: string
}

export interface OffPriceAnalyticsArchiveMeta {
  id: string
  period_type: 'daily' | 'weekly' | 'monthly' | 'yearly'
  period_key: string
  period_label: string
  period_start: string
  period_end: string
  total_off_price_count: number
  total_run_count: number
  distinct_sellers: number
  vendors_with_hits: number
  source: string
  created_at: string
  updated_at: string
}

export interface OffPriceLiveBootstrapResponse {
  periods: Record<'daily' | 'weekly' | 'monthly' | 'yearly', OffPriceAnalyticsResponse>
  yearly_archives: OffPriceAnalyticsResponse[]
  monthly_archives: OffPriceAnalyticsArchiveMeta[]
  tracking_settings?: Array<{
    vendor_code: string
    vendor_name: string
    tracking_enabled: boolean
  }>
  hit_alerts?: Array<{
    vendor_code: string
    vendor_name: string
    today_hits: number
    yesterday_hits: number
    last_run_hits?: number
    last_run_period_key?: string | null
    last_run_label?: string | null
    delta: number
  }>
  hit_alert_threshold?: number
}

export interface DailyKeepaOffPriceListingRow {
  Vendor: string
  Job: string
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

export interface DailyKeepaOffPriceListings {
  day: string
  period_label: string
  has_daily_runs: boolean
  empty_message: string | null
  runs: Array<{
    vendor_code: string
    vendor_name: string
    job_id: string
    job_name?: string | null
    completed_at?: string | null
    row_count: number
    error?: string
  }>
  rows: DailyKeepaOffPriceListingRow[]
}

export const analyticsApi = {
  getOffPrice: async (params: {
    period: 'daily' | 'weekly' | 'monthly' | 'yearly'
    offset?: number
    persist?: boolean
  }) => {
    const response = await api.get<OffPriceAnalyticsResponse>('/api/v1/analytics/off-price', {
      params: {
        period: params.period,
        offset: params.offset ?? 0,
        persist: params.persist ?? true,
      },
      timeout: 60_000,
    })
    return response.data
  },

  getLiveBootstrap: async () => {
    const response = await api.get<OffPriceLiveBootstrapResponse>(
      '/api/v1/analytics/off-price/live-bootstrap',
      { timeout: 30_000 },
    )
    return response.data
  },

  getDailyKeepaOffPriceListings: async (vendorCodes?: string[]) => {
    const response = await api.get<DailyKeepaOffPriceListings>(
      '/api/v1/analytics/off-price/daily-listings',
      {
        params: {
          vendor_codes: vendorCodes?.length ? vendorCodes.join(',') : undefined,
        },
        timeout: 90_000,
      },
    )
    return response.data
  },

  listArchives: async (params?: {
    period_type?: 'daily' | 'weekly' | 'monthly' | 'yearly'
    limit?: number
    exclude_demo?: boolean
  }) => {
    const response = await api.get<{ archives: OffPriceAnalyticsArchiveMeta[]; available: boolean }>(
      '/api/v1/analytics/off-price/archives',
      {
        params: {
          period_type: params?.period_type,
          limit: params?.limit,
          exclude_demo: params?.exclude_demo ?? true,
        },
      },
    )
    return response.data
  },

  getArchive: async (periodType: string, periodKey: string) => {
    const response = await api.get<OffPriceAnalyticsResponse>(
      `/api/v1/analytics/off-price/archives/${periodType}/${periodKey}`,
    )
    return response.data
  },

  seedDemoHistory: async () => {
    const response = await api.post<{ seeded: string[]; count: number }>(
      '/api/v1/analytics/off-price/seed-demo-history',
    )
    return response.data
  },

  deleteDemoSnapshots: async () => {
    const response = await api.delete<{ deleted: number; available: boolean; detail?: string }>(
      '/api/v1/analytics/off-price/demo-snapshots',
    )
    return response.data
  },

  listTracking: async () => {
    const response = await api.get<{
      vendors: Array<{
        vendor_code: string
        vendor_name: string
        tracking_enabled: boolean
        updated_at?: string | null
        updated_by?: string | null
      }>
    }>('/api/v1/analytics/off-price/tracking')
    return response.data
  },

  setTracking: async (vendorCode: string, enabled: boolean) => {
    const response = await api.put<{
      vendor_code: string
      vendor_name: string
      tracking_enabled: boolean
      updated_at?: string | null
      user_id?: string
    }>(`/api/v1/analytics/off-price/tracking/${vendorCode}`, null, {
      params: { enabled },
    })
    return response.data
  },

  listDownloadLogs: async (limit = 50) => {
    const response = await api.get<{
      logs: Array<{
        id: string | null
        user_id: string | null
        user_display_name: string | null
        user_email: string | null
        vendor_codes: string[]
        vendor_scope: 'all' | 'selected'
        vendor_label: string
        filename: string | null
        period: string | null
        downloaded_at: string
      }>
      available: boolean
    }>('/api/v1/analytics/off-price/download-logs', { params: { limit } })
    return response.data
  },

  recordDownloadLog: async (body: {
    vendor_codes: string[]
    filename?: string
    period?: string
  }) => {
    const response = await api.post('/api/v1/analytics/off-price/download-logs', body)
    return response.data
  },

  emailReport: async (body: {
    file: Blob
    filename: string
    email_recipients: string
    email_bcc_recipients?: string
    vendor_codes: string[]
    period?: string
  }) => {
    const form = new FormData()
    form.append('file', body.file, body.filename)
    form.append('filename', body.filename)
    form.append('email_recipients', body.email_recipients || '')
    form.append('email_bcc_recipients', body.email_bcc_recipients || '')
    form.append('vendor_codes', body.vendor_codes.join(','))
    form.append('period', body.period || '')
    const response = await api.post<{
      sent: boolean
      filename: string
      to_count: number
      bcc_count: number
      vendor_codes: string[]
    }>('/api/v1/analytics/off-price/email-report', form)
    return response.data
  },

  runMismatchTest: async (offset = 0) => {
    const response = await api.post<OffPriceMismatchTestResult>(
      '/api/v1/analytics/off-price/mismatch-test',
      null,
      { params: { offset }, timeout: 90_000 },
    )
    return response.data
  },

  fixMismatch: async (offset = 0) => {
    const response = await api.post<OffPriceMismatchFixResult>(
      '/api/v1/analytics/off-price/mismatch-fix',
      null,
      { params: { offset }, timeout: 120_000 },
    )
    return response.data
  },
}

export interface OffPriceMismatchRow {
  vendor_code: string
  vendor_name: string
  actual_counted: number
  analytics_counted: number
  discrepancy: number
  run_count: number
}

export interface OffPriceMismatchTestResult {
  period: string
  period_key: string
  period_label: string
  offset: number
  start: string
  end: string
  has_mismatch: boolean
  analytics_source: string
  actual_total: number
  analytics_total: number
  actual_run_count: number
  analytics_run_count: number
  jobs_checked: number
  mismatches: OffPriceMismatchRow[]
  message: string
}

export interface OffPriceMismatchFixResult {
  fixed: boolean
  refreshed: string[]
  before: OffPriceMismatchTestResult
  after: OffPriceMismatchTestResult
  daily: {
    period_key?: string
    period_label?: string
    total_off_price_count?: number
    total_run_count?: number
  }
  message: string
}

export interface FeedbackItem {
  user_id: string
  id: string
  company: string
  first_name: string
  last_name: string
  submitted_name: string
  position: string
  signature: string
  message: string | null
  created_at: string
}

export const mySpaceNotesApi = {
  list: async () => {
    const response = await api.get<MySpaceNote[]>('/api/v1/my-space/notes')
    return response.data
  },
  create: async (body: { title: string; content?: string }) => {
    const response = await api.post<MySpaceNote>('/api/v1/my-space/notes', body)
    return response.data
  },
  update: async (noteId: string, body: { title?: string; content?: string }) => {
    const response = await api.patch<MySpaceNote>(`/api/v1/my-space/notes/${noteId}`, body)
    return response.data
  },
  delete: async (noteId: string): Promise<void> => {
    await api.delete(`/api/v1/my-space/notes/${noteId}`)
  },
}

export const feedbackApi = {
  listMine: async (): Promise<FeedbackItem[]> => {
    const response = await api.get<FeedbackItem[]>('/api/v1/feedback/me')
    return response.data
  },

  listAllForAdmin: async (): Promise<FeedbackItem[]> => {
    const response = await api.get<FeedbackItem[]>('/api/v1/feedback/all')
    return response.data
  },

  delete: async (feedbackId: string): Promise<void> => {
    await api.delete(`/api/v1/feedback/${feedbackId}`)
  },

  patch: async (
    feedbackId: string,
    body: {
      first_name: string
      last_name: string
      position: string
      signature: string
      message?: string
    },
  ) => {
    const response = await api.patch<FeedbackItem>(`/api/v1/feedback/${feedbackId}`, body)
    return response.data
  },

  submit: async (body: {
    first_name: string
    last_name: string
    position: string
    signature: string
    message?: string
  }) => {
    const response = await api.post<FeedbackItem>('/api/v1/feedback', body)
    return response.data
  },
}

export interface ChatUser {
  id: string
  name: string
  email: string | null
  online: boolean
}

export interface ChatMember extends ChatUser {
  last_read_at: string | null
}

export interface ChatAttachment {
  name: string
  size: number
  mime_type: string
}

export interface ChatReaction {
  emoji: string
  count: number
  reacted_by_me: boolean
}

export interface ChatMessage {
  id: string
  conversation_id: string
  sender_id: string | null
  body: string
  created_at: string
  deleted: boolean
  attachment?: ChatAttachment | null
  reactions?: ChatReaction[]
  pinned?: boolean
  pinned_at?: string | null
  pinned_by?: string | null
  edited?: boolean
  edited_at?: string | null
}

export interface ChatUploadTicket {
  path: string
  upload_url: string
  max_bytes: number
}

export interface ChatConversation {
  id: string
  is_group: boolean
  kind?: 'direct' | 'group' | 'channel'
  title: string | null
  icon?: string | null
  image_url?: string | null
  posting_restricted?: boolean
  can_post?: boolean
  can_manage?: boolean
  can_customize?: boolean
  created_by: string | null
  created_at: string
  last_message_at: string | null
  last_message: { body: string; sender_id: string | null; created_at: string } | null
  members: ChatMember[]
  unread_count: number
  muted?: boolean
}

export interface ChatConversationCreate {
  member_ids?: string[]
  title?: string
  kind?: 'direct' | 'group' | 'channel'
  icon?: string | null
  posting_restricted?: boolean
}

export interface ChatConversationUpdate {
  title?: string | null
  icon?: string | null
  posting_restricted?: boolean
  clear_icon?: boolean
}

export const messengerApi = {
  listUsers: async (): Promise<ChatUser[]> => {
    const response = await api.get<{ users: ChatUser[] }>('/api/v1/messenger/users')
    return response.data.users ?? []
  },

  getUnreadCount: async (): Promise<number> => {
    const response = await api.get<{ count: number }>('/api/v1/messenger/unread-count')
    return response.data.count ?? 0
  },

  listConversations: async (): Promise<ChatConversation[]> => {
    const response = await api.get<{ conversations: ChatConversation[] }>('/api/v1/messenger/conversations')
    return response.data.conversations ?? []
  },

  getConversation: async (conversationId: string): Promise<ChatConversation> => {
    const response = await api.get<ChatConversation>(`/api/v1/messenger/conversations/${conversationId}`)
    return response.data
  },

  createConversation: async (body: ChatConversationCreate): Promise<ChatConversation> => {
    const response = await api.post<ChatConversation>('/api/v1/messenger/conversations', body)
    return response.data
  },

  updateConversation: async (conversationId: string, body: ChatConversationUpdate): Promise<ChatConversation> => {
    const response = await api.patch<ChatConversation>(`/api/v1/messenger/conversations/${conversationId}`, body)
    return response.data
  },

  listMessages: async (
    conversationId: string,
    params: { limit?: number; before?: string; after?: string } = {},
  ): Promise<{ messages: ChatMessage[]; has_more: boolean; pins: ChatMessage[] }> => {
    const response = await api.get<{ messages: ChatMessage[]; has_more: boolean; pins?: ChatMessage[] }>(
      `/api/v1/messenger/conversations/${conversationId}/messages`,
      { params },
    )
    return {
      messages: response.data.messages ?? [],
      has_more: Boolean(response.data.has_more),
      pins: response.data.pins ?? [],
    }
  },

  sendMessage: async (
    conversationId: string,
    body: string,
    attachment?: { path: string; name: string; mime_type: string },
  ): Promise<ChatMessage> => {
    const response = await api.post<ChatMessage>(
      `/api/v1/messenger/conversations/${conversationId}/messages`,
      attachment ? { body, attachment } : { body },
    )
    return response.data
  },

  requestUpload: async (
    conversationId: string,
    file: { file_name: string; size: number },
  ): Promise<ChatUploadTicket> => {
    const response = await api.post<ChatUploadTicket>(
      `/api/v1/messenger/conversations/${conversationId}/attachments`,
      file,
    )
    return response.data
  },

  discardUpload: async (conversationId: string, path: string): Promise<void> => {
    await api.post(`/api/v1/messenger/conversations/${conversationId}/attachments/discard`, { path })
  },

  getAttachmentLink: async (
    messageId: string,
    download = false,
  ): Promise<{ url: string; expires_in: number }> => {
    const response = await api.get<{ url: string; expires_in: number }>(
      `/api/v1/messenger/messages/${messageId}/attachment`,
      { params: download ? { download: true } : {} },
    )
    return response.data
  },

  markRead: async (conversationId: string): Promise<{ conversation_id: string; last_read_at: string }> => {
    const response = await api.post(`/api/v1/messenger/conversations/${conversationId}/read`)
    return response.data
  },

  leaveConversation: async (conversationId: string): Promise<void> => {
    await api.post(`/api/v1/messenger/conversations/${conversationId}/leave`)
  },

  hideConversation: async (conversationId: string): Promise<void> => {
    await api.post(`/api/v1/messenger/conversations/${conversationId}/hide`)
  },

  setConversationMuted: async (conversationId: string, muted: boolean): Promise<ChatConversation> => {
    const response = await api.patch<ChatConversation>(
      `/api/v1/messenger/conversations/${conversationId}/preferences`,
      { muted },
    )
    return response.data
  },

  setChannelMembers: async (conversationId: string, memberIds: string[]): Promise<ChatConversation> => {
    const response = await api.put<ChatConversation>(
      `/api/v1/messenger/conversations/${conversationId}/members`,
      { member_ids: memberIds },
    )
    return response.data
  },

  requestImageUpload: async (
    conversationId: string,
    file: { file_name: string; size: number },
  ): Promise<ChatUploadTicket> => {
    const response = await api.post<ChatUploadTicket>(
      `/api/v1/messenger/conversations/${conversationId}/image`,
      file,
    )
    return response.data
  },

  setConversationImage: async (conversationId: string, path: string): Promise<ChatConversation> => {
    const response = await api.put<ChatConversation>(
      `/api/v1/messenger/conversations/${conversationId}/image`,
      { path },
    )
    return response.data
  },

  clearConversationImage: async (conversationId: string): Promise<ChatConversation> => {
    const response = await api.delete<ChatConversation>(
      `/api/v1/messenger/conversations/${conversationId}/image`,
    )
    return response.data
  },

  discardImageUpload: async (conversationId: string, path: string): Promise<void> => {
    await api.post(`/api/v1/messenger/conversations/${conversationId}/image/discard`, { path })
  },

  unsendMessage: async (messageId: string): Promise<ChatMessage> => {
    const response = await api.delete<ChatMessage>(`/api/v1/messenger/messages/${messageId}`)
    return response.data
  },

  editMessage: async (messageId: string, body: string): Promise<ChatMessage> => {
    const response = await api.patch<ChatMessage>(`/api/v1/messenger/messages/${messageId}`, { body })
    return response.data
  },

  setMessagePinned: async (messageId: string, pinned: boolean): Promise<ChatMessage> => {
    const response = await api.post<ChatMessage>(`/api/v1/messenger/messages/${messageId}/pin`, { pinned })
    return response.data
  },

  toggleReaction: async (messageId: string, emoji: string): Promise<ChatMessage> => {
    const response = await api.post<ChatMessage>(`/api/v1/messenger/messages/${messageId}/reactions`, {
      emoji,
    })
    return response.data
  },
}

export const notificationsApi = {
  getCatalog: async (): Promise<{
    items: Array<{
      type: string
      priority: 'critical' | 'warning' | 'info' | string
      title_template: string
      message_template: string
    }>
  }> => {
    const response = await api.get(`/api/v1/notifications/catalog`)
    return response.data
  },

  getNotifications: async (unreadOnly: boolean = false, limit: number = 50): Promise<Notification[]> => {
    const response = await api.get(`/api/v1/notifications`, {
      params: { unread_only: unreadOnly, limit }
    })
    return response.data
  },
  
  getUnreadCount: async (): Promise<number> => {
    const response = await api.get(`/api/v1/notifications/unread-count`)
    return response.data.count
  },
  
  markAsRead: async (notificationId: string): Promise<Notification> => {
    const response = await api.put(`/api/v1/notifications/${notificationId}/read`)
    return response.data
  },
  
  markAllAsRead: async (): Promise<void> => {
    await api.put(`/api/v1/notifications/read-all`)
  },
  
  deleteNotification: async (notificationId: string): Promise<void> => {
    await api.delete(`/api/v1/notifications/${notificationId}`)
  },
  
  clearNotifications: async (): Promise<void> => {
    await api.delete(`/api/v1/notifications`)
  },
}

export const cliChatApi = {
  sendTurn: async (
    message: string,
    sessionId?: string | null
  ): Promise<{ session_id: string; reply: string }> => {
    const body: { message: string; session_id?: string } = { message }
    if (sessionId) body.session_id = sessionId
    const response = await api.post('/api/v1/cli-chat/turn', body)
    return response.data
  },

  listSessions: async (): Promise<CliChatSession[]> => {
    const response = await api.get<{ sessions: CliChatSession[] }>('/api/v1/cli-chat/sessions')
    return response.data.sessions ?? []
  },

  getHistory: async (sessionId: string): Promise<CliChatMessage[]> => {
    const response = await api.get<{ messages: CliChatMessage[] }>(
      `/api/v1/cli-chat/sessions/${sessionId}/messages`
    )
    return response.data.messages ?? []
  },
}

export type ManifestGeneratorResult = {
  blob: Blob
  filename: string
  fileCount: number
  primaryVendor: string
  skuCount: number
  totalUnits: number
}

export const manifestGeneratorApi = {
  generate: async (file: File): Promise<ManifestGeneratorResult> => {
    const form = new FormData()
    form.append('file', file)
    try {
      const response = await api.post<Blob>('/api/v1/manifest-generator/generate', form, {
        responseType: 'blob',
        timeout: 120_000,
      })
      const headers = response.headers || {}
      const filenameHeader = headers['x-manifest-zip-filename']
      const disposition = headers['content-disposition'] as string | undefined
      let filename =
        (typeof filenameHeader === 'string' && filenameHeader.trim()) || 'FBA Manifests.zip'
      if ((!filenameHeader || !String(filenameHeader).trim()) && disposition) {
        const match = /filename="?([^";]+)"?/i.exec(disposition)
        if (match?.[1]) filename = match[1]
      }
      return {
        blob: response.data,
        filename,
        fileCount: Number(headers['x-manifest-file-count'] || 0),
        primaryVendor: String(headers['x-manifest-primary-vendor'] || ''),
        skuCount: Number(headers['x-manifest-sku-count'] || 0),
        totalUnits: Number(headers['x-manifest-total-units'] || 0),
      }
    } catch (err: unknown) {
      const ax = err as {
        response?: { data?: Blob | { detail?: string }; status?: number }
        message?: string
      }
      const data = ax.response?.data
      if (data instanceof Blob) {
        try {
          const text = await data.text()
          const parsed = JSON.parse(text) as { detail?: string }
          if (parsed?.detail) {
            throw Object.assign(new Error(parsed.detail), {
              response: { data: { detail: parsed.detail }, status: ax.response?.status },
            })
          }
        } catch (inner) {
          if (inner instanceof Error && (inner as { response?: unknown }).response) {
            throw inner
          }
        }
      }
      throw err
    }
  },
}

export type PackListManifestResult = {
  blob: Blob
  filename: string
  fileCount: number
  primaryVendor: string
  skuCount: number
  totalUnits: number
}

export type PackListTransferOrderResult = {
  blob: Blob
  filename: string
  orderCount: number
  rowCount: number
  skuCount: number
  primaryVendor: string
}

export const packListManifestApi = {
  generate: async (file: File): Promise<PackListManifestResult> => {
    const form = new FormData()
    form.append('file', file)
    try {
      const response = await api.post<Blob>('/api/v1/pack-list-manifest-generator/generate', form, {
        responseType: 'blob',
        timeout: 120_000,
      })
      const headers = response.headers || {}
      const filenameHeader = headers['x-manifest-zip-filename']
      const disposition = headers['content-disposition'] as string | undefined
      let filename =
        (typeof filenameHeader === 'string' && filenameHeader.trim()) || 'AMZ MANIFEST OUTPUT.zip'
      if ((!filenameHeader || !String(filenameHeader).trim()) && disposition) {
        const match = /filename="?([^";]+)"?/i.exec(disposition)
        if (match?.[1]) filename = match[1]
      }
      return {
        blob: response.data,
        filename,
        fileCount: Number(headers['x-manifest-file-count'] || 0),
        primaryVendor: String(headers['x-manifest-primary-vendor'] || ''),
        skuCount: Number(headers['x-manifest-sku-count'] || 0),
        totalUnits: Number(headers['x-manifest-total-units'] || 0),
      }
    } catch (err: unknown) {
      const ax = err as {
        response?: { data?: Blob | { detail?: string }; status?: number }
        message?: string
      }
      const data = ax.response?.data
      if (data instanceof Blob) {
        try {
          const text = await data.text()
          const parsed = JSON.parse(text) as { detail?: string }
          if (parsed?.detail) {
            throw Object.assign(new Error(parsed.detail), {
              response: { data: { detail: parsed.detail }, status: ax.response?.status },
            })
          }
        } catch (inner) {
          if (inner instanceof Error && (inner as { response?: unknown }).response) {
            throw inner
          }
        }
      }
      throw err
    }
  },
  generateTransferOrder: async (file: File): Promise<PackListTransferOrderResult> => {
    const form = new FormData()
    form.append('file', file)
    try {
      const response = await api.post<Blob>(
        '/api/v1/pack-list-manifest-generator/generate-transfer-order',
        form,
        {
          responseType: 'blob',
          timeout: 120_000,
        },
      )
      const headers = response.headers || {}
      const filenameHeader = headers['x-transfer-order-filename']
      const disposition = headers['content-disposition'] as string | undefined
      let filename =
        (typeof filenameHeader === 'string' && filenameHeader.trim()) ||
        'NETSUITE TRANSFER ORDER OUTPUT.xlsx'
      if ((!filenameHeader || !String(filenameHeader).trim()) && disposition) {
        const match = /filename="?([^";]+)"?/i.exec(disposition)
        if (match?.[1]) filename = match[1]
      }
      return {
        blob: response.data,
        filename,
        orderCount: Number(headers['x-transfer-order-count'] || 0),
        rowCount: Number(headers['x-transfer-order-row-count'] || 0),
        skuCount: Number(headers['x-transfer-order-sku-count'] || 0),
        primaryVendor: String(headers['x-transfer-order-primary-vendor'] || ''),
      }
    } catch (err: unknown) {
      const ax = err as {
        response?: { data?: Blob | { detail?: string }; status?: number }
        message?: string
      }
      const data = ax.response?.data
      if (data instanceof Blob) {
        try {
          const text = await data.text()
          const parsed = JSON.parse(text) as { detail?: string }
          if (parsed?.detail) {
            throw Object.assign(new Error(parsed.detail), {
              response: { data: { detail: parsed.detail }, status: ax.response?.status },
            })
          }
        } catch (inner) {
          if (inner instanceof Error && (inner as { response?: unknown }).response) {
            throw inner
          }
        }
      }
      throw err
    }
  },
}

async function readBlobError(err: unknown): Promise<never> {
  const ax = err as {
    response?: { data?: Blob | { detail?: string }; status?: number }
    message?: string
  }
  const data = ax.response?.data
  if (data instanceof Blob) {
    try {
      const text = await data.text()
      const parsed = JSON.parse(text) as { detail?: string }
      if (parsed?.detail) {
        throw Object.assign(new Error(parsed.detail), {
          response: { data: { detail: parsed.detail }, status: ax.response?.status },
        })
      }
    } catch (inner) {
      if (inner instanceof Error && (inner as { response?: unknown }).response) {
        throw inner
      }
    }
  }
  throw err
}

export type FbaBoxContentsResult = {
  blob: Blob
  filename: string
  rowCount: number
  boxCount: number
  upcCount: number
  totalQty: number
  shipmentId: string
}

export type FbaCartonNumbersShipment = { shipmentId: string; boxCount: number }

export type FbaCartonNumbersResult = {
  blob: Blob
  filename: string
  shipmentCount: number
  boxCount: number
  skippedCount: number
  shipments: FbaCartonNumbersShipment[]
}

export type FbaBoxContentsDnkCompareResult = FbaBoxContentsResult & {
  remappedCount: number
  addedCount: number
  addedQty: number
  removedCount: number
  removedQty: number
  lastBox: number
}

export const fbaBoxContentsApi = {
  generate: async (file: File): Promise<FbaBoxContentsResult> => {
    const form = new FormData()
    form.append('file', file)
    try {
      const response = await api.post<Blob>('/api/v1/fba-box-contents/generate', form, {
        responseType: 'blob',
        timeout: 120_000,
      })
      const headers = response.headers || {}
      const filenameHeader = headers['x-fba-filename']
      const disposition = headers['content-disposition'] as string | undefined
      let filename =
        (typeof filenameHeader === 'string' && filenameHeader.trim()) ||
        file.name.replace(/\.(xls|xlsx|xlsm)$/i, '') + ' Output.xlsx'
      if ((!filenameHeader || !String(filenameHeader).trim()) && disposition) {
        const match = /filename="?([^";]+)"?/i.exec(disposition)
        if (match?.[1]) filename = match[1]
      }
      return {
        blob: response.data,
        filename,
        rowCount: Number(headers['x-fba-row-count'] || 0),
        boxCount: Number(headers['x-fba-box-count'] || 0),
        upcCount: Number(headers['x-fba-upc-count'] || 0),
        totalQty: Number(headers['x-fba-total-qty'] || 0),
        shipmentId: String(headers['x-fba-shipment-id'] || ''),
      }
    } catch (err: unknown) {
      return readBlobError(err)
    }
  },

  generateTool2: async (file: File): Promise<FbaBoxContentsResult> => {
    const form = new FormData()
    form.append('file', file)
    try {
      const response = await api.post<Blob>('/api/v1/fba-box-contents/generate-tool2', form, {
        responseType: 'blob',
        timeout: 120_000,
      })
      const headers = response.headers || {}
      const filenameHeader = headers['x-fba-filename']
      const disposition = headers['content-disposition'] as string | undefined
      let filename =
        (typeof filenameHeader === 'string' && filenameHeader.trim()) ||
        file.name.replace(/\.(xls|xlsx|xlsm)$/i, '') + ' Output.xlsx'
      if ((!filenameHeader || !String(filenameHeader).trim()) && disposition) {
        const match = /filename="?([^";]+)"?/i.exec(disposition)
        if (match?.[1]) filename = match[1]
      }
      return {
        blob: response.data,
        filename,
        rowCount: Number(headers['x-fba-row-count'] || 0),
        boxCount: Number(headers['x-fba-box-count'] || 0),
        upcCount: Number(headers['x-fba-upc-count'] || 0),
        totalQty: Number(headers['x-fba-total-qty'] || 0),
        shipmentId: String(headers['x-fba-shipment-id'] || ''),
      }
    } catch (err: unknown) {
      return readBlobError(err)
    }
  },

  /** NFA and SMW Tool — carton dumps (loose or in .zip) into a Carton Numbers workbook. */
  generateCartonNumbers: async (
    files: File[],
    endpoint = '/api/v1/fba-box-contents/generate-carton-numbers',
  ): Promise<FbaCartonNumbersResult> => {
    const form = new FormData()
    files.forEach((file) => form.append('files', file))
    try {
      const response = await api.post<Blob>(
        endpoint,
        form,
        { responseType: 'blob', timeout: 180_000 },
      )
      const headers = response.headers || {}
      const filenameHeader = headers['x-fba-filename']
      const disposition = headers['content-disposition'] as string | undefined
      let filename =
        (typeof filenameHeader === 'string' && filenameHeader.trim()) || 'Carton Numbers.xlsx'
      if ((!filenameHeader || !String(filenameHeader).trim()) && disposition) {
        const match = /filename="?([^";]+)"?/i.exec(disposition)
        if (match?.[1]) filename = match[1]
      }
      const shipments = String(headers['x-fba-shipment-summary'] || '')
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => {
          const split = part.lastIndexOf(':')
          return {
            shipmentId: split >= 0 ? part.slice(0, split) : part,
            boxCount: split >= 0 ? Number(part.slice(split + 1)) || 0 : 0,
          }
        })
      return {
        blob: response.data,
        filename,
        shipmentCount: Number(headers['x-fba-shipment-count'] || 0),
        boxCount: Number(headers['x-fba-box-count'] || 0),
        skippedCount: Number(headers['x-fba-skipped-count'] || 0),
        shipments,
      }
    } catch (err: unknown) {
      return readBlobError(err)
    }
  },

  /** OBZ Tool #2 — Oboz pack lists (loose or in .zip) into a Carton Numbers workbook. */
  generateObz2CartonNumbers: (files: File[]): Promise<FbaCartonNumbersResult> =>
    fbaBoxContentsApi.generateCartonNumbers(
      files,
      '/api/v1/fba-box-contents/generate-obz2-carton-numbers',
    ),

  /**
   * Stamp Carton Numbers onto Amazon LTL box label PDFs. Accepts the Carton Numbers
   * workbook plus any number of label PDFs, loose or in .zip archives. One PDF comes
   * back as a PDF; several come back as a .zip of stamped PDFs.
   */
  stampCartonNumbersBatch: async (
    files: File[],
  ): Promise<{
    blob: Blob
    filename: string
    fileCount: number
    boxCount: number
    stampedCount: number
    shipments: { shipmentId: string; stampedCount: number }[]
    unmatchedSheets: string[]
  }> => {
    const form = new FormData()
    files.forEach((file) => form.append('files', file))
    try {
      const response = await api.post<Blob>(
        '/api/v1/fba-box-contents/stamp-obz2-carton-numbers-batch',
        form,
        { responseType: 'blob', timeout: 300_000 },
      )
      const headers = response.headers || {}
      const filenameHeader = headers['x-fba-filename']
      const disposition = headers['content-disposition'] as string | undefined
      let filename =
        (typeof filenameHeader === 'string' && filenameHeader.trim()) || 'labels-stamped.pdf'
      if ((!filenameHeader || !String(filenameHeader).trim()) && disposition) {
        const match = /filename="?([^";]+)"?/i.exec(disposition)
        if (match?.[1]) filename = match[1]
      }
      const shipments = String(headers['x-fba-shipment-summary'] || '')
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => {
          const split = part.lastIndexOf(':')
          return {
            shipmentId: split >= 0 ? part.slice(0, split) : part,
            stampedCount: split >= 0 ? Number(part.slice(split + 1)) || 0 : 0,
          }
        })
      const unmatchedSheets = String(headers['x-fba-unmatched-sheets'] || '')
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean)
      return {
        blob: response.data,
        filename,
        fileCount: Number(headers['x-fba-shipment-count'] || 0),
        boxCount: Number(headers['x-fba-box-count'] || 0),
        stampedCount: Number(headers['x-fba-stamped-count'] || 0),
        shipments,
        unmatchedSheets,
      }
    } catch (err: unknown) {
      return readBlobError(err)
    }
  },

  compareTool2: async (
    outputFile: File,
    manifestFile: File,
  ): Promise<FbaBoxContentsDnkCompareResult> => {
    const form = new FormData()
    form.append('output_file', outputFile)
    form.append('manifest_file', manifestFile)
    try {
      const response = await api.post<Blob>('/api/v1/fba-box-contents/compare-tool2', form, {
        responseType: 'blob',
        timeout: 120_000,
      })
      const headers = response.headers || {}
      const filenameHeader = headers['x-fba-filename']
      const disposition = headers['content-disposition'] as string | undefined
      let filename =
        (typeof filenameHeader === 'string' && filenameHeader.trim()) ||
        'Box Contents - Corrected.xlsx'
      if ((!filenameHeader || !String(filenameHeader).trim()) && disposition) {
        const match = /filename="?([^";]+)"?/i.exec(disposition)
        if (match?.[1]) filename = match[1]
      }
      return {
        blob: response.data,
        filename,
        rowCount: Number(headers['x-fba-row-count'] || 0),
        boxCount: Number(headers['x-fba-box-count'] || 0),
        upcCount: Number(headers['x-fba-upc-count'] || 0),
        totalQty: Number(headers['x-fba-total-qty'] || 0),
        remappedCount: Number(headers['x-fba-remapped-count'] || 0),
        addedCount: Number(headers['x-fba-added-count'] || 0),
        addedQty: Number(headers['x-fba-added-qty'] || 0),
        removedCount: Number(headers['x-fba-removed-count'] || 0),
        removedQty: Number(headers['x-fba-removed-qty'] || 0),
        lastBox: Number(headers['x-fba-last-box'] || 0),
        shipmentId: String(headers['x-fba-shipment-id'] || ''),
      }
    } catch (err: unknown) {
      return readBlobError(err)
    }
  },

  generateObz: async (file: File): Promise<FbaBoxContentsResult> => {
    const form = new FormData()
    form.append('file', file)
    try {
      const response = await api.post<Blob>('/api/v1/fba-box-contents/generate-obz', form, {
        responseType: 'blob',
        timeout: 120_000,
      })
      const headers = response.headers || {}
      const filenameHeader = headers['x-fba-filename']
      const disposition = headers['content-disposition'] as string | undefined
      let filename =
        (typeof filenameHeader === 'string' && filenameHeader.trim()) ||
        'Box Contents.xlsx'
      if ((!filenameHeader || !String(filenameHeader).trim()) && disposition) {
        const match = /filename="?([^";]+)"?/i.exec(disposition)
        if (match?.[1]) filename = match[1]
      }
      return {
        blob: response.data,
        filename,
        rowCount: Number(headers['x-fba-row-count'] || 0),
        boxCount: Number(headers['x-fba-box-count'] || 0),
        upcCount: Number(headers['x-fba-upc-count'] || 0),
        totalQty: Number(headers['x-fba-total-qty'] || 0),
        shipmentId: String(headers['x-fba-shipment-id'] || ''),
      }
    } catch (err: unknown) {
      return readBlobError(err)
    }
  },

  generateObz2: async (file: File): Promise<FbaBoxContentsResult> => {
    const form = new FormData()
    form.append('file', file)
    try {
      const response = await api.post<Blob>('/api/v1/fba-box-contents/generate-obz2', form, {
        responseType: 'blob',
        timeout: 120_000,
      })
      const headers = response.headers || {}
      const filenameHeader = headers['x-fba-filename']
      const disposition = headers['content-disposition'] as string | undefined
      let filename =
        (typeof filenameHeader === 'string' && filenameHeader.trim()) ||
        'Box Contents.xlsx'
      if ((!filenameHeader || !String(filenameHeader).trim()) && disposition) {
        const match = /filename="?([^";]+)"?/i.exec(disposition)
        if (match?.[1]) filename = match[1]
      }
      return {
        blob: response.data,
        filename,
        rowCount: Number(headers['x-fba-row-count'] || 0),
        boxCount: Number(headers['x-fba-box-count'] || 0),
        upcCount: Number(headers['x-fba-upc-count'] || 0),
        totalQty: Number(headers['x-fba-total-qty'] || 0),
        shipmentId: String(headers['x-fba-shipment-id'] || ''),
      }
    } catch (err: unknown) {
      return readBlobError(err)
    }
  },

  generateDnk: async (file: File): Promise<FbaBoxContentsResult> => {
    const form = new FormData()
    form.append('file', file)
    try {
      const response = await api.post<Blob>('/api/v1/fba-box-contents/generate-dnk', form, {
        responseType: 'blob',
        timeout: 120_000,
      })
      const headers = response.headers || {}
      const filenameHeader = headers['x-fba-filename']
      const disposition = headers['content-disposition'] as string | undefined
      let filename =
        (typeof filenameHeader === 'string' && filenameHeader.trim()) ||
        'Box Contents.xlsx'
      if ((!filenameHeader || !String(filenameHeader).trim()) && disposition) {
        const match = /filename="?([^";]+)"?/i.exec(disposition)
        if (match?.[1]) filename = match[1]
      }
      return {
        blob: response.data,
        filename,
        rowCount: Number(headers['x-fba-row-count'] || 0),
        boxCount: Number(headers['x-fba-box-count'] || 0),
        upcCount: Number(headers['x-fba-upc-count'] || 0),
        totalQty: Number(headers['x-fba-total-qty'] || 0),
        shipmentId: String(headers['x-fba-shipment-id'] || ''),
      }
    } catch (err: unknown) {
      return readBlobError(err)
    }
  },

  compareDnk: async (
    boxContentsFile: File,
    manifestFile: File,
  ): Promise<FbaBoxContentsDnkCompareResult> => {
    const form = new FormData()
    form.append('box_contents_file', boxContentsFile)
    form.append('manifest_file', manifestFile)
    try {
      const response = await api.post<Blob>('/api/v1/fba-box-contents/compare-dnk', form, {
        responseType: 'blob',
        timeout: 120_000,
      })
      const headers = response.headers || {}
      const filenameHeader = headers['x-fba-filename']
      const disposition = headers['content-disposition'] as string | undefined
      let filename =
        (typeof filenameHeader === 'string' && filenameHeader.trim()) ||
        'Box Contents - corrected.xlsx'
      if ((!filenameHeader || !String(filenameHeader).trim()) && disposition) {
        const match = /filename="?([^";]+)"?/i.exec(disposition)
        if (match?.[1]) filename = match[1]
      }
      return {
        blob: response.data,
        filename,
        rowCount: Number(headers['x-fba-row-count'] || 0),
        boxCount: Number(headers['x-fba-box-count'] || 0),
        upcCount: Number(headers['x-fba-upc-count'] || 0),
        totalQty: Number(headers['x-fba-total-qty'] || 0),
        remappedCount: Number(headers['x-fba-remapped-count'] || 0),
        addedCount: Number(headers['x-fba-added-count'] || 0),
        addedQty: Number(headers['x-fba-added-qty'] || 0),
        removedCount: Number(headers['x-fba-removed-count'] || 0),
        removedQty: Number(headers['x-fba-removed-qty'] || 0),
        lastBox: Number(headers['x-fba-last-box'] || 0),
        shipmentId: String(headers['x-fba-shipment-id'] || ''),
      }
    } catch (err: unknown) {
      return readBlobError(err)
    }
  },

  compareObz2: async (
    packListFile: File,
    manifestFile: File,
  ): Promise<FbaBoxContentsDnkCompareResult> => {
    const form = new FormData()
    form.append('pack_list_file', packListFile)
    form.append('manifest_file', manifestFile)
    try {
      const response = await api.post<Blob>('/api/v1/fba-box-contents/compare-obz2', form, {
        responseType: 'blob',
        timeout: 120_000,
      })
      const headers = response.headers || {}
      const filenameHeader = headers['x-fba-filename']
      const disposition = headers['content-disposition'] as string | undefined
      let filename =
        (typeof filenameHeader === 'string' && filenameHeader.trim()) ||
        'Box Contents - Corrected File.xlsx'
      if ((!filenameHeader || !String(filenameHeader).trim()) && disposition) {
        const match = /filename="?([^";]+)"?/i.exec(disposition)
        if (match?.[1]) filename = match[1]
      }
      return {
        blob: response.data,
        filename,
        rowCount: Number(headers['x-fba-row-count'] || 0),
        boxCount: Number(headers['x-fba-box-count'] || 0),
        upcCount: Number(headers['x-fba-upc-count'] || 0),
        totalQty: Number(headers['x-fba-total-qty'] || 0),
        remappedCount: Number(headers['x-fba-remapped-count'] || 0),
        addedCount: Number(headers['x-fba-added-count'] || 0),
        addedQty: Number(headers['x-fba-added-qty'] || 0),
        removedCount: Number(headers['x-fba-removed-count'] || 0),
        removedQty: Number(headers['x-fba-removed-qty'] || 0),
        lastBox: Number(headers['x-fba-last-box'] || 0),
        shipmentId: String(headers['x-fba-shipment-id'] || ''),
      }
    } catch (err: unknown) {
      return readBlobError(err)
    }
  },
}

export type ProductCatalogFormatResult = {
  blob: Blob
  filename: string
  fileCount: number
  rowCount: number
  sourceRows: number
  duplicatesRemoved: number
  skippedRows: number
}

async function postProductCatalog(
  path: string,
  files: File[],
): Promise<ProductCatalogFormatResult> {
  const form = new FormData()
  files.forEach((file) => form.append('files', file))
  try {
    const response = await api.post<Blob>(path, form, {
      responseType: 'blob',
      timeout: 120_000,
    })
    const headers = response.headers || {}
    const filenameHeader = headers['x-catalog-filename']
    const disposition = headers['content-disposition'] as string | undefined
    let filename =
      (typeof filenameHeader === 'string' && filenameHeader.trim()) ||
      'Product Catalog Formatter.xlsx'
    if ((!filenameHeader || !String(filenameHeader).trim()) && disposition) {
      const match = /filename="?([^";]+)"?/i.exec(disposition)
      if (match?.[1]) filename = match[1]
    }
    return {
      blob: response.data,
      filename,
      fileCount: Number(headers['x-catalog-file-count'] || files.length),
      rowCount: Number(headers['x-catalog-row-count'] || 0),
      sourceRows: Number(headers['x-catalog-source-rows'] || 0),
      duplicatesRemoved: Number(headers['x-catalog-duplicates-removed'] || 0),
      skippedRows: Number(headers['x-catalog-skipped-rows'] || 0),
    }
  } catch (err: unknown) {
    return readBlobError(err)
  }
}

export const productCatalogFormatterApi = {
  format: (files: File[]) =>
    postProductCatalog('/api/v1/product-catalog-formatter/format', files),
  formatWrSku: (files: File[]) =>
    postProductCatalog('/api/v1/product-catalog-formatter/format-wr-sku', files),
}

export type LabelCheckStatus = 'pass' | 'warn' | 'fail'
export type LabelFileStatus = 'pass' | 'review' | 'fail'

export type LabelFormatCheck = {
  id: string
  label: string
  status: LabelCheckStatus
  detail: string
  page: number | null
}

export type LabelFormatBox = {
  index: number
  box_page: number
  ups_page: number | null
  fields: {
    box_id?: string
    shipment_name?: string
    box_number?: number
    box_total?: number
    weight_lb?: number
    ship_from?: string
    ship_to_name?: string
    ship_to_address?: string
    fulfillment_center?: string
    created?: string
    contents?: string
    sku?: string
    qty?: number
    pack_group_box?: string
    ups_image_px?: string
    ups_match?: number
  }
  checks: LabelFormatCheck[]
}

export type LabelFormatFile = {
  name: string
  path: string
  size_bytes: number
  page_count: number
  status: LabelFileStatus
  box_count: number
  box_id: string
  shipment_name: string
  checks: LabelFormatCheck[]
  boxes: LabelFormatBox[]
  thumbnails: { page: number; kind: 'box' | 'ups'; src: string }[]
  failed_checks: number
  warning_checks: number
  total_checks: number
}

export type LabelFormatCheckResult = {
  source_name: string
  source_kind: 'pdf' | 'zip' | 'batch'
  checked_at: string
  summary: { total: number; passed: number; review: number; failed: number; skipped: number }
  files: LabelFormatFile[]
  skipped: { name: string; reason: string }[]
  report_filename: string
  report_xlsx_base64: string
}

export const labelFormatCheckerApi = {
  check: async (files: File | File[]): Promise<LabelFormatCheckResult> => {
    const list = Array.isArray(files) ? files : [files]
    const form = new FormData()
    for (const file of list) {
      form.append('files', file)
    }
    const response = await api.post<LabelFormatCheckResult>('/api/v1/label-format-checker/check', form, {
      timeout: 300_000,
    })
    return response.data
  },
}

export type LtlBoxOrderEntry = {
  page: number
  box_id: string
  box_tag: string
  pack_group: string
  found: number | null
  expected: number
  ok: boolean | null
}

export type LtlBoxOrder = {
  status: LabelCheckStatus
  mode: 'sequence' | 'pack_group'
  expected_start: number
  out_of_order: number
  missing: number[]
  duplicates: number[]
  unreadable_pages: number[]
  entries: LtlBoxOrderEntry[]
}

export type LtlLabelBox = {
  index: number
  page: number
  status: LabelCheckStatus
  fields: {
    box_id?: string
    shipment_id?: string
    shipment_name?: string
    ship_from?: string
    ship_to_name?: string
    ship_to_address?: string
    created?: string
    contents?: string
    sku?: string
    qty?: number
    box_tag?: string
    pack_group?: string
    box_number?: number
    expected_box_number?: number
    mixed_badge?: boolean
  }
  checks: LabelFormatCheck[]
}

export type LtlLabelFile = {
  name: string
  path: string
  size_bytes: number
  page_count: number
  status: LabelFileStatus
  box_count: number
  shipment_id: string
  shipment_name: string
  box_order: LtlBoxOrder | null
  checks: LabelFormatCheck[]
  boxes: LtlLabelBox[]
  thumbnails: { page: number; box_tag: string; status: LabelCheckStatus; src: string }[]
  failed_checks: number
  warning_checks: number
  total_checks: number
}

export type LtlLabelFormatCheckResult = {
  source_name: string
  source_kind: 'pdf' | 'zip' | 'batch'
  checked_at: string
  summary: {
    total: number
    passed: number
    review: number
    failed: number
    skipped: number
    out_of_order: number
  }
  files: LtlLabelFile[]
  skipped: { name: string; reason: string }[]
  report_filename: string
  report_xlsx_base64: string
}

export type LtlReorderResult = {
  blob: Blob
  filename: string
  pages: number
  moved: number
  firstBox: number | null
  lastBox: number | null
  missing: number[]
}

function decodeHeader(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) return ''
  try {
    return decodeURIComponent(value.trim())
  } catch {
    return value.trim()
  }
}

export const ltlLabelFormatCheckerApi = {
  check: async (files: File | File[]): Promise<LtlLabelFormatCheckResult> => {
    const list = Array.isArray(files) ? files : [files]
    const form = new FormData()
    for (const file of list) {
      form.append('files', file)
    }
    const response = await api.post<LtlLabelFormatCheckResult>('/api/v1/ltl-label-format-checker/check', form, {
      timeout: 300_000,
    })
    return response.data
  },
  /** Re-save one PDF (or `member`, a PDF inside a ZIP) with its pages in B1, B2, B3, … order. */
  reorder: async (file: File, member?: string): Promise<LtlReorderResult> => {
    const form = new FormData()
    form.append('file', file)
    if (member) form.append('member', member)
    try {
      const response = await api.post<Blob>('/api/v1/ltl-label-format-checker/reorder', form, {
        responseType: 'blob',
        timeout: 300_000,
      })
      const headers = response.headers || {}
      const toBox = (v: unknown) => {
        const n = Number(v)
        return v !== undefined && v !== '' && Number.isFinite(n) && n > 0 ? n : null
      }
      return {
        blob: response.data,
        filename: decodeHeader(headers['x-ltl-reorder-filename']) || 'labels-reordered.pdf',
        pages: Number(headers['x-ltl-reorder-pages'] || 0),
        moved: Number(headers['x-ltl-reorder-moved'] || 0),
        firstBox: toBox(headers['x-ltl-reorder-first-box']),
        lastBox: toBox(headers['x-ltl-reorder-last-box']),
        missing: String(headers['x-ltl-reorder-missing'] || '')
          .split(',')
          .map((s) => Number(s.trim()))
          .filter((n) => Number.isFinite(n) && n > 0),
      }
    } catch (err: unknown) {
      return readBlobError(err)
    }
  },
}

export type KeepaExpectedColumn = {
  index: number
  letter: string
  name: string
}

export type KeepaColumnFileStatus = 'pass' | 'fail' | 'error'

export type KeepaColumnIssue = {
  kind: string
  detail: string
  expected_index: number | null
  actual_index: number | null
  expected_name: string | null
  actual_name: string | null
}

export type KeepaColumnSheet = {
  name: string
  status: 'pass' | 'fail'
  header_row: number
  column_count: number
  headers: string[]
  issues: KeepaColumnIssue[]
  missing: string[]
  extra: string[]
  out_of_order: string[]
  renamed: string[]
  duplicates: string[]
}

export type KeepaColumnFile = {
  name: string
  path: string
  status: KeepaColumnFileStatus
  file_type: string
  issues: KeepaColumnIssue[]
  sheets: KeepaColumnSheet[]
  correctable: boolean
  error: string | null
}

export type KeepaColumnCheckResult = {
  source_name: string
  source_kind: string
  checked_at: string
  expected_columns: string[]
  expected_column_count: number
  summary: { total: number; passed: number; failed: number; errors: number; skipped: number }
  files: KeepaColumnFile[]
  skipped: { name: string; reason: string }[]
}

export const keepaColumnCheckerApi = {
  expected: async (): Promise<{ columns: KeepaExpectedColumn[]; count: number; source: string }> => {
    const response = await api.get<{ columns: KeepaExpectedColumn[]; count: number; source: string }>(
      '/api/v1/keepa-column-checker/expected',
    )
    return response.data
  },
  check: async (files: File | File[]): Promise<KeepaColumnCheckResult> => {
    const list = Array.isArray(files) ? files : [files]
    const form = new FormData()
    for (const file of list) {
      form.append('files', file)
    }
    const response = await api.post<KeepaColumnCheckResult>('/api/v1/keepa-column-checker/check', form, {
      timeout: 300_000,
    })
    return response.data
  },
  correct: async (files: File | File[], paths?: string[]): Promise<{ blob: Blob; filename: string }> => {
    const list = Array.isArray(files) ? files : [files]
    const form = new FormData()
    for (const file of list) {
      form.append('files', file)
    }
    if (paths && paths.length) {
      form.append('paths', JSON.stringify(paths))
    }
    try {
      const response = await api.post<Blob>('/api/v1/keepa-column-checker/correct', form, {
        responseType: 'blob',
        timeout: 300_000,
      })
      const headers = response.headers || {}
      return {
        blob: response.data,
        filename: decodeHeader(headers['x-keepa-column-checker-filename']) || 'Keepa corrected.xlsx',
      }
    } catch (err: unknown) {
      return readBlobError(err)
    }
  },
}

export type BinCounterSessionSummary = {
  id: string
  source_filename: string
  line_count: number
  bin_count: number
  bins_completed: number
  progress_status: string
  employee: string
  department: string
  memo: string
  external_id: string
  default_location: string
  created_by_email: string
  created_by_name: string
  created_at?: string | null
  updated_at?: string | null
  archived_at?: string | null
}

export type BinCounterLine = {
  id: string
  line_number: number
  item: string
  upc: string
  bin_number: string
  pick_zone: string
  location: string
  expected_qty: number
  counted_qty: number
  is_unexpected: boolean
}

export type BinCounterBin = {
  bin_number: string
  completed: boolean
  completed_at?: string | null
}

export type BinCounterSessionDetail = {
  session: BinCounterSessionSummary
  lines: BinCounterLine[]
  bins: BinCounterBin[]
}

export type BinCounterReportResult = {
  blob: Blob
  filename: string
  differenceCount: number
  overageCount: number
  shortageCount: number
  adjustmentRowCount: number
  binsCounted: number
}

function parseBinCounterReportHeaders(
  headers: Record<string, unknown>,
  fallbackName: string,
  blob: Blob,
): BinCounterReportResult {
  const filenameHeader = headers['x-bin-counter-filename']
  const disposition = headers['content-disposition'] as string | undefined
  let filename =
    (typeof filenameHeader === 'string' && filenameHeader.trim()) || fallbackName
  if ((!filenameHeader || !String(filenameHeader).trim()) && disposition) {
    const match = /filename="?([^";]+)"?/i.exec(disposition)
    if (match?.[1]) filename = match[1]
  }
  return {
    blob,
    filename,
    differenceCount: Number(headers['x-bin-counter-difference-count'] || 0),
    overageCount: Number(headers['x-bin-counter-overage-count'] || 0),
    shortageCount: Number(headers['x-bin-counter-shortage-count'] || 0),
    adjustmentRowCount: Number(headers['x-bin-counter-adjustment-rows'] || 0),
    binsCounted: Number(headers['x-bin-counter-bins-counted'] || 0),
  }
}

export const binCounterApi = {
  listSessions: async (opts?: {
    archived?: boolean
    limit?: number
    offset?: number
    search?: string
    progressStatus?: string
    sortBy?: string
    sortDir?: 'asc' | 'desc'
  }): Promise<{ sessions: BinCounterSessionSummary[]; total: number }> => {
    const response = await api.get<{ sessions: BinCounterSessionSummary[]; total: number }>(
      '/api/v1/bin-counter/sessions',
      {
        params: {
          archived: opts?.archived ?? false,
          limit: opts?.limit ?? 50,
          offset: opts?.offset ?? 0,
          search: opts?.search ?? '',
          progress_status: opts?.progressStatus ?? '',
          sort_by: opts?.sortBy ?? 'updated_at',
          sort_dir: opts?.sortDir ?? 'desc',
        },
      },
    )
    return response.data
  },

  importSession: async (file: File): Promise<BinCounterSessionDetail> => {
    const form = new FormData()
    form.append('file', file)
    const response = await api.post<BinCounterSessionDetail>(
      '/api/v1/bin-counter/sessions/import',
      form,
      { timeout: 120_000 },
    )
    return response.data
  },

  getSession: async (
    sessionId: string,
    binNumber?: string,
  ): Promise<BinCounterSessionDetail> => {
    const response = await api.get<BinCounterSessionDetail>(
      `/api/v1/bin-counter/sessions/${sessionId}`,
      { params: binNumber ? { bin_number: binNumber } : undefined },
    )
    return response.data
  },

  updateMeta: async (
    sessionId: string,
    meta: Partial<{
      employee: string
      department: string
      memo: string
      external_id: string
      default_location: string
    }>,
  ): Promise<BinCounterSessionSummary> => {
    const response = await api.patch<BinCounterSessionSummary>(
      `/api/v1/bin-counter/sessions/${sessionId}/meta`,
      meta,
    )
    return response.data
  },

  rename: async (sessionId: string, name: string): Promise<BinCounterSessionSummary> => {
    const response = await api.patch<BinCounterSessionSummary>(
      `/api/v1/bin-counter/sessions/${sessionId}/name`,
      { name },
    )
    return response.data
  },

  scan: async (
    sessionId: string,
    binNumber: string,
    code: string,
    amount = 1,
  ): Promise<{ line: BinCounterLine; created: boolean; message: string }> => {
    const response = await api.post<{ line: BinCounterLine; created: boolean; message: string }>(
      `/api/v1/bin-counter/sessions/${sessionId}/scan`,
      { bin_number: binNumber, code, amount },
    )
    return response.data
  },

  updateLineCount: async (
    sessionId: string,
    lineId: string,
    countedQty: number,
  ): Promise<BinCounterLine> => {
    const response = await api.patch<BinCounterLine>(
      `/api/v1/bin-counter/sessions/${sessionId}/lines/${lineId}`,
      { counted_qty: countedQty },
    )
    return response.data
  },

  completeBin: async (sessionId: string, binNumber: string): Promise<BinCounterBin> => {
    const response = await api.post<BinCounterBin>(
      `/api/v1/bin-counter/sessions/${sessionId}/bins/complete`,
      { bin_number: binNumber },
    )
    return response.data
  },

  reopenBin: async (sessionId: string, binNumber: string): Promise<BinCounterBin> => {
    const response = await api.post<BinCounterBin>(
      `/api/v1/bin-counter/sessions/${sessionId}/bins/reopen`,
      { bin_number: binNumber },
    )
    return response.data
  },

  archive: async (sessionId: string): Promise<BinCounterSessionSummary> => {
    const response = await api.post<BinCounterSessionSummary>(
      `/api/v1/bin-counter/sessions/${sessionId}/archive`,
    )
    return response.data
  },

  unarchive: async (sessionId: string): Promise<BinCounterSessionSummary> => {
    const response = await api.post<BinCounterSessionSummary>(
      `/api/v1/bin-counter/sessions/${sessionId}/unarchive`,
    )
    return response.data
  },

  delete: async (sessionId: string): Promise<void> => {
    await api.delete(`/api/v1/bin-counter/sessions/${sessionId}`)
  },

  downloadReport: async (sessionId: string): Promise<BinCounterReportResult> => {
    try {
      const response = await api.get<Blob>(
        `/api/v1/bin-counter/sessions/${sessionId}/report`,
        { responseType: 'blob', timeout: 120_000 },
      )
      return parseBinCounterReportHeaders(
        response.headers || {},
        'Bin Counter Report.xlsx',
        response.data,
      )
    } catch (err: unknown) {
      return readBlobError(err)
    }
  },
}

export type ShipmentCompileResult = {
  blob: Blob
  filename: string
  shipmentName: string
  skuCount: number
  collectedRows: number
  duplicatesRemoved: number
}

export type ShipmentDownloadFile = {
  blob: Blob
  filename: string
}

export type ShipmentPoImportResult = {
  files: ShipmentDownloadFile[]
  filename: string
  textFilename: string
  poNumber: string
  supplier: string
  skuCount: number
}

export type ShipmentOrderImportResult = {
  files: ShipmentDownloadFile[]
  filename: string
  textFilename: string
  referenceNumber: string
  shipToCode: string
  skuCount: number
}

type ResponseHeaders = Record<string, unknown>

/**
 * The import endpoints answer with a zip so one click can save both the sheet
 * and its tab-delimited twin. Unpack it in the requested order.
 */
async function unzipShipmentImport(
  bundle: Blob,
  names: string[],
): Promise<ShipmentDownloadFile[]> {
  const zip = await JSZip.loadAsync(await bundle.arrayBuffer())
  const files: ShipmentDownloadFile[] = []
  for (const name of names) {
    const entry = name ? zip.file(name) : null
    if (entry) files.push({ blob: await entry.async('blob'), filename: name })
  }
  if (files.length) return files
  for (const [name, entry] of Object.entries(zip.files)) {
    if (!entry.dir) files.push({ blob: await entry.async('blob'), filename: name })
  }
  return files
}

function shipmentDownloadFilename(headers: ResponseHeaders, fallback: string): string {
  const named = headers['x-shipment-filename']
  if (typeof named === 'string' && named.trim()) return named
  const disposition = headers['content-disposition']
  if (typeof disposition === 'string') {
    const match = /filename="?([^";]+)"?/i.exec(disposition)
    if (match?.[1]) return match[1]
  }
  return fallback
}

/** A blob responseType hides FastAPI's JSON error body; unwrap it so callers see the detail. */
async function rethrowShipmentDownloadError(err: unknown): Promise<never> {
  const ax = err as {
    response?: { data?: Blob | { detail?: string }; status?: number }
    message?: string
  }
  const data = ax.response?.data
  if (data instanceof Blob) {
    try {
      const text = await data.text()
      const parsed = JSON.parse(text) as { detail?: string }
      if (parsed?.detail) {
        throw Object.assign(new Error(parsed.detail), {
          response: { data: { detail: parsed.detail }, status: ax.response?.status },
        })
      }
    } catch (inner) {
      if (inner instanceof Error && (inner as { response?: unknown }).response) {
        throw inner
      }
    }
  }
  throw err
}

/** One FBA export run through the Ship to correction. */
export type ShipToFixFileResult = {
  filename: string
  output_filename: string
  status: 'corrected' | 'already_correct' | 'unmatched' | 'error'
  message: string
  shipment_id: string
  old_ship_to: string
  new_ship_to: string
  matched_shipment_id: string
  match_kind: '' | 'exact' | 'fuzzy'
  ship_to_in_catalog: boolean | null
  content_base64: string
}

export type ShipToFixResponse = {
  results: ShipToFixFileResult[]
  corrected_count: number
  already_correct_count: number
  unmatched_count: number
  error_count: number
}

export const shipmentsApi = {
  list: async (): Promise<ShipmentRecord[]> => {
    const response = await api.get<ShipmentRecord[]>('/api/v1/shipments')
    return response.data
  },
  listFolders: async (): Promise<ShipmentFolder[]> => {
    const response = await api.get<ShipmentFolder[]>('/api/v1/shipments/folders')
    return response.data
  },
  createFolder: async (body: {
    name: string
    shipment_ids?: string[]
  }): Promise<ShipmentFolder> => {
    const response = await api.post<ShipmentFolder>('/api/v1/shipments/folders', body)
    return response.data
  },
  renameFolder: async (folderId: string, name: string): Promise<ShipmentFolder> => {
    const response = await api.patch<ShipmentFolder>(`/api/v1/shipments/folders/${folderId}`, {
      name,
    })
    return response.data
  },
  archiveFolder: async (folderId: string): Promise<ShipmentFolder> => {
    const response = await api.post<ShipmentFolder>(`/api/v1/shipments/folders/${folderId}/archive`)
    return response.data
  },
  restoreFolder: async (folderId: string): Promise<ShipmentFolder> => {
    const response = await api.post<ShipmentFolder>(`/api/v1/shipments/folders/${folderId}/restore`)
    return response.data
  },
  saveFolderLedger: async (folderId: string, ledgerUrl: string): Promise<ShipmentFolder> => {
    const response = await api.patch<ShipmentFolder>(
      `/api/v1/shipments/folders/${folderId}/ledger`,
      { ledger_url: ledgerUrl },
    )
    return response.data
  },
  addToFolder: async (folderId: string, shipmentIds: string[]): Promise<ShipmentFolder> => {
    const response = await api.post<ShipmentFolder>(
      `/api/v1/shipments/folders/${folderId}/members`,
      { shipment_ids: shipmentIds },
    )
    return response.data
  },
  removeFromFolder: async (folderId: string, shipmentIds: string[]): Promise<ShipmentFolder> => {
    const response = await api.delete<ShipmentFolder>(
      `/api/v1/shipments/folders/${folderId}/members`,
      { data: { shipment_ids: shipmentIds } },
    )
    return response.data
  },
  deleteFolder: async (folderId: string): Promise<void> => {
    await api.delete(`/api/v1/shipments/folders/${folderId}`)
  },
  moveFolder: async (
    folderId: string,
    direction: 'up' | 'down',
  ): Promise<ShipmentFolder[]> => {
    const response = await api.post<ShipmentFolder[]>(
      `/api/v1/shipments/folders/${folderId}/move`,
      { direction },
    )
    return response.data
  },
  moveShipment: async (
    shipmentId: string,
    direction: 'up' | 'down',
  ): Promise<ShipmentRecord[]> => {
    const response = await api.post<ShipmentRecord[]>(
      `/api/v1/shipments/${shipmentId}/move`,
      { direction },
    )
    return response.data
  },
  starShipment: async (shipmentId: string): Promise<ShipmentRecord> => {
    const response = await api.post<ShipmentRecord>(`/api/v1/shipments/${shipmentId}/star`)
    return response.data
  },
  unstarShipment: async (shipmentId: string): Promise<ShipmentRecord> => {
    const response = await api.delete<ShipmentRecord>(`/api/v1/shipments/${shipmentId}/star`)
    return response.data
  },
  archiveShipment: async (shipmentId: string): Promise<ShipmentRecord> => {
    const response = await api.post<ShipmentRecord>(`/api/v1/shipments/${shipmentId}/archive`)
    return response.data
  },
  restoreShipment: async (shipmentId: string): Promise<ShipmentRecord> => {
    const response = await api.post<ShipmentRecord>(`/api/v1/shipments/${shipmentId}/restore`)
    return response.data
  },
  starFolder: async (folderId: string): Promise<ShipmentFolder> => {
    const response = await api.post<ShipmentFolder>(`/api/v1/shipments/folders/${folderId}/star`)
    return response.data
  },
  unstarFolder: async (folderId: string): Promise<ShipmentFolder> => {
    const response = await api.delete<ShipmentFolder>(`/api/v1/shipments/folders/${folderId}/star`)
    return response.data
  },
  get: async (shipmentId: string): Promise<ShipmentDetail> => {
    const response = await api.get<ShipmentDetail>(`/api/v1/shipments/${shipmentId}`)
    return response.data
  },
  create: async (body: { name: string; vendor: string; notes?: string }): Promise<ShipmentRecord> => {
    const response = await api.post<ShipmentRecord>('/api/v1/shipments', body)
    return response.data
  },
  update: async (
    shipmentId: string,
    body: {
      name?: string
      vendor?: string
      notes?: string
      status?: 'open' | 'in_progress' | 'ready' | 'closed'
    },
  ): Promise<ShipmentRecord> => {
    const response = await api.patch<ShipmentRecord>(`/api/v1/shipments/${shipmentId}`, body)
    return response.data
  },
  updateChecklist: async (
    shipmentId: string,
    body: { item_id: string; completed: boolean; completed_by_name?: string },
  ): Promise<ShipmentRecord> => {
    const response = await api.patch<ShipmentRecord>(
      `/api/v1/shipments/${shipmentId}/checklist`,
      body,
    )
    return response.data
  },
  getChecklistTemplate: async (
    vendor: string,
  ): Promise<{ vendor: string; steps: Array<{ id: string; label: string }> }> => {
    const response = await api.get<{ vendor: string; steps: Array<{ id: string; label: string }> }>(
      `/api/v1/shipments/checklist-templates/${encodeURIComponent(vendor)}`,
    )
    return response.data
  },
  saveChecklistTemplate: async (
    vendor: string,
    steps: Array<{ id?: string; label: string }>,
  ): Promise<{ vendor: string; steps: Array<{ id: string; label: string }> }> => {
    const response = await api.put<{ vendor: string; steps: Array<{ id: string; label: string }> }>(
      `/api/v1/shipments/checklist-templates/${encodeURIComponent(vendor)}`,
      { steps },
    )
    return response.data
  },
  delete: async (shipmentId: string): Promise<void> => {
    await api.delete(`/api/v1/shipments/${shipmentId}`)
  },
  addUpload: async (shipmentId: string, file: File): Promise<ShipmentUploadResult> => {
    const form = new FormData()
    form.append('file', file)
    const response = await api.post<ShipmentUploadResult>(
      `/api/v1/shipments/${shipmentId}/uploads`,
      form,
      { timeout: 180_000 },
    )
    return response.data
  },
  /**
   * Rewrite each FBA export's Ship to line with the code Seller Central shows.
   * Nothing is stored; the corrected CSVs come back in the response.
   */
  fixShipTo: async (
    files: File[],
    entries: Array<{ shipment_id: string; ship_to: string }>,
  ): Promise<ShipToFixResponse> => {
    const form = new FormData()
    for (const file of files) form.append('files', file, file.name)
    form.append('entries', JSON.stringify(entries))
    const response = await api.post<ShipToFixResponse>('/api/v1/shipments/ship-to-fix', form, {
      timeout: 180_000,
    })
    return response.data
  },
  removeUpload: async (shipmentId: string, uploadId: string): Promise<void> => {
    await api.delete(`/api/v1/shipments/${shipmentId}/uploads/${uploadId}`)
  },
  generate: async (shipmentId: string): Promise<ShipmentCompileResult> => {
    try {
      const response = await api.post<Blob>(
        `/api/v1/shipments/${shipmentId}/generate`,
        null,
        { responseType: 'blob', timeout: 180_000 },
      )
      const headers = (response.headers || {}) as ResponseHeaders
      return {
        blob: response.data,
        filename: shipmentDownloadFilename(headers, 'WR SKU UPDATE TEMPLATE.xlsx'),
        shipmentName: String(headers['x-shipment-name'] || ''),
        skuCount: Number(headers['x-shipment-sku-count'] || 0),
        collectedRows: Number(headers['x-shipment-collected-rows'] || 0),
        duplicatesRemoved: Number(headers['x-shipment-duplicates-removed'] || 0),
      }
    } catch (err: unknown) {
      return rethrowShipmentDownloadError(err)
    }
  },
  generateClusteredFolder: async (folderId: string): Promise<ShipmentCompileResult> => {
    try {
      const response = await api.post<Blob>(
        `/api/v1/shipments/folders/${folderId}/generate`,
        null,
        { responseType: 'blob', timeout: 180_000 },
      )
      const headers = (response.headers || {}) as ResponseHeaders
      return {
        blob: response.data,
        filename: shipmentDownloadFilename(headers, 'CLUSTERED WR SKU UPDATE.xlsx'),
        shipmentName: String(headers['x-shipment-name'] || ''),
        skuCount: Number(headers['x-shipment-sku-count'] || 0),
        collectedRows: Number(headers['x-shipment-collected-rows'] || 0),
        duplicatesRemoved: Number(headers['x-shipment-duplicates-removed'] || 0),
      }
    } catch (err: unknown) {
      return rethrowShipmentDownloadError(err)
    }
  },
  poImport: async (shipmentId: string, uploadId: string): Promise<ShipmentPoImportResult> => {
    try {
      const response = await api.post<Blob>(
        `/api/v1/shipments/${shipmentId}/uploads/${uploadId}/po-import`,
        null,
        { responseType: 'blob', timeout: 180_000 },
      )
      const headers = (response.headers || {}) as ResponseHeaders
      const filename = shipmentDownloadFilename(headers, 'PO IMPORT.xlsx')
      const textFilename = String(headers['x-shipment-text-filename'] || '')
      return {
        files: await unzipShipmentImport(response.data, [filename, textFilename]),
        filename,
        textFilename,
        poNumber: String(headers['x-shipment-po-number'] || ''),
        supplier: String(headers['x-shipment-supplier'] || ''),
        skuCount: Number(headers['x-shipment-sku-count'] || 0),
      }
    } catch (err: unknown) {
      return rethrowShipmentDownloadError(err)
    }
  },
  orderImport: async (
    shipmentId: string,
    uploadId: string,
  ): Promise<ShipmentOrderImportResult> => {
    try {
      const response = await api.post<Blob>(
        `/api/v1/shipments/${shipmentId}/uploads/${uploadId}/order-import`,
        null,
        { responseType: 'blob', timeout: 180_000 },
      )
      const headers = (response.headers || {}) as ResponseHeaders
      const filename = shipmentDownloadFilename(headers, 'ORDER IMPORT.xlsx')
      const textFilename = String(headers['x-shipment-text-filename'] || '')
      return {
        files: await unzipShipmentImport(response.data, [filename, textFilename]),
        filename,
        textFilename,
        referenceNumber: String(headers['x-shipment-reference-number'] || ''),
        shipToCode: String(headers['x-shipment-ship-to-code'] || ''),
        skuCount: Number(headers['x-shipment-sku-count'] || 0),
      }
    } catch (err: unknown) {
      return rethrowShipmentDownloadError(err)
    }
  },
}

export type FreightLineItem = {
  pallets: number
  weight_lbs: number
  length_in: number
  width_in: number
  height_in: number
  adjusted_height_in?: number | null
  height_rule_applied: boolean
  cubic_feet: number
}

export type FreightShipmentResult = {
  shipment_id: string
  line_items: FreightLineItem[]
  total_weight_lbs: number
  total_cubic_feet: number
  density_pcf: number
  freight_class: number
  height_rule_applied: boolean
}

export type FreightCalculationResult = {
  shipments: FreightShipmentResult[]
  summary: {
    shipment_count: number
    class_breakdown: Record<string, number>
  }
}

export type ManualFreightCalculatePayload = {
  shipment_id?: string
  skip_seventy_five_inch_rule?: boolean
  line_items: Array<{
    pallets: number
    weight: number
    length: number
    width: number
    height: number
  }>
}

export const freightClassCalculatorApi = {
  calculateManual: async (
    payload: ManualFreightCalculatePayload,
  ): Promise<FreightCalculationResult> => {
    const response = await api.post<FreightCalculationResult>(
      '/api/v1/freight-class-calculator/calculate-manual',
      payload,
    )
    return response.data
  },

  calculateFile: async (
    file: File,
    skipSeventyFiveInchRule = false,
  ): Promise<FreightCalculationResult> => {
    const form = new FormData()
    form.append('file', file)
    const response = await api.post<FreightCalculationResult>(
      `/api/v1/freight-class-calculator/calculate-file?skip_seventy_five_inch_rule=${skipSeventyFiveInchRule}`,
      form,
      { timeout: 120_000 },
    )
    return response.data
  },

  exportExcel: async (result: FreightCalculationResult): Promise<{ blob: Blob; filename: string }> => {
    const response = await api.post<Blob>(
      '/api/v1/freight-class-calculator/export',
      result,
      { responseType: 'blob', timeout: 120_000 },
    )
    const disposition = response.headers['content-disposition'] as string | undefined
    let filename = 'Freight Class Summary.xlsx'
    if (disposition) {
      const match = /filename="?([^";]+)"?/i.exec(disposition)
      if (match?.[1]) filename = match[1]
    }
    return { blob: response.data, filename }
  },

  downloadTemplate: async (): Promise<{ blob: Blob; filename: string }> => {
    const response = await api.get<Blob>('/api/v1/freight-class-calculator/template', {
      responseType: 'blob',
    })
    return {
      blob: response.data,
      filename: 'Freight Class Calculator Template.xlsx',
    }
  },
}

/** One measurement uploaded by a QBOID M2. `*_mm` / `weight_g` are the device values. */
export type DimensionerScan = {
  id: string
  device: string
  barcode: string
  length_mm: number | null
  width_mm: number | null
  height_mm: number | null
  weight_g: number | null
  length_in: number | null
  width_in: number | null
  height_in: number | null
  weight_lb: number | null
  shape: string
  note: string
  attributes: Record<string, string>
  scanned_at: string | null
  received_at: string | null
  trashed_at?: string | null
  archived_at?: string | null
}

export type DimensionerScanList = {
  scans: DimensionerScan[]
  receiver_configured: boolean
  /** Path (starting with `/api/v1`) the M2 posts to. */
  receive_path: string
  trash_retention_days?: number
}

export const dimensionerApi = {
  listScans: async (params?: {
    limit?: number
    search?: string
    trashed?: boolean
    archived?: boolean
  }): Promise<DimensionerScanList> => {
    const response = await api.get<DimensionerScanList>('/api/v1/dimensioner/scans', { params })
    return response.data
  },

  deleteScan: async (scanId: string): Promise<void> => {
    await api.delete(`/api/v1/dimensioner/scans/${encodeURIComponent(scanId)}`)
  },

  trashScans: async (ids: string[]): Promise<{ trashed: number }> => {
    const response = await api.post<{ trashed: number }>('/api/v1/dimensioner/scans/trash', { ids })
    return response.data
  },

  archiveScan: async (scanId: string): Promise<void> => {
    await api.post(`/api/v1/dimensioner/scans/${encodeURIComponent(scanId)}/archive`)
  },

  archiveScans: async (ids: string[]): Promise<{ archived: number }> => {
    const response = await api.post<{ archived: number }>('/api/v1/dimensioner/scans/archive', { ids })
    return response.data
  },

  unarchiveScan: async (scanId: string): Promise<void> => {
    await api.post(`/api/v1/dimensioner/scans/${encodeURIComponent(scanId)}/unarchive`)
  },

  unarchiveScans: async (ids: string[]): Promise<{ unarchived: number }> => {
    const response = await api.post<{ unarchived: number }>('/api/v1/dimensioner/scans/unarchive', {
      ids,
    })
    return response.data
  },

  restoreScan: async (scanId: string): Promise<void> => {
    await api.post(`/api/v1/dimensioner/scans/${encodeURIComponent(scanId)}/restore`)
  },

  permanentlyDeleteScan: async (scanId: string): Promise<void> => {
    await api.delete(`/api/v1/dimensioner/scans/${encodeURIComponent(scanId)}/permanent`)
  },

  createTestScan: async (body: {
    barcode: string
    length_in?: number | null
    width_in?: number | null
    height_in?: number | null
    weight_lb?: number | null
  }): Promise<DimensionerScan> => {
    const response = await api.post<DimensionerScan>('/api/v1/dimensioner/scans/test', body)
    return response.data
  },
}

export const trackingScannerApi = {
  listHistory: async (): Promise<TrackingHistorySummary[]> => {
    const response = await api.get<TrackingHistorySummary[]>('/api/v1/tracking-scanner/history')
    return response.data
  },
  getHistory: async (historyId: string): Promise<TrackingHistoryDetail> => {
    const response = await api.get<TrackingHistoryDetail>(`/api/v1/tracking-scanner/history/${historyId}`)
    return response.data
  },
  saveHistory: async (payload: {
    name?: string
    source_count: number
    file_count: number
    pair_count: number
    matched_count: number
    needs_review_count: number
    rows: TrackingScannerRow[]
  }): Promise<TrackingHistorySummary> => {
    const response = await api.post<TrackingHistorySummary>('/api/v1/tracking-scanner/history', payload)
    return response.data
  },
  deleteHistory: async (historyId: string): Promise<void> => {
    await api.delete(`/api/v1/tracking-scanner/history/${historyId}`)
  },
  clearAllHistory: async (): Promise<void> => {
    await api.delete('/api/v1/tracking-scanner/history/all')
  },
}

export const warehouseProductsApi = {
  lookup: async (upc: string): Promise<WarehouseProductLookup> => {
    const response = await api.get<WarehouseProductLookup>('/api/v1/warehouse-products/lookup', {
      params: { upc: upc.trim() },
    })
    return response.data
  },
  getCount: async (): Promise<{ count: number }> => {
    const response = await api.get<{ count: number }>('/api/v1/warehouse-products/count')
    return response.data
  },
  list: async (
    limit = 50,
    offset = 0,
    search?: string
  ): Promise<{ items: WarehouseProduct[]; total: number; limit: number; offset: number }> => {
    const response = await api.get('/api/v1/warehouse-products', {
      params: { limit, offset, search: search || undefined },
    })
    return response.data
  },
  importFile: async (file: File): Promise<WarehouseProductImportResult> => {
    const form = new FormData()
    form.append('file', file)
    const response = await api.post<WarehouseProductImportResult>(
      '/api/v1/warehouse-products/import',
      form,
      { timeout: 120_000 }
    )
    return response.data
  },
  checkSkus: async (file: File): Promise<WarehouseSkuCheckResult> => {
    const form = new FormData()
    form.append('file', file)
    try {
      const response = await api.post<Blob>('/api/v1/warehouse-products/check-skus', form, {
        responseType: 'blob',
        timeout: 120_000,
      })
      const headers = response.headers || {}
      const filenameHeader = headers['x-sku-check-filename']
      const disposition = headers['content-disposition'] as string | undefined
      let filename =
        (typeof filenameHeader === 'string' && filenameHeader.trim()) ||
        'Catalog Existence Check.xlsx'
      if ((!filenameHeader || !String(filenameHeader).trim()) && disposition) {
        const match = /filename="?([^";]+)"?/i.exec(disposition)
        if (match?.[1]) filename = match[1]
      }
      return {
        blob: response.data,
        filename,
        total: Number(headers['x-sku-check-total'] || 0),
        found: Number(headers['x-sku-check-found'] || 0),
        missing: Number(headers['x-sku-check-missing'] || 0),
      }
    } catch (err: unknown) {
      return readBlobError(err)
    }
  },
  delete: async (upc: string): Promise<void> => {
    await api.delete(`/api/v1/warehouse-products/${encodeURIComponent(upc.trim())}`)
  },
}

export const labelStation2Api = {
  lookup: async (scan: string): Promise<LabelStation2Lookup> => {
    const response = await api.get<LabelStation2Lookup>('/api/v1/label-station-2/products/lookup', {
      params: { scan: scan.trim() },
    })
    return response.data
  },
  getCount: async (): Promise<{ count: number }> => {
    const response = await api.get<{ count: number }>('/api/v1/label-station-2/products/count')
    return response.data
  },
  list: async (
    limit = 50,
    offset = 0,
    search?: string
  ): Promise<{ items: LabelStation2Product[]; total: number; limit: number; offset: number }> => {
    const response = await api.get('/api/v1/label-station-2/products', {
      params: { limit, offset, search: search || undefined },
    })
    return response.data
  },
  importFile: async (file: File): Promise<LabelStation2ImportResult> => {
    const form = new FormData()
    form.append('file', file)
    const response = await api.post<LabelStation2ImportResult>(
      '/api/v1/label-station-2/products/import',
      form,
      { timeout: 120_000 }
    )
    return response.data
  },
  delete: async (upc: string): Promise<void> => {
    await api.delete(`/api/v1/label-station-2/products/${encodeURIComponent(upc.trim())}`)
  },
}

export const catalogShipToApi = {
  list: async (
    limit = 50,
    offset = 0,
    search?: string
  ): Promise<CatalogShipToListResponse> => {
    const response = await api.get('/api/v1/catalog-ship-to', {
      params: { limit, offset, search: search || undefined },
    })
    return response.data
  },
  previewImport: async (file: File): Promise<CatalogShipToImportPreview> => {
    const form = new FormData()
    form.append('file', file)
    const response = await api.post('/api/v1/catalog-ship-to/import/preview', form, {
      timeout: 300_000,
    })
    return response.data
  },
  importFile: async (file: File): Promise<CatalogShipToImportResult> => {
    const form = new FormData()
    form.append('file', file)
    const response = await api.post('/api/v1/catalog-ship-to/import', form, {
      timeout: 300_000,
    })
    return response.data
  },
  delete: async (code: string): Promise<void> => {
    await api.delete(`/api/v1/catalog-ship-to/${encodeURIComponent(code.trim())}`)
  },
  downloadTemplate: async (): Promise<Blob> => {
    const response = await api.get('/api/v1/catalog-ship-to/template', {
      responseType: 'blob',
    })
    return response.data
  },
}

export const catalogOldSkusApi = {
  list: async (
    limit = 50,
    offset = 0,
    search?: string
  ): Promise<CatalogOldSkusListResponse> => {
    const response = await api.get('/api/v1/catalog-old-skus', {
      params: { limit, offset, search: search || undefined },
    })
    return response.data
  },
  importFile: async (file: File): Promise<CatalogOldSkusImportResult> => {
    const form = new FormData()
    form.append('file', file)
    const response = await api.post('/api/v1/catalog-old-skus/import', form, {
      timeout: 300_000,
    })
    return response.data
  },
  downloadTemplate: async (): Promise<Blob> => {
    const response = await api.get('/api/v1/catalog-old-skus/template', {
      responseType: 'blob',
    })
    return response.data
  },
}

export const purchasePriceCatalogApi = {
  list: async (
    limit = 50,
    offset = 0,
    search?: string
  ): Promise<PurchasePriceCatalogListResponse> => {
    const response = await api.get('/api/v1/purchase-price-catalog', {
      params: { limit, offset, search: search || undefined },
    })
    return response.data
  },
  updatePrice: async (
    recordId: string,
    purchasePrice: number
  ): Promise<PurchasePriceCatalogRecord> => {
    const response = await api.patch(`/api/v1/purchase-price-catalog/${recordId}`, {
      purchase_price: purchasePrice,
    })
    return response.data
  },
  importFile: async (file: File): Promise<PurchasePriceCatalogImportResult> => {
    const form = new FormData()
    form.append('file', file)
    const response = await api.post('/api/v1/purchase-price-catalog/import', form, {
      timeout: 600_000,
    })
    return response.data
  },
  downloadTemplate: async (): Promise<Blob> => {
    const response = await api.get('/api/v1/purchase-price-catalog/template', {
      responseType: 'blob',
    })
    return response.data
  },
}

export const gradeResellApi = {
  lookup: async (upc: string): Promise<GradeResellLookup> => {
    const response = await api.get<GradeResellLookup>('/api/v1/grade-resell/lookup', {
      params: { upc: upc.trim() },
    })
    return response.data
  },
}

export const grCatalogApi = {
  list: async (
    limit = 50,
    offset = 0,
    search?: string
  ): Promise<GrCatalogListResponse> => {
    const response = await api.get('/api/v1/gr-catalog', {
      params: { limit, offset, search: search || undefined },
    })
    return response.data
  },
  importFile: async (file: File): Promise<GrCatalogImportResult> => {
    const form = new FormData()
    form.append('file', file)
    const response = await api.post('/api/v1/gr-catalog/import', form, {
      timeout: 600_000,
    })
    return response.data
  },
  downloadTemplate: async (): Promise<Blob> => {
    const response = await api.get('/api/v1/gr-catalog/template', {
      responseType: 'blob',
    })
    return response.data
  },
  downloadAll: async (): Promise<Blob> => {
    const response = await api.get('/api/v1/gr-catalog/export', {
      responseType: 'blob',
      timeout: 600_000,
    })
    return response.data
  },
  deleteAll: async (): Promise<{ deleted: number }> => {
    const response = await api.delete('/api/v1/gr-catalog')
    return response.data
  },
}

export type FbaFnskuLabelItem = {
  external_id: string
  quantity: number
  upc: string
  sku: string
  fnsku: string
  style_name: string
  condition: string
}

export type FbaFnskuLabelBox = {
  box_number: number
  items: FbaFnskuLabelItem[]
}

export type FbaFnskuLabels = {
  boxes: FbaFnskuLabelBox[]
  label_count: number
}

export type FbaShipmentUpload = {
  id: string
  shipment_id: string
  shipment_name: string
  source_filename: string
  line_count: number
  total_shipped: number
  created_by: string | null
  created_by_email: string
  created_by_name: string
  created_at: string
  owned_by_me: boolean
  is_locked: boolean
  shared_with: string[]
  shared_with_everyone: boolean
  archived_at: string | null
  trashed_at: string | null
  fully_accounted: boolean
  folder_id?: string | null
  progress_status?: FbaShipmentProgressStatus
}

export const FBA_SHIPMENT_PROGRESS_STATUSES = [
  'Not Yet Started',
  'Ongoing',
  'All Accounted',
  'All Accounted with Overage',
] as const

export type FbaShipmentProgressStatus = (typeof FBA_SHIPMENT_PROGRESS_STATUSES)[number]

export type FbaShipmentProgress = {
  fully_accounted: boolean
  progress_status: FbaShipmentProgressStatus
}

export type FbaShipmentFolder = {
  id: string
  name: string
  shipment_count: number
  created_at: string
}

export type FbaShipmentFolderList = {
  folders: FbaShipmentFolder[]
  ungrouped_count: number
}

export type FbaShipmentUnit = {
  unit_number: number
  scan_id: string | null
  box_number: number | null
}

export type FbaShipmentLine = {
  id: string
  line_number: number
  merchant_sku: string
  external_id: string
  shipped: number
  counted: number
  box_counted?: number | null
  missing: number
  status: string
  not_in_list?: boolean
}

export type FbaShareUser = {
  id: string
  name: string
  email: string
}

export type FbaShipmentUploadList = {
  items: FbaShipmentUpload[]
  total: number
  limit: number
  offset: number
}

export type FbaShipmentDetail = {
  upload: FbaShipmentUpload
  lines: FbaShipmentLine[]
  unknown_lines?: FbaShipmentLine[]
  total: number
  limit: number
  offset: number
  box_units?: number | null
}

export const fbaShipmentLibraryApi = {
  list: async (
    limit = 50,
    offset = 0,
    search?: string,
    mine = false,
    view: 'active' | 'archive' | 'trash' = 'active',
    folder?: { id?: string; ungrouped?: boolean },
  ): Promise<FbaShipmentUploadList> => {
    const response = await api.get('/api/v1/fba-shipment-library', {
      params: {
        limit,
        offset,
        search: search || undefined,
        mine,
        archived: view === 'archive',
        trashed: view === 'trash',
        folder_id: folder?.ungrouped ? undefined : folder?.id || undefined,
        ungrouped: Boolean(folder?.ungrouped),
      },
    })
    return response.data
  },
  listFolders: async (
    mine = false,
    view: 'active' | 'archive' | 'trash' = 'active',
  ): Promise<FbaShipmentFolderList> => {
    const response = await api.get('/api/v1/fba-shipment-library/folders', {
      params: {
        mine,
        archived: view === 'archive',
        trashed: view === 'trash',
      },
    })
    return response.data
  },
  createFolder: async (name: string, uploadIds: string[] = []): Promise<FbaShipmentFolder> => {
    const response = await api.post('/api/v1/fba-shipment-library/folders', {
      name,
      upload_ids: uploadIds,
    })
    return response.data
  },
  renameFolder: async (folderId: string, name: string): Promise<FbaShipmentFolder> => {
    const response = await api.patch(`/api/v1/fba-shipment-library/folders/${folderId}`, { name })
    return response.data
  },
  deleteFolder: async (folderId: string): Promise<void> => {
    await api.delete(`/api/v1/fba-shipment-library/folders/${folderId}`)
  },
  archiveFolder: async (
    folderId: string,
  ): Promise<{ folder_id: string; name: string; archived: number; skipped: number }> => {
    const response = await api.post(`/api/v1/fba-shipment-library/folders/${folderId}/archive`)
    return response.data
  },
  assignFolder: async (folderId: string | null, uploadIds: string[]): Promise<void> => {
    await api.put('/api/v1/fba-shipment-library/folders/members', {
      folder_id: folderId,
      upload_ids: uploadIds,
    })
  },
  get: async (
    uploadId: string,
    limit = 100,
    offset = 0,
    search?: string,
    box?: number,
  ): Promise<FbaShipmentDetail> => {
    const response = await api.get(`/api/v1/fba-shipment-library/${uploadId}`, {
      params: { limit, offset, search: search || undefined, box: box || undefined },
    })
    return response.data
  },
  importFile: async (file: File): Promise<{ upload: FbaShipmentUpload }> => {
    const form = new FormData()
    form.append('file', file)
    const response = await api.post('/api/v1/fba-shipment-library/import', form, {
      timeout: 120_000,
    })
    return response.data
  },
  remove: async (uploadId: string): Promise<void> => {
    await api.post(`/api/v1/fba-shipment-library/${uploadId}/trash`)
  },
  restore: async (uploadId: string): Promise<FbaShipmentUpload> => {
    const response = await api.post(`/api/v1/fba-shipment-library/${uploadId}/restore`)
    return response.data
  },
  purge: async (uploadId: string): Promise<void> => {
    await api.delete(`/api/v1/fba-shipment-library/${uploadId}`)
  },
  emptyTrash: async (mine = false): Promise<{ deleted: number }> => {
    const response = await api.post('/api/v1/fba-shipment-library/trash/empty', null, {
      params: { mine },
    })
    return response.data
  },
  units: async (uploadId: string, lineId: string, notInList = false): Promise<FbaShipmentUnit[]> => {
    const response = await api.get(`/api/v1/fba-shipment-library/${uploadId}/lines/${lineId}/units`, {
      params: { not_in_list: notInList },
    })
    return response.data.units as FbaShipmentUnit[]
  },
  assignBox: async (
    uploadId: string,
    lineId: string,
    boxNumber: number,
    notInList = false,
  ): Promise<FbaShipmentUnit> => {
    const response = await api.post(
      `/api/v1/fba-shipment-library/${uploadId}/lines/${lineId}/units`,
      { box_number: boxNumber },
      { params: { not_in_list: notInList } },
    )
    return response.data as FbaShipmentUnit
  },
  updateBox: async (uploadId: string, scanId: string, boxNumber: number): Promise<void> => {
    await api.patch(`/api/v1/fba-shipment-library/${uploadId}/box-scans/${scanId}`, {
      box_number: boxNumber,
    })
  },
  deleteUnit: async (
    uploadId: string,
    lineId: string,
    scanId: string | null,
    notInList = false,
  ): Promise<FbaShipmentProgress | null> => {
    const response = await api.delete(`/api/v1/fba-shipment-library/${uploadId}/lines/${lineId}/units`, {
      params: {
        ...(scanId ? { scan_id: scanId } : {}),
        not_in_list: notInList,
      },
    })
    return response.data?.progress_status ? (response.data as FbaShipmentProgress) : null
  },
  scan: async (
    uploadId: string,
    barcode: string,
    boxNumber: number,
    quantity = 1,
  ): Promise<{
    barcode: string
    box_number: number | null
    box_counted: number
    line: FbaShipmentLine
    fully_accounted: boolean
    progress_status?: FbaShipmentProgressStatus
  }> => {
    const response = await api.post(`/api/v1/fba-shipment-library/${uploadId}/scan`, {
      barcode,
      box_number: boxNumber,
      quantity,
    })
    return response.data
  },
  shareUsers: async (): Promise<FbaShareUser[]> => {
    const response = await api.get('/api/v1/fba-shipment-library/share-users')
    return response.data
  },
  setAccess: async (
    uploadId: string,
    access: { locked: boolean; everyone?: boolean; userIds?: string[] },
  ): Promise<FbaShipmentUpload> => {
    const response = await api.post(`/api/v1/fba-shipment-library/${uploadId}/access`, {
      locked: access.locked,
      everyone: access.everyone,
      user_ids: access.userIds ?? [],
    })
    return response.data
  },
  setName: async (uploadId: string, shipmentName: string): Promise<FbaShipmentUpload> => {
    const response = await api.patch(`/api/v1/fba-shipment-library/${uploadId}/name`, {
      shipment_name: shipmentName,
    })
    return response.data
  },
  setStatus: async (uploadId: string, progressStatus: FbaShipmentProgressStatus): Promise<FbaShipmentUpload> => {
    const response = await api.patch(`/api/v1/fba-shipment-library/${uploadId}/status`, {
      progress_status: progressStatus,
    })
    return response.data
  },
  archive: async (uploadId: string, folderId: string): Promise<FbaShipmentUpload> => {
    const response = await api.post(`/api/v1/fba-shipment-library/${uploadId}/archive`, {
      folder_id: folderId,
    })
    return response.data
  },
  unarchive: async (uploadId: string): Promise<FbaShipmentUpload> => {
    const response = await api.post(`/api/v1/fba-shipment-library/${uploadId}/unarchive`)
    return response.data
  },
  fnskuLabels: async (
    uploadId: string,
    filters?: { box?: number; search?: string },
  ): Promise<FbaFnskuLabels> => {
    const params: { box?: number; search?: string } = {}
    if (filters?.box != null) params.box = filters.box
    const search = filters?.search?.trim()
    if (search) params.search = search
    const response = await api.get(`/api/v1/fba-shipment-library/${uploadId}/fnsku-labels`, { params })
    return response.data
  },
  downloadReport: async (uploadId: string): Promise<{ blob: Blob; filename: string }> => {
    const response = await api.get(`/api/v1/fba-shipment-library/${uploadId}/report`, {
      responseType: 'blob',
    })
    const header = String(response.headers['content-disposition'] || '')
    const match = /filename="([^"]+)"/.exec(header)
    return {
      blob: response.data as Blob,
      filename: match?.[1] || 'Accounting.xlsx',
    }
  },
  downloadTemplate: async (): Promise<{ blob: Blob; filename: string }> => {
    const response = await api.get('/api/v1/fba-shipment-library/template', {
      responseType: 'blob',
    })
    const header = String(response.headers['content-disposition'] || '')
    const match = /filename="([^"]+)"/.exec(header)
    return {
      blob: response.data as Blob,
      filename: match?.[1] || 'FBA ORDER CHECKER TEMPLATE 11.16.26.xlsx',
    }
  },
}

export const systemApi = {
  getForceLogoutStatus: async (): Promise<{
    forced_at: number | null
    exempt_user_id: string | null
  }> => {
    const response = await api.get('/api/v1/system/force-logout-status')
    return response.data
  },
  getForceReloadStatus: async (): Promise<{
    forced_at: number | null
    exempt_user_id: string | null
  }> => {
    const response = await api.get('/api/v1/system/force-reload-status')
    return response.data
  },
  getMaintenanceStatus: async (): Promise<{
    maintenance_mode: boolean
    maintenance_web?: boolean
    maintenance_electron?: boolean
    scope?: 'web' | 'electron' | 'both'
    message: string
    effective_message?: string
    duration_hours?: number | null
    expected_end_at?: string | null
    scheduled_start_at?: string | null
    schedule_timezone?: string | null
  }> => {
    const response = await api.get('/api/v1/system/maintenance-status')
    return response.data
  },
}

export default api

