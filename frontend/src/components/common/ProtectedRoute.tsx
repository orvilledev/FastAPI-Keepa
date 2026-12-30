import { Navigate } from 'react-router-dom'
import { useUser } from '../../contexts/UserContext'
import { canAccessWebAnalytics } from '../../lib/devFeatures'
import { canAccessFbaBoxContents } from '../../lib/fbaBoxContentsAccess'
import { canAccessOldSkus } from '../../lib/oldSkusAccess'
import { canAccessShipmentManager } from '../../lib/shipmentManagerAccess'
import { canAccessFbaOrderChecker } from '../../lib/fbaOrderCheckerAccess'
import { canAccessFreightClassCalculator } from '../../lib/freightClassAccess'
import { canAccessDimensioner } from '../../lib/dimensionerAccess'
import { canAccessNsTool } from '../../lib/nsToolAccess'
import { canAccessUggPivot } from '../../lib/uggPivotAccess'
import { canAccessPackListManifest } from '../../lib/packListManifestAccess'
import { canAccessMasterSheetTrimmer } from '../../lib/masterSheetTrimmerAccess'
import { canAccessToolHealth } from '../../lib/toolHealthAccess'
import { canAccessTeamChat } from '../../lib/teamChatAccess'
import { canAccessLabelFormatChecker } from '../../lib/labelFormatCheckerAccess'
import { canAccessLtlLabelFormatChecker } from '../../lib/ltlLabelFormatCheckerAccess'
import { canAccessStampCartonNumbers } from '../../lib/stampCartonNumbersAccess'
import { canAccessBinCounter } from '../../lib/binCounterAccess'
import { canAccessPurchasePriceCatalog } from '../../lib/purchasePriceCatalogAccess'
import { canAccessGrCatalog } from '../../lib/grCatalogAccess'
import { canAccessGradeResell } from '../../lib/gradeResellAccess'

interface ProtectedRouteProps {
  children: React.ReactNode
  requireKeepaAccess?: boolean
  requireLabelStationAccess?: boolean
  requireAnalyticsAccess?: boolean
  requireFbaBoxContentsAccess?: boolean
  requireOldSkusAccess?: boolean
  requireShipmentManagerAccess?: boolean
  requireFreightClassAccess?: boolean
  requireDimensionerAccess?: boolean
  requireFbaOrderCheckerAccess?: boolean
  requireNsToolAccess?: boolean
  requireUggPivotAccess?: boolean
  requirePackListManifestAccess?: boolean
  requireMasterSheetTrimmerAccess?: boolean
  requireToolHealthAccess?: boolean
  requireTeamChatAccess?: boolean
  requireLabelFormatCheckerAccess?: boolean
  requireLtlLabelFormatCheckerAccess?: boolean
  requireStampCartonNumbersAccess?: boolean
  requireBinCounterAccess?: boolean
  requirePurchasePriceCatalogAccess?: boolean
  requireGrCatalogAccess?: boolean
  requireGradeResellAccess?: boolean
  requireSuperadmin?: boolean
}

