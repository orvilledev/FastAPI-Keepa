/**
 * Pack List and Manifest Generator (BC Tools) — Superadmin + Stephanie, Sunshine.
 * Keep in sync with backend `is_pack_list_manifest_allowed_user`.
 */

export const PACK_LIST_MANIFEST_ALLOWED_EMAILS = [
  'stephanie@metroshoewarehouse.com',
  'sunshine@metroshoewarehouse.com',
] as const

const PACK_LIST_MANIFEST_ALLOWED_SET = new Set(
  PACK_LIST_MANIFEST_ALLOWED_EMAILS.map((email) => email.toLowerCase()),
)

/** True when this signed-in user may see and open Pack List and Manifest Generator. */
export function canAccessPackListManifest(
  email?: string | null,
  isSuperadmin = false,
): boolean {
  if (isSuperadmin) return true
  const normalized = (email || '').trim().toLowerCase()
  return Boolean(normalized) && PACK_LIST_MANIFEST_ALLOWED_SET.has(normalized)
}
