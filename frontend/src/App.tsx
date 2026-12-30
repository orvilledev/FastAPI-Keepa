import {
  BrowserRouter,
  HashRouter,
  Routes,
  Route,
  Navigate,
  useParams,
  useLocation,
  useNavigate,
} from 'react-router-dom'
import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import { UserProvider, useUser } from './contexts/UserContext'
import { ThemeProvider } from './contexts/ThemeContext'
import { TrackingScanProvider } from './contexts/TrackingScanContext'
import { ToolBookmarksProvider } from './contexts/ToolBookmarksContext'
import Layout from './components/layout/Layout'
import ProtectedRoute from './components/common/ProtectedRoute'
import WarehouseRouteGuard from './components/common/WarehouseRouteGuard'
import MfaGate from './components/auth/MfaGate'
import NightlyStationLogout from './components/auth/NightlyStationLogout'
import About from './components/About'
import Maintenance from './components/Maintenance'
import DesktopUpdateOverlay from './components/desktop/DesktopUpdateOverlay'
import PresenceHeartbeat from './components/admin/PresenceHeartbeat'
import { authApi, systemApi } from './services/api'
import { fetchMfaStatus, isMfaIdleReverifyDue, recordMfaActivity, shouldShowMfaSetup, shouldShowMfaVerify, shouldSkipMfaForEmail } from './lib/mfa'
import { getLastPrivatePath, getCurrentRememberedPath, isLabelCenterAvailable, setLastPrivatePath } from './lib/privatePath'
import { WAREHOUSE_HOME_PATH, isWarehouseAllowedPath } from './constants/warehouseAccess'
import { isDevAuthBypass } from './lib/devAuth'
import { isTeamChatPopoutRoute } from './lib/teamChatWindow'

