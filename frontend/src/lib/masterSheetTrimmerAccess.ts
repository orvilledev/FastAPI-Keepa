/**
 * Master Sheet Trimmer — superadmin only for now.
 */

/** True when this signed-in user may see and open Master Sheet Trimmer. */
export function canAccessMasterSheetTrimmer(
  _email?: string | null,
  isSuperadmin = false,
): boolean {
  return isSuperadmin
}
