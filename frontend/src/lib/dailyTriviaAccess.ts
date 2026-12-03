/**
 * Daily Trivia — every signed-in user.
 */

/** True when this signed-in user may see the daily trivia popup. */
export function canAccessDailyTrivia(
  email?: string | null,
  isSuperadmin = false,
): boolean {
  if (isSuperadmin) return true
  return Boolean((email || '').trim())
}