export default function ProtectedRoute({
  children,
  requireKeepaAccess = false,
  requireLabelStationAccess = false,
  requireAnalyticsAccess = false,
  requireFbaBoxContentsAccess = false,
  requireOldSkusAccess = false,
  requireShipmentManagerAccess = false,
  requireFreightClassAccess = false,
  requireDimensionerAccess = false,
  requireFbaOrderCheckerAccess = false,
  requireNsToolAccess = false,
  requireUggPivotAccess = false,
  requirePackListManifestAccess = false,
  requireMasterSheetTrimmerAccess = false,
  requireToolHealthAccess = false,
  requireTeamChatAccess = false,
  requireLabelFormatCheckerAccess = false,
  requireLtlLabelFormatCheckerAccess = false,
  requireStampCartonNumbersAccess = false,
  requireBinCounterAccess = false,
  requirePurchasePriceCatalogAccess = false,
  requireGrCatalogAccess = false,
  requireGradeResellAccess = false,
  requireSuperadmin = false,
}: ProtectedRouteProps) {
  const {
    hasKeepaAccess,
    hasLabelStationAccess,
    isWarehouseOnly,
    isSuperadmin,
    userInfoLoading,
    userInfo,
    authUser,
  } = useUser()

  // Wait for profile bootstrap before enforcing access checks on refresh.
  // Without this guard, Keepa-protected routes can briefly redirect to
  // /dashboard before userInfo arrives.
  if (!userInfo || userInfoLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="w-8 h-8 border-4 border-[#404040] border-t-transparent rounded-full animate-spin"></div>
      </div>
    )
  }

  if (requireKeepaAccess && !hasKeepaAccess) {
    return <Navigate to={isWarehouseOnly ? '/label-station' : '/dashboard'} replace />
  }

  if (requireLabelStationAccess && !hasLabelStationAccess) {
    return <Navigate to="/dashboard" replace />
  }

  if (requireAnalyticsAccess) {
    const email = userInfo.email || authUser?.email || null
    if (!canAccessWebAnalytics(email)) {
      return <Navigate to="/dashboard" replace />
    }
  }

  if (requireFbaBoxContentsAccess) {
    const email = userInfo.email || authUser?.email || null
    if (!canAccessFbaBoxContents(email, isSuperadmin)) {
      return <Navigate to={isWarehouseOnly ? '/label-station' : '/dashboard'} replace />
    }
  }

  if (requireOldSkusAccess) {
    const email = userInfo.email || authUser?.email || null
    if (!canAccessOldSkus(email, isSuperadmin)) {
      return <Navigate to={isWarehouseOnly ? '/label-station' : '/dashboard'} replace />
    }
  }

  if (requireShipmentManagerAccess) {
    const email = userInfo.email || authUser?.email || null
    if (!canAccessShipmentManager(email)) {
      return <Navigate to={isWarehouseOnly ? '/label-station' : '/dashboard'} replace />
    }
  }

  if (requireFbaOrderCheckerAccess) {
    const email = userInfo.email || authUser?.email || null
    if (!canAccessFbaOrderChecker(email, isSuperadmin)) {
      return <Navigate to={isWarehouseOnly ? '/label-station' : '/dashboard'} replace />
    }
  }

  if (requireFreightClassAccess) {
    const email = userInfo.email || authUser?.email || null
    if (!canAccessFreightClassCalculator(email, isSuperadmin)) {
      return <Navigate to={isWarehouseOnly ? '/label-station' : '/dashboard'} replace />
    }
  }

  if (requireDimensionerAccess) {
    const email = userInfo.email || authUser?.email || null
    if (!canAccessDimensioner(email, isSuperadmin)) {
      return <Navigate to={isWarehouseOnly ? '/label-station' : '/dashboard'} replace />
    }
  }

  if (requireNsToolAccess) {
    const email = userInfo.email || authUser?.email || null
    if (!canAccessNsTool(email, isSuperadmin)) {
      return <Navigate to={isWarehouseOnly ? '/label-station' : '/dashboard'} replace />
    }
  }

  if (requireUggPivotAccess) {
    const email = userInfo.email || authUser?.email || null
    if (!canAccessUggPivot(email, isSuperadmin)) {
      return <Navigate to={isWarehouseOnly ? '/label-station' : '/dashboard'} replace />
    }
  }

  if (requirePackListManifestAccess) {
    const email = userInfo.email || authUser?.email || null
    if (!canAccessPackListManifest(email, isSuperadmin)) {
      return <Navigate to={isWarehouseOnly ? '/label-station' : '/dashboard'} replace />
    }
  }

  if (requireMasterSheetTrimmerAccess) {
    const email = userInfo.email || authUser?.email || null
    if (!canAccessMasterSheetTrimmer(email, isSuperadmin)) {
      return <Navigate to={isWarehouseOnly ? '/label-station' : '/dashboard'} replace />
    }
  }

  if (requireToolHealthAccess) {
    const email = userInfo.email || authUser?.email || null
    if (!canAccessToolHealth(email, isSuperadmin)) {
      return <Navigate to={isWarehouseOnly ? '/label-station' : '/dashboard'} replace />
    }
  }

  if (requireTeamChatAccess) {
    const email = userInfo.email || authUser?.email || null
    if (!canAccessTeamChat(email, isSuperadmin)) {
      return <Navigate to={isWarehouseOnly ? '/label-station' : '/dashboard'} replace />
    }
  }

  if (requireLabelFormatCheckerAccess) {
    const email = userInfo.email || authUser?.email || null
    if (!canAccessLabelFormatChecker(email)) {
      return <Navigate to={isWarehouseOnly ? '/label-station' : '/dashboard'} replace />
    }
  }

  if (requireLtlLabelFormatCheckerAccess) {
    const email = userInfo.email || authUser?.email || null
    if (!canAccessLtlLabelFormatChecker(email, isSuperadmin)) {
      return <Navigate to={isWarehouseOnly ? '/label-station' : '/dashboard'} replace />
    }
  }

  if (requireStampCartonNumbersAccess) {
    const email = userInfo.email || authUser?.email || null
    if (!canAccessStampCartonNumbers(email, isSuperadmin)) {
      return <Navigate to={isWarehouseOnly ? '/label-station' : '/dashboard'} replace />
    }
  }

  if (requireBinCounterAccess) {
    const email = userInfo.email || authUser?.email || null
    if (!canAccessBinCounter(email, isSuperadmin)) {
      return <Navigate to={isWarehouseOnly ? '/label-station' : '/dashboard'} replace />
    }
  }

  if (requirePurchasePriceCatalogAccess) {
    const email = userInfo.email || authUser?.email || null
    if (!canAccessPurchasePriceCatalog(email, isSuperadmin)) {
      return <Navigate to={isWarehouseOnly ? '/label-station' : '/dashboard'} replace />
    }
  }

  if (requireGrCatalogAccess) {
    const email = userInfo.email || authUser?.email || null
    if (!canAccessGrCatalog(email, isSuperadmin)) {
      return <Navigate to={isWarehouseOnly ? '/label-station' : '/dashboard'} replace />
    }
  }

  if (requireGradeResellAccess) {
    const email = userInfo.email || authUser?.email || null
    if (!canAccessGradeResell(email, isSuperadmin)) {
      return <Navigate to={isWarehouseOnly ? '/label-station' : '/dashboard'} replace />
    }
  }

  if (requireSuperadmin && !isSuperadmin) {
    return <Navigate to={isWarehouseOnly ? '/label-station' : '/dashboard'} replace />
  }

  return <>{children}</>
}