// Lazy load page components for code splitting (About is eager so its chunk cannot 404 behind stale CDN/cache)
const Landing = lazy(() => import('./components/Landing'))
const Login = lazy(() => import('./components/auth/Login'))
const MfaSetup = lazy(() => import('./components/auth/MfaSetup'))
const MfaVerify = lazy(() => import('./components/auth/MfaVerify'))
const ResetPassword = lazy(() => import('./components/auth/ResetPassword'))
const Dashboard = lazy(() => import('./components/dashboard/Dashboard'))
const JobList = lazy(() => import('./components/jobs/JobList'))
const JobDetail = lazy(() => import('./components/jobs/JobDetail'))
const CreateJob = lazy(() => import('./components/jobs/CreateJob'))
const DNKDailyRun = lazy(() => import('./components/jobs/DNKDailyRun'))
const CLKDailyRun = lazy(() => import('./components/jobs/CLKDailyRun'))
const OBZDailyRun = lazy(() => import('./components/jobs/OBZDailyRun'))
const REFDailyRun = lazy(() => import('./components/jobs/REFDailyRun'))
const BORDailyRun = lazy(() => import('./components/jobs/BORDailyRun'))
const SFFDailyRun = lazy(() => import('./components/jobs/SFFDailyRun'))
const TEVDailyRun = lazy(() => import('./components/jobs/TEVDailyRun'))
const CHADailyRun = lazy(() => import('./components/jobs/CHADailyRun'))
const JFSDailyRun = lazy(() => import('./components/jobs/JFSDailyRun'))
const DailyRunsMenu = lazy(() => import('./components/jobs/DailyRunsMenu'))
const ReportView = lazy(() => import('./components/reports/ReportView'))
const UPCManagement = lazy(() => import('./components/upcs/UPCManagement'))
const ManageUPCsHub = lazy(() => import('./components/upcs/ManageUPCsHub'))
const MAPManagement = lazy(() => import('./components/map/MAPManagement'))
const SellerList = lazy(() => import('./components/sellers/SellerList'))
const MySpacePage = lazy(() => import('./components/myspace/MySpacePage'))
const EmailList = lazy(() => import('./components/email/EmailList'))
const HowToGuide = lazy(() => import('./components/tools/PublicTools'))
const JobAids = lazy(() => import('./components/tools/JobAids'))
const MicroTools = lazy(() => import('./components/tools/MicroTools'))
const TrackingScanner = lazy(() => import('./components/scanner/TrackingScanner'))
const ManifestGenerator = lazy(() => import('./components/tools/ManifestGenerator'))
const PackListManifestGenerator = lazy(() => import('./components/tools/PackListManifestGenerator'))
const ProductCatalogFormatter = lazy(() => import('./components/tools/ProductCatalogFormatter'))
const LabelFormatChecker = lazy(() => import('./components/tools/LabelFormatChecker'))
const LtlLabelFormatChecker = lazy(() => import('./components/tools/LtlLabelFormatChecker'))
const KeepaColumnChecker = lazy(() => import('./components/tools/KeepaColumnChecker'))
const NsTool = lazy(() => import('./components/tools/NsTool'))
const UggPivot = lazy(() => import('./components/tools/UggPivot'))
const MasterSheetTrimmer = lazy(() => import('./components/tools/MasterSheetTrimmer'))
const FbaBoxContents = lazy(() => import('./components/tools/FbaBoxContents'))
const StampCartonNumbers = lazy(() => import('./components/tools/StampCartonNumbers'))
const FbaShipmentLibrary = lazy(() => import('./components/tools/FbaShipmentLibrary'))
const BinCounter = lazy(() => import('./components/tools/BinCounter'))
const ShipmentManager = lazy(() => import('./components/tools/ShipmentManager'))
const RegisterShipmentPage = lazy(() => import('./components/tools/RegisterShipmentPage'))
const ShipToFixPage = lazy(() => import('./components/tools/ShipToFixPage'))
const ShipmentDetail = lazy(() => import('./components/tools/ShipmentDetail'))
const FreightClassCalculator = lazy(() => import('./components/tools/FreightClassCalculator'))
const DimensionerScans = lazy(() => import('./components/tools/DimensionerScans'))
const LabelCenter = lazy(() => import('./components/scanner/LabelCenter'))
const LabelStation = lazy(() => import('./components/scanner/LabelStation'))
const LabelStation2 = lazy(() => import('./components/scanner/LabelStation2'))
const GradeResellSkus = lazy(() => import('./components/scanner/GradeResellSkus'))
const Notifications = lazy(() => import('./components/notifications/Notifications'))
const UserManagement = lazy(() => import('./components/admin/UserManagement'))
const LiveAppSessions = lazy(() => import('./components/admin/LiveAppSessions'))
const AuditLog = lazy(() => import('./components/admin/AuditLog'))
const ToolHealth = lazy(() => import('./components/admin/ToolHealth'))
const Feedback = lazy(() => import('./components/feedback/Feedback'))
const TeamChat = lazy(() => import('./components/chat/TeamChat'))
const TeamChatPopout = lazy(() => import('./components/chat/TeamChatPopout'))
const OffPriceAnalytics = lazy(() => import('./components/analytics/OffPriceAnalytics'))
const ShipToAddressesPage = lazy(() => import('./components/catalog/ShipToAddressesPage'))
const OldSkusCatalogPage = lazy(() => import('./components/catalog/OldSkusCatalogPage'))
const PurchasePriceCatalogPage = lazy(() => import('./components/catalog/PurchasePriceCatalogPage'))

/** Packaged Electron loads `index.html` over `file:`; BrowserRouter cannot match routes there. */
function AppRouter({ children }: { children: ReactNode }) {
  const useHash = typeof window !== 'undefined' && window.location.protocol === 'file:'
  if (useHash) {
    return <HashRouter>{children}</HashRouter>
  }
  return <BrowserRouter>{children}</BrowserRouter>
}

