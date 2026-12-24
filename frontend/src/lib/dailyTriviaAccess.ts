/**
 * Daily Trivia — every signed-in user.
 * BTS trivia is limited to Stephanie and Sunshine.
 */

export const BTS_DAILY_TRIVIA_EMAILS = [
  'stephanie@metroshoewarehouse.com',
  'sunshine@metroshoewarehouse.com',
] as const

const BTS_DAILY_TRIVIA_SET = new Set(
  BTS_DAILY_TRIVIA_EMAILS.map((email) => email.toLowerCase()),
)

/** True when this signed-in user may see the daily trivia popup. */
export function canAccessDailyTrivia(
  email?: string | null,
  isSuperadmin = false,
): boolean {
  if (isSuperadmin) return true
  return Boolean((email || '').trim())
}

/** True when this user should receive BTS trivia instead of the general list. */
export function receivesBtsDailyTrivia(email?: string | null): boolean {
  const normalized = (email || '').trim().toLowerCase()
  return Boolean(normalized) && BTS_DAILY_TRIVIA_SET.has(normalized)
}
