import { useNavigate, Link } from 'react-router-dom'
import { useAuth } from '../../hooks/useAuth'
import { useUser } from '../../contexts/UserContext'
import { useEffect, useState, useCallback, useRef } from 'react'
import { notificationsApi } from '../../services/api'
import { resetTotpEnrollment } from '../../lib/mfa'
import { DESKTOP_APP_DOWNLOAD_URL } from '../../constants/app'
import { canAccessTeamChat } from '../../lib/teamChatAccess'
import NavbarSearch from './NavbarSearch'
import ThemeSelector from '../common/ThemeSelector'
import TeamChatNavbarButton from '../chat/TeamChatNavbarButton'

const VITE_DESKTOP_URL = DESKTOP_APP_DOWNLOAD_URL

interface NavbarProps {
  /** Mobile-only: opens the off-canvas navigation drawer. Unused on lg+ (button is hidden). */
  onMenuClick?: () => void
}

export default function Navbar({ onMenuClick }: NavbarProps = {}) {
  const { user, signOut } = useAuth()
  const { isWarehouseOnly, userInfo, isSuperadmin, authUser } = useUser()
  const canUseTeamChat = canAccessTeamChat(userInfo?.email || authUser?.email || user?.email, isSuperadmin)
  const navigate = useNavigate()
  const isElectron = Boolean(window.desktop?.isElectron)
  const [unreadCount, setUnreadCount] = useState(0)
  const [desktopDownloadUrl, setDesktopDownloadUrl] = useState(VITE_DESKTOP_URL)
  const [menuOpen, setMenuOpen] = useState(false)
  const [resetting, setResetting] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)

  // Memoize loadUnreadCount to prevent recreating intervals on every render
  const loadUnreadCount = useCallback(async () => {
    try {
      const count = await notificationsApi.getUnreadCount()
      setUnreadCount(count)
    } catch (err) {
      console.error('Failed to load unread count:', err)
    }
  }, [])

  useEffect(() => {
    if (user) {
      loadUnreadCount()
      // Refresh every 30 seconds to reduce server load
      const interval = setInterval(loadUnreadCount, 30000)
      return () => clearInterval(interval)
    }
  }, [user, loadUnreadCount])
  
  // Also refresh when window regains focus
  useEffect(() => {
    if (user) {
      const handleFocus = () => {
        loadUnreadCount()
      }
      window.addEventListener('focus', handleFocus)
      return () => window.removeEventListener('focus', handleFocus)
    }
  }, [user, loadUnreadCount])

  useEffect(() => {
    const base = (import.meta.env.VITE_API_URL || 'http://localhost:8000').replace(/\/$/, '')
    let cancelled = false
    fetch(`${base}/api/v1/public/client-config`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { desktop_app_download_url?: string } | null) => {
        if (cancelled || !data) return
        const fromApi = (data.desktop_app_download_url || '').trim()
        setDesktopDownloadUrl(fromApi || VITE_DESKTOP_URL)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  // Close the user menu when clicking outside of it.
  useEffect(() => {
    if (!menuOpen) return
    const onClickOutside = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', onClickOutside)
    return () => document.removeEventListener('mousedown', onClickOutside)
  }, [menuOpen])

  const handleSignOut = async () => {
    await signOut()
    navigate('/login')
  }

  const handleResetAuthenticator = async () => {
    const confirmed = window.confirm(
      'Reset two-factor authentication?\n\n' +
        'This removes your current authenticator entry. You will scan a new QR code ' +
        '(shown as "MSW Overwatch") and enter a code to finish setup.'
    )
    if (!confirmed) return

    setResetting(true)
    try {
      await resetTotpEnrollment()
      setMenuOpen(false)
      navigate('/mfa/setup', { replace: true })
    } catch (err) {
      console.error('Failed to reset authenticator:', err)
      window.alert('Could not reset the authenticator. Please try again.')
    } finally {
      setResetting(false)
    }
  }

  return (
    <nav className="sticky top-0 z-50 shrink-0 border-b border-gray-200/80 bg-white/80 shadow-sm backdrop-blur-lg dark:border-border/80 dark:bg-surface/90">
      <div className="px-3 sm:px-6 lg:px-8">
        <div className="flex h-20 items-center gap-2 sm:gap-4">
          {/* Hamburger — opens the mobile nav drawer. Hidden on lg+ so desktop/Electron are unchanged. */}
          <button
            type="button"
            onClick={onMenuClick}
            aria-label="Open menu"
            className="-ml-1 shrink-0 rounded-lg p-2 text-gray-600 hover:bg-gray-100 hover:text-gray-900 dark:text-content-secondary dark:hover:bg-surface-hover lg:hidden"
          >
            <svg className="h-6 w-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>
          {!isWarehouseOnly ? (
            /* Search collapses awkwardly on phones; the drawer covers navigation there. Show it from sm+. */
            <div className="hidden min-w-0 w-full max-w-sm sm:block lg:max-w-md">
              <NavbarSearch />
            </div>
          ) : null}
          <div className="flex shrink-0 items-center space-x-1.5 sm:space-x-2 ml-auto">
            <ThemeSelector />
            {!isElectron && desktopDownloadUrl ? (
              <a
                href={desktopDownloadUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="hidden sm:inline-flex items-center gap-2 px-3 py-2 text-sm font-medium text-white border border-purple-600 bg-purple-600 hover:bg-purple-700 hover:border-purple-700 rounded-lg transition-colors duration-200"
                title="Download Windows desktop app (.exe)"
              >
                <svg className="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                </svg>
                <span className="hidden sm:inline">Download app</span>
              </a>
            ) : null}
            <TeamChatNavbarButton enabled={Boolean(authUser) && canUseTeamChat} />
            {!isWarehouseOnly && (
            <Link
              to="/notifications"
              className="relative z-10 mr-1.5 p-2 text-gray-600 hover:text-gray-900 hover:bg-gray-100 rounded-lg transition-colors duration-200 sm:mr-0"
              title="Notifications"
            >
              <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" />
              </svg>
              {unreadCount > 0 && (
                <span className="absolute top-0 right-0 z-10 inline-flex items-center justify-center px-2 py-1 text-xs font-bold leading-none text-white transform translate-x-1/2 -translate-y-1/2 bg-red-600 rounded-full">
                  {unreadCount > 99 ? '99+' : unreadCount}
                </span>
              )}
            </Link>
            )}
            <div className="relative" ref={menuRef}>
              <button
                type="button"
                onClick={() => setMenuOpen((open) => !open)}
                className="hidden sm:flex items-center space-x-3 px-4 py-2 bg-gray-50 hover:bg-gray-100 rounded-lg transition-colors duration-200"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
              >
                <div className="w-8 h-8 bg-[#404040] rounded-full flex items-center justify-center">
                  <span className="text-white text-xs font-semibold">
                    {user?.display_name?.charAt(0).toUpperCase() || user?.email?.charAt(0).toUpperCase()}
                  </span>
                </div>
                <span className="text-sm font-medium text-gray-700">
                  {user?.display_name || user?.email}
                </span>
                <svg
                  className={`w-4 h-4 text-gray-500 transition-transform duration-200 ${menuOpen ? 'rotate-180' : ''}`}
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                </svg>
              </button>

              {menuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 mt-2 w-64 rounded-lg border border-gray-200 bg-white py-1 shadow-lg z-50 dark:border-border dark:bg-surface-elevated"
                >
                  <div className="px-4 py-2 border-b border-gray-100 dark:border-border">
                    <p className="text-xs text-gray-500 dark:text-content-muted">Signed in as</p>
                    <p className="truncate text-sm font-medium text-gray-800 dark:text-content">{user?.email}</p>
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={handleResetAuthenticator}
                    disabled={resetting}
                    className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed dark:text-content-secondary dark:hover:bg-surface-hover"
                  >
                    <svg className="w-4 h-4 shrink-0 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                    </svg>
                    {resetting ? 'Resetting…' : 'Reset authenticator'}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={handleSignOut}
                    className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-sm text-gray-700 hover:bg-gray-50 dark:text-content-secondary dark:hover:bg-surface-hover"
                  >
                    <svg className="w-4 h-4 shrink-0 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
                    </svg>
                    Sign Out
                  </button>
                </div>
              )}
            </div>
            <button
              onClick={handleSignOut}
              className="shrink-0 whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium text-gray-700 transition-colors duration-200 hover:bg-gray-100 hover:text-gray-900 sm:hidden"
            >
              Sign Out
            </button>
          </div>
        </div>
      </div>
    </nav>
  )
}

