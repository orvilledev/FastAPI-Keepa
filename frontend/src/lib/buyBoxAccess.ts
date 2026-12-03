/**
 * Buy Box — Superadmin + Stephanie, Sunshine, Paolo, JB.
 * Keep in sync with the NS Tool / BC Tools allowlist and backend get_buy_box_user.
 */

export const BUY_BOX_ALLOWED_EMAILS = [
  'sunshine@metroshoewarehouse.com',
  'stephanie@metroshoewarehouse.com',
  'paolo@metroshoewarehouse.com',
  'paulo@metroshoewarehouse.com',
  'johnbernard@metroshoewarehouse.com',
] as const

const BUY_BOX_ALLOWED_SET = new Set(
  BUY_BOX_ALLOWED_EMAILS.map((email) => email.toLowerCase()),
)

/** True when this signed-in user may see and open Buy Box. */
export function canAccessBuyBox(
  email?: string | null,
  isSuperadmin = false,
): boolean {
  if (isSuperadmin) return true
  const normalized = (email || '').trim().toLowerCase()
  return Boolean(normalized) && BUY_BOX_ALLOWED_SET.has(normalized)
}
