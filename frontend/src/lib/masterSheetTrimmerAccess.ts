/**
 * Master Sheet Trimmer — superadmin + Stephanie, Sunshine, Paolo, and JB.
 */

export const MASTER_SHEET_TRIMMER_ALLOWED_EMAILS = [
  'sunshine@metroshoewarehouse.com',
  'stephanie@metroshoewarehouse.com',
  'paolo@metroshoewarehouse.com',
  'paulo@metroshoewarehouse.com',
  'johnbernard@metroshoewarehouse.com',
] as const

const MASTER_SHEET_TRIMMER_ALLOWED_SET = new Set(
  MASTER_SHEET_TRIMMER_ALLOWED_EMAILS.map((email) => email.toLowerCase()),
)

/** True when this signed-in user may see and open Master Sheet Trimmer. */
export function canAccessMasterSheetTrimmer(
  email?: string | null,
  isSuperadmin = false,
): boolean {
  if (isSuperadmin) return true
  const normalized = (email || '').trim().toLowerCase()
  return Boolean(normalized) && MASTER_SHEET_TRIMMER_ALLOWED_SET.has(normalized)
}
