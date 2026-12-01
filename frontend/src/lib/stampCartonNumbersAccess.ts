/**
 * Stamp Carton Numbers — limited rollout for now.
 * Superadmin plus Stephanie, Sunshine, Paolo, and JB.
 */

export const STAMP_CARTON_NUMBERS_ALLOWED_EMAILS = [
  'sunshine@metroshoewarehouse.com',
  'stephanie@metroshoewarehouse.com',
  'paolo@metroshoewarehouse.com',
  'paulo@metroshoewarehouse.com',
  'johnbernard@metroshoewarehouse.com',
] as const

const STAMP_CARTON_NUMBERS_ALLOWED_SET = new Set(
  STAMP_CARTON_NUMBERS_ALLOWED_EMAILS.map((email) => email.toLowerCase()),
)

/** True when this signed-in user may see the Stamp Carton Numbers sidebar app. */
export function canAccessStampCartonNumbers(
  email?: string | null,
  isSuperadmin = false,
): boolean {
  if (isSuperadmin) return true
  const normalized = (email || '').trim().toLowerCase()
  return Boolean(normalized) && STAMP_CARTON_NUMBERS_ALLOWED_SET.has(normalized)
}
