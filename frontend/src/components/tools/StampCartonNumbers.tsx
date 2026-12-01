import { useUser } from '../../contexts/UserContext'
import { canAccessStampCartonNumbers } from '../../lib/stampCartonNumbersAccess'
import StampCartonNumbersPanel from './StampCartonNumbersPanel'

export default function StampCartonNumbers() {
  const { isSuperadmin, userInfoLoading, userInfo, authUser } = useUser()
  const canUse = canAccessStampCartonNumbers(userInfo?.email || authUser?.email, isSuperadmin)

  if (userInfoLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-[#404040] border-t-transparent" />
      </div>
    )
  }

  if (!canUse) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center px-4">
        <div className="max-w-sm rounded-2xl border border-gray-200 bg-white p-8 text-center shadow-sm">
          <h2 className="text-lg font-semibold text-gray-900">Access restricted</h2>
          <p className="mt-2 text-sm text-gray-600">This tool is limited to authorized users.</p>
        </div>
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-3xl">
      <StampCartonNumbersPanel variant="page" />
    </div>
  )
}
