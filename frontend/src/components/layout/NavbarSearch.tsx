import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../../hooks/useAuth'
import { useUser } from '../../contexts/UserContext'
import { canAccessWebAnalytics } from '../../lib/devFeatures'
import { canAccessFbaBoxContents } from '../../lib/fbaBoxContentsAccess'
import { canAccessOldSkus } from '../../lib/oldSkusAccess'
import { canAccessBcTools } from '../../lib/bcToolsAccess'
import { canAccessLabelFormatChecker } from '../../lib/labelFormatCheckerAccess'
import { canAccessLtlLabelFormatChecker } from '../../lib/ltlLabelFormatCheckerAccess'
import { canAccessStampCartonNumbers } from '../../lib/stampCartonNumbersAccess'
import { canAccessShipmentManager } from '../../lib/shipmentManagerAccess'
import { canAccessFbaOrderChecker } from '../../lib/fbaOrderCheckerAccess'
import { canAccessFreightClassCalculator } from '../../lib/freightClassAccess'
import { canAccessDimensioner } from '../../lib/dimensionerAccess'
import { canAccessNsTool } from '../../lib/nsToolAccess'
import { canAccessUggPivot } from '../../lib/uggPivotAccess'
import { canAccessPackListManifest } from '../../lib/packListManifestAccess'
import { canAccessMasterSheetTrimmer } from '../../lib/masterSheetTrimmerAccess'
import { canAccessToolHealth } from '../../lib/toolHealthAccess'
import { canAccessBinCounter } from '../../lib/binCounterAccess'
import { canAccessPurchasePriceCatalog } from '../../lib/purchasePriceCatalogAccess'
import { canAccessGrCatalog } from '../../lib/grCatalogAccess'
import { canAccessGradeResell } from '../../lib/gradeResellAccess'
import { isLabelCenterAvailable } from '../../lib/privatePath'

type SearchItem = {
  label: string
  path: string
  section: string
}

