/**
 * Purchase Price Catalog — every signed-in user except Hello@warehouserepublic.
 * Keep in sync with backend `is_purchase_price_catalog_allowed_user` (same as Bin Counter).
 */

import { BIN_COUNTER_BLOCKED_EMAILS } from './binCounterAccess'

export const PURCHASE_PRICE_CATALOG_BLOCKED_EMAILS = BIN_COUNTER_BLOCKED_EMAILS

const BLOCKED_SET = new Set(
  PURCHASE_PRICE_CATALOG_BLOCKED_EMAILS.map((email) => email.toLowerCase()),
)

/** True when this signed-in user may use Purchase Price Catalog. */
export function canAccessPurchasePriceCatalog(
  email?: string | null,
  isSuperadmin = false,
): boolean {
  const normalized = (email || '').trim().toLowerCase()
  if (normalized && BLOCKED_SET.has(normalized)) return false
  if (isSuperadmin) return true
  return Boolean(normalized)
}
