/**
 * Daily Trivia access — limited rollout for now.
 * Superadmin plus Stephanie, Sunshine, Paolo, and JB.
 */

export const DAILY_TRIVIA_ALLOWED_EMAILS = [
  'sunshine@metroshoewarehouse.com',
  'stephanie@metroshoewarehouse.com',
  'paolo@metroshoewarehouse.com',
  'paulo@metroshoewarehouse.com',
  'johnbernard@metroshoewarehouse.com',
] as const

const DAILY_TRIVIA_ALLOWED_SET = new Set(
  DAILY_TRIVIA_ALLOWED_EMAILS.map((email) => email.toLowerCase()),
)

/** True when this signed-in user may see the daily trivia popup. */
export function canAccessDailyTrivia(
  email?: string | null,
  isSuperadmin = false,
): boolean {
  if (isSuperadmin) return true
  const normalized = (email || '').trim().toLowerCase()
  return Boolean(normalized) && DAILY_TRIVIA_ALLOWED_SET.has(normalized)
}
