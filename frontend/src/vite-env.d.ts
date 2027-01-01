/// <reference types="vite/client" />

/** Injected at build/dev start by Vite from package.json (see vite.config.ts). */
declare const __APP_VERSION__: string

/** Injected at build/dev start by Vite (see vite.config.ts). */
declare const __GIT_COMMIT_SHORT__: string

interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL: string
  readonly VITE_SUPABASE_ANON_KEY: string
  readonly VITE_API_URL: string
  /** Optional HTTPS URL to the Windows desktop installer (.exe) for the navbar download button. */
  readonly VITE_DESKTOP_APP_DOWNLOAD_URL?: string
  /** Optional comma-separated emails that skip TOTP MFA (password-only sign-in). */
  readonly VITE_MFA_EXEMPT_EMAILS?: string
  /** Optional idle MFA re-verify window in minutes (default 48 hours). */
  readonly VITE_MFA_IDLE_MINUTES?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

interface DesktopUpdateStatus {
  phase: 'idle' | 'checking' | 'downloading' | 'ready' | 'installing' | 'installed' | 'uptodate' | 'error'
  percent?: number
  version?: string
  message?: string
}

interface DesktopBridge {
  platform: string
  isElectron: boolean
  getVersion: () => Promise<string>
  checkForUpdates: () => Promise<{ ok: boolean; message: string }>
  getUpdateStatus?: () => Promise<DesktopUpdateStatus>
  installUpdate: () => Promise<{ ok: boolean; message?: string }>
  onUpdateStatus?: (callback: (status: DesktopUpdateStatus) => void) => () => void
  listPrinters?: () => Promise<{
    ok: boolean
    message?: string
    printers: DesktopPrinter[]
  }>
  getPrinterDpi?: (payload: {
    printerName: string
  }) => Promise<{
    ok: boolean
    dpi: number | null
    source?: string
    raw?: string
    message?: string
  }>
  printZpl?: (payload: {
    printerName: string
    zpl: string
  }) => Promise<{ ok: boolean; message: string }>
  /** Always-on-top dancing capybara overlay (desktop only). */
  showCapybaraReminder?: (payload: {
    vendor: string
    label: string
    nextRunIso: string
    scheduledTime: string
    secondsUntil: number
  }) => Promise<{ ok: boolean; reused?: boolean; message?: string }>
  onCapybaraDismissed?: (callback: () => void) => () => void
  onCapybaraSnoozed?: (callback: (minutes: number) => void) => () => void
  openTeamChatWindow?: (payload?: { conversationId?: string | null }) => Promise<{ ok: boolean }>
  focusTeamChatWindow?: (payload?: { conversationId?: string | null }) => Promise<{ ok: boolean }>
  minimizeTeamChatWindow?: () => Promise<{ ok: boolean }>
  closeTeamChatWindow?: () => Promise<{ ok: boolean }>
  dockTeamChatWindow?: (payload?: { conversationId?: string | null }) => Promise<{ ok: boolean }>
  onTeamChatWindowClosed?: (callback: () => void) => () => void
  onTeamChatDockRequest?: (callback: (payload: { conversationId?: string | null }) => void) => () => void
  onTeamChatFocusConversation?: (callback: (conversationId: string | null) => void) => () => void
}

interface DesktopPrinter {
  name: string
  displayName: string
  description?: string
  isDefault: boolean
}

interface Window {
  desktop?: DesktopBridge
}

