/**
 * Excel Performance Analyzer — superadmin and Stephanie for now.
 */

const EXCEL_PERFORMANCE_ANALYZER_ALLOWED_EMAILS = new Set(['stephanie@metroshoewarehouse.com'])

/** True when this signed-in user may see and open Excel Performance Analyzer. */
export function canAccessExcelPerformanceAnalyzer(
  email?: string | null,
  isSuperadmin = false,
): boolean {
  if (isSuperadmin) return true
  const normalized = (email || '').trim().toLowerCase()
  return Boolean(normalized) && EXCEL_PERFORMANCE_ANALYZER_ALLOWED_EMAILS.has(normalized)
}
