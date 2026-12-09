import { FLOOR_STATION_EMAILS } from './warehouseStations'
import { canAccessBinCounter } from '../lib/binCounterAccess'
import { canAccessPurchasePriceCatalog } from '../lib/purchasePriceCatalogAccess'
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

/** In-app routes warehouse accounts may open (sidebar + direct links). */
export const WAREHOUSE_ALLOWED_PATHS = new Set([
  WAREHOUSE_HOME_PATH,
  '/label-station-2',
  '/label-center',
  '/fnsku-pack-station',
  '/my-space',
  '/about',
  '/faq',
  '/chat',
  '/feedback',
])

/** FNSKU Labels stays off the shared warehouse menu except for these station accounts. */
const FNSKU_LABELS_PATH = '/fnsku-labels'
const FNSKU_LABELS_WAREHOUSE_EMAILS = new Set([
  ...FLOOR_STATION_EMAILS,
  'cameron@pmshoesinc.com',
  'corp1997@pmshoesinc.com',
  'ap@pmshoesinc.com',
  'brittany@metroshoewarehouse.com',
])

export function canWarehouseAccessFnskuLabels(email?: string | null): boolean {
  return FNSKU_LABELS_WAREHOUSE_EMAILS.has((email || '').trim().toLowerCase())
}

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
  if (WAREHOUSE_ALLOWED_PATHS.has(pathname)) return true
  return pathname === FNSKU_LABELS_PATH && canWarehouseAccessFnskuLabels(email)
}

/** Post-login destination for MFA-exempt shared station accounts. */
export function postLoginPathForWarehouseAccount(isWarehouseOnly: boolean): string {
  return isWarehouseOnly ? WAREHOUSE_HOME_PATH : '/dashboard'
}