function buildSearchItems(
  hasKeepaAccess: boolean,
  isWarehouseOnly: boolean,
  isSuperadmin: boolean,
  showAnalytics: boolean,
  showFbaBoxContents: boolean,
  showOldSkus: boolean,
  showBcTools: boolean,
  showShipmentManager: boolean,
  showFreightClass: boolean,
  showDimensioner: boolean,
  showFbaOrderChecker: boolean,
  showLabelCenter: boolean,
  showNsTool: boolean,
  showUggPivot: boolean,
  showPackListManifest: boolean,
  showMasterSheetTrimmer: boolean,
  showSessionAudit: boolean,
  showToolHealth: boolean,
  showLabelFormatChecker: boolean,
  showLtlLabelFormatChecker: boolean,
  showStampCartonNumbers: boolean,
  showBinCounter: boolean,
  showPurchasePriceCatalog: boolean,
  showGrCatalog: boolean,
  showGradeResell: boolean,
): SearchItem[] {
  if (isWarehouseOnly) {
    const warehouseItems: SearchItem[] = [
      { label: 'Label Station', path: '/label-station', section: 'Warehouse Tools' },
      { label: 'Label Station II', path: '/label-station-2', section: 'Warehouse Tools' },
    ]
    if (showGradeResell) {
      warehouseItems.push({ label: 'Grade & Resell SKUs', path: '/grade-resell-skus', section: 'Warehouse Tools' })
    }
    if (showLabelCenter) {
      warehouseItems.unshift({ label: 'Label Center', path: '/label-center', section: 'Warehouse Tools' })
    }
    if (showBinCounter) {
      warehouseItems.push({ label: 'Bin Counter', path: '/bin-counter', section: 'Warehouse Tools' })
    }
    if (showPurchasePriceCatalog) {
      warehouseItems.push({
        label: 'Purchase Price Catalog',
        path: '/catalog/purchase-price',
        section: 'Warehouse Tools',
      })
    }
    if (showGrCatalog) {
      warehouseItems.push({
        label: 'GRS Catalog',
        path: '/catalog/gr',
        section: 'Warehouse Tools',
      })
    }
    if (showFbaOrderChecker) {
      warehouseItems.push({
        label: 'FBA Order Checker',
        path: '/fba-shipment-library',
        section: 'Warehouse Tools',
      })
    }
    if (showFreightClass) {
      warehouseItems.push({
        label: 'Freight Class Calculator',
        path: '/freight-class-calculator',
        section: 'Warehouse Tools',
      })
    }
    if (showLabelFormatChecker) {
      warehouseItems.push({
        label: 'SPD Label Format Checker',
        path: '/label-format-checker',
        section: 'Warehouse Tools',
      })
    }
    if (showLtlLabelFormatChecker) {
      warehouseItems.push({
        label: 'LTL Label Format Checker',
        path: '/ltl-label-format-checker',
        section: 'Warehouse Tools',
      })
    }
    if (showDimensioner) {
      warehouseItems.push({
        label: 'Dimensioner',
        path: '/dimensioner',
        section: 'Warehouse Tools',
      })
    }
    if (showShipmentManager) {
      warehouseItems.push({
        label: 'Shipment Manager',
        path: '/shipment-manager',
        section: 'Warehouse Tools',
      })
    }
    warehouseItems.push(
      { label: 'My Space', path: '/my-space', section: 'My Space' },
      { label: 'About', path: '/about', section: 'General' },
      { label: 'FAQ', path: '/faq', section: 'General' },
      { label: 'Feedback From Users', path: '/feedback', section: 'General' },
    )
    return warehouseItems
  }

  const items: SearchItem[] = [
    { label: 'Dashboard', path: '/dashboard', section: 'Menu' },
    { label: 'Notifications', path: '/notifications', section: 'Menu' },
  ]

  if (hasKeepaAccess) {
    items.push(
      { label: 'Express Jobs', path: '/jobs', section: 'Menu' },
      { label: 'Daily Runs', path: '/daily-run', section: 'Menu' },
      { label: 'Manage UPCs', path: '/manage-upcs', section: 'Menu' },
      { label: 'Manage MAP', path: '/map', section: 'Menu' },
      { label: 'Seller List', path: '/seller-list', section: 'Menu' },
      { label: 'Email List', path: '/email-list', section: 'Menu' },
      { label: 'Ship To Addresses', path: '/ship-to-addresses', section: 'Menu' },
    )
    if (showAnalytics) {
      items.push({ label: 'Analytics', path: '/analytics', section: 'Menu' })
    }
  }

  if (showOldSkus) {
    items.push({ label: 'Old SKUs', path: '/catalog/old-skus', section: 'Menu' })
  }

  if (hasKeepaAccess) {
    if (showLabelCenter) {
      items.push({ label: 'Label Center', path: '/label-center', section: 'Warehouse Tools' })
    }
    items.push({ label: 'Label Station', path: '/label-station', section: 'Warehouse Tools' })
    items.push({ label: 'Label Station II', path: '/label-station-2', section: 'Warehouse Tools' })
  }

  if (showGradeResell) {
    items.push({ label: 'Grade & Resell SKUs', path: '/grade-resell-skus', section: 'Warehouse Tools' })
  }

  items.push(
    { label: 'Micro Tools', path: '/micro-tools', section: 'Warehouse Tools' },
    { label: 'Tracking Extractor', path: '/tracking-scanner', section: 'Warehouse Tools' },
    { label: 'Manifest Generator', path: '/manifest-generator', section: 'Warehouse Tools' },
  )
  if (showBinCounter) {
    items.push({ label: 'Bin Counter', path: '/bin-counter', section: 'Warehouse Tools' })
  }
  if (showPurchasePriceCatalog) {
    items.push({
      label: 'Purchase Price Catalog',
      path: '/catalog/purchase-price',
      section: 'Warehouse Tools',
    })
  }
  if (showGrCatalog) {
    items.push({
      label: 'GRS Catalog',
      path: '/catalog/gr',
      section: 'Warehouse Tools',
    })
  }
  if (showFbaOrderChecker) {
    items.push({ label: 'FBA Order Checker', path: '/fba-shipment-library', section: 'Warehouse Tools' })
  }
  if (showFreightClass) {
    items.push({
      label: 'Freight Class Calculator',
      path: '/freight-class-calculator',
      section: 'Warehouse Tools',
    })
  }
  if (showLabelFormatChecker) {
    items.push({
      label: 'SPD Label Format Checker',
      path: '/label-format-checker',
      section: 'Warehouse Tools',
    })
  }
  if (showLtlLabelFormatChecker) {
    items.push({
      label: 'LTL Label Format Checker',
      path: '/ltl-label-format-checker',
      section: 'Warehouse Tools',
    })
  }
  if (showDimensioner) {
    items.push({ label: 'Dimensioner', path: '/dimensioner', section: 'Warehouse Tools' })
  }

  if (showBcTools) {
    if (showFbaBoxContents) {
      items.push({ label: 'FBA Box Contents', path: '/fba-box-contents', section: 'BC Tools' })
    }
    items.push(
      { label: 'Product Catalog Formatter', path: '/product-catalog-formatter', section: 'BC Tools' },
    )
  }
  if (showStampCartonNumbers) {
    items.push({
      label: 'Stamp Carton Numbers',
      path: '/stamp-carton-numbers',
      section: 'BC Tools',
    })
  }
  if (showNsTool) {
    items.push({ label: 'NS Tool', path: '/ns-tool', section: 'BC Tools' })
  }
  if (showUggPivot) {
    items.push({ label: 'UGG Pivot', path: '/ugg-pivot', section: 'BC Tools' })
  }
  if (showPackListManifest) {
    items.push({
      label: 'Pack List and Manifest Generator',
      path: '/pack-list-and-manifest-generator',
      section: 'BC Tools',
    })
  }
  if (showMasterSheetTrimmer) {
    items.push({ label: 'Master Sheet Trimmer', path: '/master-sheet-trimmer', section: 'BC Tools' })
  }
  if (showShipmentManager) {
    items.push({ label: 'Shipment Manager', path: '/shipment-manager', section: 'BC Tools' })
  }

  items.push(
    { label: 'My Space', path: '/my-space', section: 'My Space' },
    { label: 'About', path: '/about', section: 'General' },
    { label: 'FAQ', path: '/faq', section: 'General' },
    { label: 'Feedback From Users', path: '/feedback', section: 'General' },
  )

  if (isSuperadmin) {
    items.push({ label: 'User Management', path: '/admin/users', section: 'General' })
  }
  if (showToolHealth) {
    items.push({ label: 'Tool Health', path: '/admin/tool-health', section: 'General' })
  }
  if (showSessionAudit) {
    items.push(
      { label: 'Live App Sessions', path: '/admin/live-sessions', section: 'General' },
      { label: 'Audit Log', path: '/admin/audit-log', section: 'General' },
    )
  }

  return items
}

