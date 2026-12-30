/**
 * Pack List and Manifest Generator — every signed-in user except Hello@warehouserepublic.
 * Keep in sync with backend `is_pack_list_manifest_allowed_user`.
 */

export const PACK_LIST_MANIFEST_BLOCKED_EMAILS = [
  'hello@warehouserepublic.com',
] as const

const PACK_LIST_MANIFEST_BLOCKED_SET = new Set(
  PACK_LIST_MANIFEST_BLOCKED_EMAILS.map((email) => email.toLowerCase()),
)

/** True when this signed-in user may see and open Pack List and Manifest Generator. */
export function canAccessPackListManifest(
  email?: string | null,
  isSuperadmin = false,
): boolean {
  const normalized = (email || '').trim().toLowerCase()
  if (normalized && PACK_LIST_MANIFEST_BLOCKED_SET.has(normalized)) return false
  if (isSuperadmin) return true
  return Boolean(normalized)
}
