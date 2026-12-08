/**
 * Bin Counter access — superadmin, Stephanie, Sunshine, and Matt for now.
 * Keep in sync with backend `is_bin_counter_allowed_user`.
 */

export const BIN_COUNTER_ALLOWED_EMAILS = [
  'stephanie@metroshoewarehouse.com',
  'sunshine@metroshoewarehouse.com',
  'matt@metroshoewarehouse.com',
] as const

const BIN_COUNTER_ALLOWED_SET = new Set(
  BIN_COUNTER_ALLOWED_EMAILS.map((email) => email.toLowerCase()),
)

/** True when this signed-in user may use Bin Counter. */
export function canAccessBinCounter(
  email?: string | null,
  isSuperadmin = false,
): boolean {
  if (isSuperadmin) return true
  const normalized = (email || '').trim().toLowerCase()
  return Boolean(normalized) && BIN_COUNTER_ALLOWED_SET.has(normalized)
}
