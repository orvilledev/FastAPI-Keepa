/**
 * Grade & Resell SKUs — Superadmin + Stephanie, Sunshine.
 * Keep in sync with backend `is_grade_resell_allowed_user`.
 */

export const GRADE_RESELL_ALLOWED_EMAILS = [
  'stephanie@metroshoewarehouse.com',
  'sunshine@metroshoewarehouse.com',
] as const

const GRADE_RESELL_ALLOWED_SET = new Set(
  GRADE_RESELL_ALLOWED_EMAILS.map((email) => email.toLowerCase()),
)

/** True when this signed-in user may see and open Grade & Resell SKUs. */
export function canAccessGradeResell(
  email?: string | null,
  isSuperadmin = false,
): boolean {
  if (isSuperadmin) return true
  const normalized = (email || '').trim().toLowerCase()
  return Boolean(normalized) && GRADE_RESELL_ALLOWED_SET.has(normalized)
}
