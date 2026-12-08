/**
 * Bin Counter — every signed-in user except Hello@warehouserepublic.
 * Keep in sync with backend `is_bin_counter_allowed_user`.
 */

export const BIN_COUNTER_BLOCKED_EMAILS = [
  'hello@warehouserepublic.com',
] as const

const BIN_COUNTER_BLOCKED_SET = new Set(
  BIN_COUNTER_BLOCKED_EMAILS.map((email) => email.toLowerCase()),
)

/** True when this signed-in user may use Bin Counter. */
export function canAccessBinCounter(
  email?: string | null,
  isSuperadmin = false,
): boolean {
  const normalized = (email || '').trim().toLowerCase()
  if (normalized && BIN_COUNTER_BLOCKED_SET.has(normalized)) return false
  if (isSuperadmin) return true
  return Boolean(normalized)
}
