export const TOOL_BOOKMARK_ICON = 'app-tool'
export const CUSTOM_LINK_ICON = 'custom-link'
/** Labeled divider inside the sidebar My Toolbox; stored as a quick-access row with a `#` url. */
export const TOOLBOX_DIVIDER_ICON = 'toolbox-divider'

export function isToolboxDivider(link: { icon?: string | null }): boolean {
  return link.icon === TOOLBOX_DIVIDER_ICON
}

export function isAppToolUrl(url: string): boolean {
  return url.startsWith('/')
}

export function normalizeExternalUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return trimmed
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  if (trimmed.startsWith('/')) return trimmed
  return `https://${trimmed}`
}
