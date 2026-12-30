/**
 * G&R Catalog — same access as Purchase Price Catalog.
 * Keep in sync with backend `is_gr_catalog_allowed_user`.
 */

import { canAccessPurchasePriceCatalog } from './purchasePriceCatalogAccess'

/** True when this signed-in user may use G&R Catalog. */
export function canAccessGrCatalog(
  email?: string | null,
  isSuperadmin = false,
): boolean {
  return canAccessPurchasePriceCatalog(email, isSuperadmin)
}
