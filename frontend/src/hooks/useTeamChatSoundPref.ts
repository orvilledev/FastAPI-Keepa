import { useCallback, useEffect, useState } from 'react'
import {
  TEAM_CHAT_SOUND_CHANGED_EVENT,
  TEAM_CHAT_SOUND_STORAGE_KEY,
  isTeamChatSoundEnabled,
  playTeamChatSound,
  setTeamChatSoundEnabled,
  unlockTeamChatSound,
} from '../lib/teamChatSound'

export function useTeamChatSoundPref(): {
  soundEnabled: boolean
  setSoundEnabled: (enabled: boolean) => void
  toggleSound: () => void
} {
  const [soundEnabled, setSoundEnabledState] = useState(() => isTeamChatSoundEnabled())

  useEffect(() => {
    const sync = () => setSoundEnabledState(isTeamChatSoundEnabled())
    const onStorage = (event: StorageEvent) => {
      if (event.key === TEAM_CHAT_SOUND_STORAGE_KEY || event.key === null) sync()
    }
    window.addEventListener(TEAM_CHAT_SOUND_CHANGED_EVENT, sync)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(TEAM_CHAT_SOUND_CHANGED_EVENT, sync)
      window.removeEventListener('storage', onStorage)
    }
  }, [])

  const setSoundEnabled = useCallback((enabled: boolean) => {
    unlockTeamChatSound()
    setTeamChatSoundEnabled(enabled)
    setSoundEnabledState(enabled)
    if (enabled) playTeamChatSound({ force: true })
  }, [])

  const toggleSound = useCallback(() => {
    setSoundEnabled(!isTeamChatSoundEnabled())
  }, [setSoundEnabled])

  return { soundEnabled, setSoundEnabled, toggleSound }
}