// Loading spinner component
function LoadingSpinner() {
  return (
    <div
      className="min-h-screen flex items-center justify-center app-page-bg"
      style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
    >
      <div className="flex flex-col items-center space-y-4" style={{ textAlign: 'center' }}>
        <div
          className="w-12 h-12 border-4 border-[#404040] dark:border-slate-400 border-t-transparent rounded-full animate-spin"
          style={{
            width: 48,
            height: 48,
            border: '4px solid #404040',
            borderTopColor: 'transparent',
            borderRadius: '9999px',
          }}
        />
        <div className="text-gray-600 dark:text-slate-400" style={{ color: '#4b5563', fontSize: 14 }}>
          Loading...
        </div>
      </div>
    </div>
  )
}

/** Sends signed-in users to the correct post-login step (MFA setup, verify, or home). */
function AuthenticatedEntryRedirect() {
  const { authUser, authLoading, isWarehouseOnly, userInfoLoading } = useUser()
  const [target, setTarget] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    if (authLoading || !authUser) return

    const fallbackTimer = window.setTimeout(() => {
      if (!cancelled) setTarget((prev) => prev ?? '/dashboard')
    }, 12_000)

    void shouldSkipMfaForEmail(authUser.email)
      .then((skipMfa) => {
        if (cancelled) return
        if (skipMfa) {
          setTarget(WAREHOUSE_HOME_PATH)
          return
        }
        return fetchMfaStatus().then((status) => {
          if (cancelled) return
          if (shouldShowMfaSetup(status)) setTarget('/mfa/setup')
          else if (shouldShowMfaVerify(status)) setTarget('/mfa/verify')
          else setTarget('/dashboard')
        })
      })
      .catch(() => {
        if (!cancelled) setTarget('/mfa/setup')
      })

    return () => {
      cancelled = true
      window.clearTimeout(fallbackTimer)
    }
  }, [authUser, authLoading])

  if (authLoading || !authUser || !target || (userInfoLoading && target === '/dashboard')) {
    return <LoadingSpinner />
  }

  let destination = isWarehouseOnly ? WAREHOUSE_HOME_PATH : target
  const lastPrivatePath = getLastPrivatePath()
  if (
    !isWarehouseOnly &&
    destination === '/dashboard' &&
    lastPrivatePath &&
    lastPrivatePath !== '/'
  ) {
    destination = lastPrivatePath
  }
  return <Navigate to={destination} replace />
}

/** Logged-in users hitting / are sent through MFA checks first. */
function PublicHome() {
  const { authUser } = useUser()
  if (authUser) {
    return <AuthenticatedEntryRedirect />
  }
  return <Landing />
}

/** Logged-in users are redirected away from guest-only routes (login/signup). */
function GuestRoute({ children }: { children: React.ReactNode }) {
  const { authUser } = useUser()
  const location = useLocation()
  // Let Login finish MFA routing after signInWithPassword; redirecting here caused dashboard/API races and sign-out.
  if (authUser && location.pathname !== '/login') {
    return <AuthenticatedEntryRedirect />
  }
  return <>{children}</>
}

/**
 * Redirect helper for the legacy `/daily-run/uploaded/:vendor` route. Import
 * and API runs were merged into a single per-vendor page (`/daily-run/:vendor`),
 * but old bookmarks / emails should still resolve to the new location.
 */
function UploadedVendorRedirect() {
  const { vendor } = useParams<{ vendor: string }>()
  const target = vendor ? `/daily-run/${vendor.toLowerCase()}` : '/daily-run'
  return <Navigate to={target} replace />
}

/**
 * Wraps all authenticated app pages in the main layout; sends guests to the
 * landing page. TrackingScanProvider lives here — above the routed Outlet — so
 * an in-browser Tracking Extractor scan keeps running and its progress/results
 * survive navigation between pages (it only unmounts on logout).
 */
/**
 * Tracks user activity inside the authenticated app and forces a TOTP re-verify
 * after the idle limit (default 48h). Only mounted once MFA has fully passed.
 */
