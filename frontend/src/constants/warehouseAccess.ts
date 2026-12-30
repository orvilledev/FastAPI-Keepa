import { canAccessBinCounter } from '../lib/binCounterAccess'
import { canAccessPurchasePriceCatalog } from '../lib/purchasePriceCatalogAccess'
import { canAccessGradeResell } from '../lib/gradeResellAccess'
import { canAccessPackListManifest } from '../lib/packListManifestAccess'
import { canAccessDimensioner } from '../lib/dimensionerAccess'
import { canAccessFbaOrderChecker } from '../lib/fbaOrderCheckerAccess'
import { canAccessFreightClassCalculator } from '../lib/freightClassAccess'
import { canAccessLabelFormatChecker } from '../lib/labelFormatCheckerAccess'
import { canAccessLtlLabelFormatChecker } from '../lib/ltlLabelFormatCheckerAccess'

/** Default landing page for warehouse-only accounts. */
export const WAREHOUSE_HOME_PATH = '/label-station'

const FREIGHT_CLASS_PATH = '/freight-class-calculator'
/** QBOID M2 scans. Every signed-in user except Hello@warehouserepublic. */
const DIMENSIONER_PATH = '/dimensioner'
const FBA_ORDER_CHECKER_PATH = '/fba-shipment-library'
const LABEL_FORMAT_CHECKER_PATH = '/label-format-checker'
const LTL_LABEL_FORMAT_CHECKER_PATH = '/ltl-label-format-checker'
const BIN_COUNTER_PATH = '/bin-counter'
const PURCHASE_PRICE_CATALOG_PATH = '/catalog/purchase-price'
const GRADE_RESELL_PATH = '/grade-resell-skus'
const GRADE_RESELL_CATALOG_PATH = '/catalog/gr'
const PACK_LIST_MANIFEST_PATH = '/pack-list-and-manifest-generator'

/** In-app routes warehouse accounts may open (sidebar + direct links). */
export const WAREHOUSE_ALLOWED_PATHS = new Set([
  WAREHOUSE_HOME_PATH,
  '/label-station-2',
  '/label-center',
  '/my-space',
  '/about',
  '/faq',
  '/chat',
  '/feedback',
])

export function isWarehouseAllowedPath(pathname: string, email?: string | null): boolean {
  if (pathname === FREIGHT_CLASS_PATH) {
    return canAccessFreightClassCalculator(email)
  }
  if (pathname === DIMENSIONER_PATH) {
    return canAccessDimensioner(email)
  }
  if (pathname === FBA_ORDER_CHECKER_PATH) {
    return canAccessFbaOrderChecker(email)
  }
  if (pathname === LABEL_FORMAT_CHECKER_PATH) {
    return canAccessLabelFormatChecker(email)
  }
  if (pathname === LTL_LABEL_FORMAT_CHECKER_PATH) {
    return canAccessLtlLabelFormatChecker(email)
  }
  if (pathname === BIN_COUNTER_PATH) {
    return canAccessBinCounter(email)
  }
  if (pathname === PURCHASE_PRICE_CATALOG_PATH) {
    return canAccessPurchasePriceCatalog(email)
  }
  if (pathname === GRADE_RESELL_PATH || pathname === GRADE_RESELL_CATALOG_PATH) {
    return canAccessGradeResell(email)
  }
  if (pathname === PACK_LIST_MANIFEST_PATH) {
    return canAccessPackListManifest(email)
  }
  return WAREHOUSE_ALLOWED_PATHS.has(pathname)
}

/** Post-login destination for MFA-exempt shared station accounts. */
export function postLoginPathForWarehouseAccount(isWarehouseOnly: boolean): string {
  return isWarehouseOnly ? WAREHOUSE_HOME_PATH : '/dashboard'
}
