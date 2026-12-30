/**
 * Grade & Resell SKUs — every signed-in user except Hello@warehouserepublic.
 * Keep in sync with backend `is_grade_resell_allowed_user`.
 */

export const GRADE_RESELL_BLOCKED_EMAILS = [
  'hello@warehouserepublic.com',
] as const

const GRADE_RESELL_BLOCKED_SET = new Set(
  GRADE_RESELL_BLOCKED_EMAILS.map((email) => email.toLowerCase()),
)

/** True when this signed-in user may see and open Grade & Resell SKUs. */
export function canAccessGradeResell(
  email?: string | null,
  isSuperadmin = false,
): boolean {
  const normalized = (email || '').trim().toLowerCase()
  if (normalized && GRADE_RESELL_BLOCKED_SET.has(normalized)) return false
  if (isSuperadmin) return true
  return Boolean(normalized)
}