function IdleMfaGuard() {
  const navigate = useNavigate()
  const { authUser, userInfo } = useUser()

  useEffect(() => {
    if (isDevAuthBypass()) return
    let cancelled = false
    let cleanup: (() => void) | undefined

    const run = async () => {
      if (userInfo?.mfa_exempt) return
      if (await shouldSkipMfaForEmail(authUser?.email)) return
      if (cancelled) return

      let lastWrite = 0
      const onActivity = () => {
        const now = Date.now()
        // Throttle writes; we only need minute-level resolution for a 48h window.
        if (now - lastWrite > 30_000) {
          lastWrite = now
          recordMfaActivity(now)
        }
      }
      const events: Array<keyof WindowEventMap> = ['mousedown', 'keydown', 'scroll', 'touchstart', 'click']
      events.forEach((event) => window.addEventListener(event, onActivity, { passive: true }))

      const check = () => {
        if (isMfaIdleReverifyDue()) {
          navigate('/mfa/verify?reason=idle', { replace: true })
        }
      }
      const interval = window.setInterval(check, 60_000)
      window.addEventListener('focus', check)
      document.addEventListener('visibilitychange', check)
      check()

      cleanup = () => {
        events.forEach((event) => window.removeEventListener(event, onActivity))
        window.clearInterval(interval)
        window.removeEventListener('focus', check)
        document.removeEventListener('visibilitychange', check)
      }
    }

    void run()

    return () => {
      cancelled = true
      cleanup?.()
    }
  }, [navigate, authUser?.email, userInfo?.mfa_exempt])

  return null
}

function ChatPopoutRoute() {
  const { authUser, authLoading } = useUser()
  if (authLoading) return <LoadingSpinner />
  if (!authUser) return <Navigate to="/login" replace />
  return (
    <MfaGate>
      <IdleMfaGuard />
      <ProtectedRoute requireTeamChatAccess={true}>
        <TeamChatPopout />
      </ProtectedRoute>
    </MfaGate>
  )
}

function PrivateLayout() {
  const { authUser } = useUser()
  if (!authUser) {
    return <Navigate to="/" replace />
  }
  return (
    <MfaGate>
      <IdleMfaGuard />
      <NightlyStationLogout />
      <TrackingScanProvider>
        <WarehouseRouteGuard>
          <Layout />
        </WarehouseRouteGuard>
      </TrackingScanProvider>
    </MfaGate>
  )
}

/** Remembers the last in-app private URL for refresh recovery. */
function RememberLastPrivatePath() {
  const { authUser, isWarehouseOnly, userInfo } = useUser()
  const location = useLocation()

  useEffect(() => {
    if (!authUser) return
    const routePath = getCurrentRememberedPath().split('?')[0]
    const isGuestRoute =
      routePath === '/' ||
      routePath === '/login' ||
      routePath === '/signup' ||
      routePath === '/reset-password' ||
      routePath === '/mfa/setup' ||
      routePath === '/mfa/verify'
    if (isGuestRoute) return
    if (isWarehouseOnly && !isWarehouseAllowedPath(routePath, userInfo?.email || authUser?.email)) return
    if (isTeamChatPopoutRoute(routePath)) return
    setLastPrivatePath(getCurrentRememberedPath())
  }, [authUser, isWarehouseOnly, userInfo?.email, location.pathname, location.search, location.hash])

  return null
}

// Inner app component that uses the user context
const MAINTENANCE_AUTH_PATHS = new Set(['/login', '/reset-password', '/mfa/setup', '/mfa/verify'])