export default function NavbarSearch() {
  const navigate = useNavigate()
  const { user: authUser } = useAuth()
  const { hasKeepaAccess, isWarehouseOnly, isSuperadmin, userInfo } = useUser()
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  const showAnalytics = canAccessWebAnalytics(userInfo?.email || authUser?.email)
  const showFbaBoxContents = canAccessFbaBoxContents(
    userInfo?.email || authUser?.email,
    isSuperadmin,
  )
  const showOldSkus = canAccessOldSkus(
    userInfo?.email || authUser?.email,
    isSuperadmin,
  )
  const showBcTools = canAccessBcTools(
    userInfo?.email || authUser?.email,
    isSuperadmin,
  )
  const showShipmentManager = canAccessShipmentManager(userInfo?.email || authUser?.email)
  const showFreightClass = canAccessFreightClassCalculator(
    userInfo?.email || authUser?.email,
    isSuperadmin,
  )
  const showDimensioner = canAccessDimensioner(
    userInfo?.email || authUser?.email,
    isSuperadmin,
  )
  const showFbaOrderChecker = canAccessFbaOrderChecker(
    userInfo?.email || authUser?.email,
    isSuperadmin,
  )
  const accountEmail = userInfo?.email || authUser?.email
  const showLabelCenter = isLabelCenterAvailable(accountEmail)
  const showNsTool = canAccessNsTool(accountEmail, isSuperadmin)
  const showUggPivot = canAccessUggPivot(accountEmail, isSuperadmin)
  const showPackListManifest = canAccessPackListManifest(accountEmail, isSuperadmin)
  const showMasterSheetTrimmer = canAccessMasterSheetTrimmer(accountEmail, isSuperadmin)
  const showSessionAudit = isSuperadmin
  const showToolHealth = canAccessToolHealth(accountEmail, isSuperadmin)
  const showLabelFormatChecker = canAccessLabelFormatChecker(accountEmail)
  const showLtlLabelFormatChecker = canAccessLtlLabelFormatChecker(
    accountEmail,
    isSuperadmin,
  )
  const showStampCartonNumbers = canAccessStampCartonNumbers(
    accountEmail,
    isSuperadmin,
  )
  const showBinCounter = canAccessBinCounter(accountEmail, isSuperadmin)
  const showPurchasePriceCatalog = canAccessPurchasePriceCatalog(
    accountEmail,
    isSuperadmin,
  )
  const showGrCatalog = canAccessGrCatalog(
    accountEmail,
    isSuperadmin,
  )
  const showGradeResell = canAccessGradeResell(accountEmail, isSuperadmin)

  const searchItems = useMemo(
    () =>
      buildSearchItems(
        hasKeepaAccess,
        isWarehouseOnly,
        isSuperadmin,
        showAnalytics,
        showFbaBoxContents,
        showOldSkus,
        showBcTools,
        showShipmentManager,
        showFreightClass,
        showDimensioner,
        showFbaOrderChecker,
        showLabelCenter,
        showNsTool,
        showUggPivot,
        showPackListManifest,
        showMasterSheetTrimmer,
        showSessionAudit,
        showToolHealth,
        showLabelFormatChecker,
        showLtlLabelFormatChecker,
        showStampCartonNumbers,
        showBinCounter,
        showPurchasePriceCatalog,
        showGrCatalog,
        showGradeResell,
      ),
    [hasKeepaAccess, isWarehouseOnly, isSuperadmin, showAnalytics, showFbaBoxContents, showOldSkus, showBcTools, showShipmentManager, showFreightClass, showDimensioner, showFbaOrderChecker, showLabelCenter, showNsTool, showUggPivot, showPackListManifest, showMasterSheetTrimmer, showSessionAudit, showToolHealth, showLabelFormatChecker, showLtlLabelFormatChecker, showStampCartonNumbers, showBinCounter, showPurchasePriceCatalog, showGrCatalog, showGradeResell],
  )

  const results = useMemo(() => {
    const trimmed = query.trim().toLowerCase()
    if (!trimmed) return []

    return searchItems.filter(
      (item) =>
        item.label.toLowerCase().includes(trimmed) ||
        item.section.toLowerCase().includes(trimmed),
    )
  }, [query, searchItems])

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false)
      }
    }

    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  const goTo = (path: string) => {
    navigate(path)
    setQuery('')
    setOpen(false)
  }

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault()
    if (results.length > 0) {
      goTo(results[0].path)
    }
  }

  return (
    <div ref={rootRef} className="relative w-full">
      <form onSubmit={handleSubmit}>
        <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3">
          <svg
            className="h-5 w-5 text-gray-400"
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 20 20"
            fill="currentColor"
            aria-hidden="true"
          >
            <path
              fillRule="evenodd"
              d="M8 4a4 4 0 100 8 4 4 0 000-8zM2 8a6 6 0 1110.89 3.476l4.817 4.817a1 1 0 01-1.414 1.414l-4.816-4.816A6 6 0 012 8z"
              clipRule="evenodd"
            />
          </svg>
        </div>
        <input
          type="search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            setOpen(true)
          }}
          onFocus={() => setOpen(true)}
          placeholder="Search pages..."
          aria-label="Search pages"
          aria-expanded={open && results.length > 0}
          aria-controls="navbar-search-results"
          className="block w-full rounded-lg border border-gray-200 bg-gray-50 py-2.5 pl-10 pr-3 text-sm text-gray-900 placeholder:text-gray-500 transition-colors focus:border-gray-300 focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#404040]/15 dark:border-border dark:bg-surface-muted dark:text-content dark:placeholder:text-content-muted dark:focus:border-border-strong dark:focus:bg-surface-elevated"
        />
      </form>

      {open && query.trim() && (
        <ul
          id="navbar-search-results"
          role="listbox"
          className="absolute left-0 right-0 top-full z-50 mt-1 max-h-72 overflow-y-auto rounded-lg border border-gray-200 bg-white py-1 shadow-lg dark:border-border dark:bg-surface-elevated"
        >
          {results.length === 0 ? (
            <li className="px-4 py-2.5 text-sm text-gray-500">No pages found</li>
          ) : (
            results.map((item) => (
              <li key={item.path} role="option">
                <button
                  type="button"
                  onClick={() => goTo(item.path)}
                  className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left text-sm hover:bg-gray-50"
                >
                  <span className="font-medium text-gray-900">{item.label}</span>
                  <span className="shrink-0 text-xs text-gray-500">{item.section}</span>
                </button>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  )
}
