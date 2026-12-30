/**
 * Best-effort audit events for actions the backend cannot observe.
 *
 * Server-side actions (uploads, downloads, settings, deletes) are recorded by
 * the API's audit middleware. Client-side work — in-page file generation,
 * localStorage history changes, and Supabase login/logout — is reported from
 * here on both web and Electron.
 *
 * Every call is fire-and-forget: audit failures must never block the user.
 */
import { authApi, invalidateAuthTokenCache } from '../services/api'

/** Must stay in sync with CLIENT_ACTIONS in backend/app/api/audit.py. */
export type ClientAuditAction =
  | 'login'
  | 'logout'
  | 'tracking.scan_browser'
  | 'tracking.export_excel'
  | 'label_station.print'
  | 'label_station.print_queue'
  | 'label_station.download_pdf'
  | 'label_station.download_pdf_queue'
  | 'label_station.template_download'
  | 'label_station_2.print'
  | 'label_station_2.print_queue'
  | 'label_station_2.download_pdf'
  | 'label_station_2.download_pdf_queue'
  | 'label_station_2.template_download'
  | 'grade_resell.print'
  | 'grade_resell.print_queue'
  | 'grade_resell.download_pdf'
  | 'grade_resell.download_pdf_queue'
  | 'manifest.template_download'
  | 'pack_list_manifest.template_download'
  | 'pack_list_manifest.transfer_order_template_download'
  | 'master_sheet_trimmer.load'
  | 'master_sheet_trimmer.download'

export async function recordWebAuditEvent(
  action: ClientAuditAction,
  detail?: string,
  metadata?: Record<string, unknown>,
): Promise<void> {
  if (typeof window === 'undefined') return
  try {
    if (action === 'login') {
      // The session was just upgraded by password/MFA; use the fresh token.
      invalidateAuthTokenCache()
    }
    await authApi.recordAuditEvent(action, detail, metadata)
  } catch {
    // Intentionally ignored — primary flows must not depend on audit writes.
  }
}

/** Fire-and-forget wrapper for use inside event handlers. */
export function auditAction(
  action: ClientAuditAction,
  detail?: string,
  metadata?: Record<string, unknown>,
): void {
  void recordWebAuditEvent(action, detail, metadata)
}
