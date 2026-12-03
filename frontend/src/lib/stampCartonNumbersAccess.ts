/**
 * Stamp Carton Numbers — every signed-in user except Hello@warehouserepublic.
 */

export const STAMP_CARTON_NUMBERS_BLOCKED_EMAILS = [
  'hello@warehouserepublic.com',
] as const

const STAMP_CARTON_NUMBERS_BLOCKED_SET = new Set(
  STAMP_CARTON_NUMBERS_BLOCKED_EMAILS.map((email) => email.toLowerCase()),
)

/** True when this signed-in user may see the Stamp Carton Numbers sidebar app. */
export function canAccessStampCartonNumbers(
  email?: string | null,
  isSuperadmin = false,
): boolean {
  const normalized = (email || '').trim().toLowerCase()
  if (normalized && STAMP_CARTON_NUMBERS_BLOCKED_SET.has(normalized)) return false
  if (isSuperadmin) return true
  return Boolean(normalized)
}