function AppRoutes() {
  const { authLoading, authUser, userInfoLoading, isSuperadmin, userInfo } = useUser()
  const location = useLocation()
  const [maintenanceMode, setMaintenanceMode] = useState(false)
  const [maintenanceMessage, setMaintenanceMessage] = useState<string>('')
  const [maintenanceExpectedEndAt, setMaintenanceExpectedEndAt] = useState<string | null>(null)
  const [maintenanceDurationHours, setMaintenanceDurationHours] = useState<number | null>(null)
  const [maintenanceChecked, setMaintenanceChecked] = useState(false)
  const [maintenanceBypass, setMaintenanceBypass] = useState(false)
  const [bypassChecked, setBypassChecked] = useState(false)

  useEffect(() => {
    let active = true
    const STARTUP_TIMEOUT_MS = 8_000

    const loadMaintenanceStatus = async () => {
      try {
        const status = await Promise.race([
          systemApi.getMaintenanceStatus(),
          new Promise<never>((_, reject) =>
            window.setTimeout(() => reject(new Error('maintenance status timeout')), STARTUP_TIMEOUT_MS)
          ),
        ])
        if (!active) return
        setMaintenanceMode(Boolean(status.maintenance_mode))
        setMaintenanceMessage((status.effective_message || status.message || '').trim())
        setMaintenanceExpectedEndAt(status.expected_end_at || null)
        setMaintenanceDurationHours(
          typeof status.duration_hours === 'number' ? status.duration_hours : null
        )
      } catch {
        if (!active) return
        setMaintenanceMode(false)
        setMaintenanceMessage('')
        setMaintenanceExpectedEndAt(null)
        setMaintenanceDurationHours(null)
      } finally {
        if (active) setMaintenanceChecked(true)
      }
    }
    void loadMaintenanceStatus()
    const interval = setInterval(() => void loadMaintenanceStatus(), 60_000)
    return () => {
      active = false
      clearInterval(interval)
    }
  }, [])

  useEffect(() => {
    if (!maintenanceMode || !authUser) {
      setMaintenanceBypass(false)
      setBypassChecked(true)
      return
    }
    if (userInfoLoading) return
    if (isSuperadmin) {
      setMaintenanceBypass(true)
      setBypassChecked(true)
      return
    }

    let active = true
    const check = async (initial: boolean) => {
      if (initial) setBypassChecked(false)
      try {
        const data = await authApi.getMaintenanceBypassAccess()
        if (!active) return
        setMaintenanceBypass(Boolean(data.allowed))
      } catch {
        if (!active) return
        setMaintenanceBypass(false)
      } finally {
        if (active) setBypassChecked(true)
      }
    }
    void check(true)
    const interval = window.setInterval(() => void check(false), 60_000)
    return () => {
      active = false
      window.clearInterval(interval)
    }
  }, [maintenanceMode, authUser, userInfoLoading, isSuperadmin])

  if (authLoading || !maintenanceChecked) {
    return <LoadingSpinner />
  }

  const onMaintenanceAuthRoute = MAINTENANCE_AUTH_PATHS.has(location.pathname)
  const waitingForBypass =
    maintenanceMode &&
    Boolean(authUser) &&
    !onMaintenanceAuthRoute &&
    (userInfoLoading || !bypassChecked)
  if (waitingForBypass) {
    return <LoadingSpinner />
  }

  const canPassMaintenance =
    Boolean(authUser) && !userInfoLoading && (isSuperadmin || maintenanceBypass)
  if (maintenanceMode && !onMaintenanceAuthRoute && !canPassMaintenance) {
    return (
      <Maintenance
        message={maintenanceMessage}
        expectedEndAt={maintenanceExpectedEndAt}
        durationHours={maintenanceDurationHours}
        showStaffSignIn={!authUser}
        signedInBlocked={Boolean(authUser)}
      />
    )
  }

  return (
    <>
      <RememberLastPrivatePath />
      <Suspense fallback={<LoadingSpinner />}>
        <Routes>
        <Route path="/reset-password" element={<ResetPassword />} />

        <Route path="/" element={<PublicHome />} />
        <Route
          path="/login"
          element={
            <GuestRoute>
              <Login />
            </GuestRoute>
          }
        />
        <Route
          path="/mfa/setup"
          element={
            <MfaGate requireFullAuth={false}>
              <MfaSetup />
            </MfaGate>
          }
        />
        <Route
          path="/mfa/verify"
          element={
            <MfaGate requireFullAuth={false}>
              <MfaVerify />
            </MfaGate>
          }
        />
        <Route path="/notes-popout" element={<Navigate to="/dashboard" replace />} />
        <Route path="/chat-popout" element={<ChatPopoutRoute />} />

        <Route element={<PrivateLayout />}>
          <Route path="dashboard" element={<Dashboard />} />
          <Route path="about" element={<About />} />
          <Route path="feedback" element={<Feedback />} />
          <Route path="chat" element={<ProtectedRoute requireTeamChatAccess={true}><TeamChat /></ProtectedRoute>} />
          <Route path="dev-md" element={<Navigate to="/dashboard" replace />} />

          <Route path="jobs" element={<ProtectedRoute requireKeepaAccess={true}><JobList /></ProtectedRoute>} />
          <Route path="jobs/new" element={<ProtectedRoute requireKeepaAccess={true}><CreateJob /></ProtectedRoute>} />
          <Route path="jobs/:jobId" element={<ProtectedRoute requireKeepaAccess={true}><JobDetail /></ProtectedRoute>} />
          <Route path="reports/:jobId" element={<ProtectedRoute requireKeepaAccess={true}><ReportView /></ProtectedRoute>} />
          <Route path="manage-upcs" element={<ProtectedRoute requireKeepaAccess={true}><ManageUPCsHub /></ProtectedRoute>} />
          <Route path="upcs" element={<ProtectedRoute requireKeepaAccess={true}><UPCManagement /></ProtectedRoute>} />
          <Route path="clk-upcs" element={<Navigate to="/upcs?category=clk" replace />} />
          <Route path="map" element={<ProtectedRoute requireKeepaAccess={true}><MAPManagement /></ProtectedRoute>} />
          <Route path="vendor-list" element={<Navigate to="/seller-list" replace />} />
          <Route path="seller-list" element={<ProtectedRoute requireKeepaAccess={true}><SellerList /></ProtectedRoute>} />
          <Route path="email-list" element={<ProtectedRoute requireKeepaAccess={true}><EmailList /></ProtectedRoute>} />
          <Route path="ship-to-addresses" element={<ProtectedRoute requireKeepaAccess={true}><ShipToAddressesPage /></ProtectedRoute>} />
          <Route path="catalog/old-skus" element={<ProtectedRoute requireOldSkusAccess={true}><OldSkusCatalogPage /></ProtectedRoute>} />
          <Route
            path="catalog/purchase-price"
            element={
              <ProtectedRoute requirePurchasePriceCatalogAccess={true}>
                <PurchasePriceCatalogPage />
              </ProtectedRoute>
            }
          />
          {/* GRS Catalog now lives inside Grade & Resell SKUs; keep old links working. */}
          <Route path="catalog/gr" element={<Navigate to="/grade-resell-skus" replace />} />
          <Route path="daily-run" element={<ProtectedRoute requireKeepaAccess={true}><DailyRunsMenu /></ProtectedRoute>} />
          <Route path="daily-run/api" element={<Navigate to="/daily-run" replace />} />
          <Route path="daily-run/uploaded" element={<Navigate to="/daily-run" replace />} />
          <Route path="daily-run/uploaded/:vendor" element={<UploadedVendorRedirect />} />
          <Route path="daily-run/dnk" element={<ProtectedRoute requireKeepaAccess={true}><DNKDailyRun /></ProtectedRoute>} />
          <Route path="daily-run/clk" element={<ProtectedRoute requireKeepaAccess={true}><CLKDailyRun /></ProtectedRoute>} />
          <Route path="daily-run/obz" element={<ProtectedRoute requireKeepaAccess={true}><OBZDailyRun /></ProtectedRoute>} />
          <Route path="daily-run/ref" element={<ProtectedRoute requireKeepaAccess={true}><REFDailyRun /></ProtectedRoute>} />
          <Route path="daily-run/bor" element={<ProtectedRoute requireKeepaAccess={true}><BORDailyRun /></ProtectedRoute>} />
          <Route path="daily-run/sff" element={<ProtectedRoute requireKeepaAccess={true}><SFFDailyRun /></ProtectedRoute>} />
          <Route path="daily-run/tev" element={<ProtectedRoute requireKeepaAccess={true}><TEVDailyRun /></ProtectedRoute>} />
          <Route path="daily-run/cha" element={<ProtectedRoute requireKeepaAccess={true}><CHADailyRun /></ProtectedRoute>} />
          <Route path="daily-run/jfs" element={<ProtectedRoute requireKeepaAccess={true}><JFSDailyRun /></ProtectedRoute>} />
          <Route path="daily-run/calendar" element={<Navigate to="/dashboard" replace />} />

          <Route path="reminders" element={<Navigate to="/dashboard" replace />} />
          <Route path="my-space" element={<MySpacePage />} />
          <Route path="my-space/notes" element={<Navigate to="/my-space" replace />} />
          <Route path="notifications" element={<Notifications />} />
          <Route path="howtoguide" element={<HowToGuide />} />
          <Route path="trainings" element={<Navigate to="/howtoguide" replace />} />
          <Route path="faq" element={<JobAids />} />
          <Route path="micro-tools" element={<MicroTools />} />
          <Route path="keepa-import-export" element={<Navigate to="/dashboard" replace />} />
          <Route path="tracking-scanner" element={<TrackingScanner />} />
          <Route path="fnsku-labels" element={<Navigate to="/dashboard" replace />} />
          <Route path="fnsku-pack-station" element={<Navigate to="/dashboard" replace />} />
          <Route path="fnsku-box-pivot" element={<Navigate to="/dashboard" replace />} />
          <Route
            path="fba-box-contents"
            element={
              <ProtectedRoute requireFbaBoxContentsAccess={true}>
                <FbaBoxContents />
              </ProtectedRoute>
            }
          />
          <Route
            path="stamp-carton-numbers"
            element={
              <ProtectedRoute requireStampCartonNumbersAccess={true}>
                <StampCartonNumbers />
              </ProtectedRoute>
            }
          />
          <Route
            path="fba-shipment-library"
            element={
              <ProtectedRoute requireFbaOrderCheckerAccess={true}>
                <FbaShipmentLibrary />
              </ProtectedRoute>
            }
          />
          <Route path="manifest-generator" element={<ManifestGenerator />} />
          <Route path="product-catalog-formatter" element={<ProductCatalogFormatter />} />
          <Route
            path="label-format-checker"
            element={
              <ProtectedRoute requireLabelFormatCheckerAccess={true}>
                <LabelFormatChecker />
              </ProtectedRoute>
            }
          />
          <Route
            path="ltl-label-format-checker"
            element={
              <ProtectedRoute requireLtlLabelFormatCheckerAccess={true}>
                <LtlLabelFormatChecker />
              </ProtectedRoute>
            }
          />
          <Route path="keepa-column-checker" element={<KeepaColumnChecker />} />
          <Route
            path="ns-tool"
            element={
              <ProtectedRoute requireNsToolAccess={true}>
                <NsTool />
              </ProtectedRoute>
            }
          />
          <Route
            path="ugg-pivot"
            element={
              <ProtectedRoute requireUggPivotAccess={true}>
                <UggPivot />
              </ProtectedRoute>
            }
          />
          <Route
            path="pack-list-and-manifest-generator"
            element={
              <ProtectedRoute requirePackListManifestAccess={true}>
                <PackListManifestGenerator />
              </ProtectedRoute>
            }
          />
          <Route
            path="master-sheet-trimmer"
            element={
              <ProtectedRoute requireMasterSheetTrimmerAccess={true}>
                <MasterSheetTrimmer />
              </ProtectedRoute>
            }
          />
          <Route path="excel-performance-analyzer" element={<Navigate to="/dashboard" replace />} />
          <Route path="buy-box" element={<Navigate to="/dashboard" replace />} />
          <Route path="dnk-all-inventory" element={<Navigate to="/dashboard" replace />} />
          <Route
            path="bin-counter"
            element={
              <ProtectedRoute requireBinCounterAccess={true}>
                <BinCounter />
              </ProtectedRoute>
            }
          />
          <Route
            path="shipment-manager"
            element={
              <ProtectedRoute requireShipmentManagerAccess={true}>
                <ShipmentManager />
              </ProtectedRoute>
            }
          />
          <Route
            path="shipment-manager/register"
            element={
              <ProtectedRoute requireShipmentManagerAccess={true}>
                <RegisterShipmentPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="shipment-manager/fix-ship-to"
            element={
              <ProtectedRoute requireShipmentManagerAccess={true}>
                <ShipToFixPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="shipment-manager/:shipmentId"
            element={
              <ProtectedRoute requireShipmentManagerAccess={true}>
                <ShipmentDetail />
              </ProtectedRoute>
            }
          />
          <Route
            path="freight-class-calculator"
            element={
              <ProtectedRoute requireFreightClassAccess={true}>
                <FreightClassCalculator />
              </ProtectedRoute>
            }
          />
          <Route
            path="dimensioner"
            element={
              <ProtectedRoute requireDimensionerAccess={true}>
                <DimensionerScans />
              </ProtectedRoute>
            }
          />
          <Route
            path="label-center"
            element={
              isLabelCenterAvailable(userInfo?.email || authUser?.email) ? (
                <ProtectedRoute requireLabelStationAccess={true}><LabelCenter /></ProtectedRoute>
              ) : (
                <Navigate to="/label-station" replace />
              )
            }
          />
          <Route
            path="label-station"
            element={<ProtectedRoute requireLabelStationAccess={true}><LabelStation /></ProtectedRoute>}
          />
          <Route
            path="label-station-2"
            element={<ProtectedRoute requireLabelStationAccess={true}><LabelStation2 /></ProtectedRoute>}
          />
          <Route
            path="grade-resell-skus"
            element={<ProtectedRoute requireGradeResellAccess={true}><GradeResellSkus /></ProtectedRoute>}
          />
          {/* Assistant chat UI hidden for now — deep links go to dashboard */}
          <Route path="assistant" element={<Navigate to="/dashboard" replace />} />
          <Route path="tools/public" element={<Navigate to="/howtoguide" replace />} />
          <Route path="tools/job-aids" element={<Navigate to="/faq" replace />} />
          <Route path="tools/my-toolbox" element={<Navigate to="/dashboard" replace />} />
          <Route path="admin/users" element={<UserManagement />} />
          <Route
            path="admin/tool-health"
            element={
              <ProtectedRoute requireToolHealthAccess={true}>
                <ToolHealth />
              </ProtectedRoute>
            }
          />
          <Route
            path="admin/live-sessions"
            element={
              <ProtectedRoute requireSuperadmin={true}>
                <LiveAppSessions />
              </ProtectedRoute>
            }
          />
          <Route
            path="admin/audit-log"
            element={
              <ProtectedRoute requireSuperadmin={true}>
                <AuditLog />
              </ProtectedRoute>
            }
          />
          {/* Retired catalog tools — keep deep links from bookmarking a blank page */}
          <Route path="catalog/upc" element={<Navigate to="/dashboard" replace />} />
          <Route path="catalog/dims" element={<Navigate to="/dashboard" replace />} />
          <Route path="catalog/master-sheet" element={<Navigate to="/dashboard" replace />} />
          <Route
            path="analytics"
            element={
              <ProtectedRoute requireKeepaAccess={true} requireAnalyticsAccess={true}>
                <OffPriceAnalytics />
              </ProtectedRoute>
            }
          />
          <Route path="playground" element={<Navigate to="/dashboard" replace />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </>
  )
}

// Main App component wrapped with providers
function App() {
  useEffect(() => {
    const root = document.getElementById('root')
    if (root) root.dataset.mswBooted = '1'
    try {
      sessionStorage.removeItem('msw-boot-auto-recover-v2')
    } catch {
      /* ignore */
    }
  }, [])

  return (
    <ThemeProvider>
      <AppRouter>
        <UserProvider>
          <ToolBookmarksProvider>
            {!isTeamChatPopoutRoute() && <PresenceHeartbeat />}
            <AppRoutes />
            {!isTeamChatPopoutRoute() && <DesktopUpdateOverlay />}
          </ToolBookmarksProvider>
        </UserProvider>
      </AppRouter>
    </ThemeProvider>
  )
}

export default App
