/**
 * Tool Health — superadmin, Stephanie, and Sunshine.
 * Keep in sync with backend `is_tool_health_allowed_user`.
 */

export const TOOL_HEALTH_ALLOWED_EMAILS = [
  'stephanie@metroshoewarehouse.com',
  'sunshine@metroshoewarehouse.com',
] as const

const TOOL_HEALTH_ALLOWED_SET = new Set(
  TOOL_HEALTH_ALLOWED_EMAILS.map((email) => email.toLowerCase()),
)

/** True when this signed-in user may see and open Tool Health. */
export function canAccessToolHealth(
  email?: string | null,
  isSuperadmin = false,
): boolean {
  if (isSuperadmin) return true
  const normalized = (email || '').trim().toLowerCase()
  return Boolean(normalized) && TOOL_HEALTH_ALLOWED_SET.has(normalized)
}
