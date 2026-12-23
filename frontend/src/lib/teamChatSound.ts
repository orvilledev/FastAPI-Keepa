/**
 * Optional Team Chat message sound.
 * Default is off so users opt in. Preference is stored in localStorage.
 */

export const TEAM_CHAT_SOUND_STORAGE_KEY = 'msw-team-chat-sound'
export const TEAM_CHAT_SOUND_CHANGED_EVENT = 'msw-team-chat-sound-changed'

const MIN_PLAY_GAP_MS = 1_200

let audioContext: AudioContext | null = null
let lastPlayedAt = 0

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null
  const Ctor = window.AudioContext || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctor) return null
  if (!audioContext || audioContext.state === 'closed') {
    audioContext = new Ctor()
  }
  return audioContext
}

export function isTeamChatSoundEnabled(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return window.localStorage.getItem(TEAM_CHAT_SOUND_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

export function setTeamChatSoundEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(TEAM_CHAT_SOUND_STORAGE_KEY, enabled ? '1' : '0')
  } catch {
    /* ignore quota / private mode */
  }
  window.dispatchEvent(new Event(TEAM_CHAT_SOUND_CHANGED_EVENT))
}

/** Browsers block audio until a user gesture; call this from click handlers. */
export function unlockTeamChatSound(): void {
  const ctx = getAudioContext()
  if (!ctx) return
  if (ctx.state === 'suspended') {
    void ctx.resume().catch(() => undefined)
  }
}

function tone(ctx: AudioContext, frequency: number, start: number, duration: number, gainValue: number) {
  const oscillator = ctx.createOscillator()
  const gain = ctx.createGain()
  oscillator.type = 'sine'
  oscillator.frequency.setValueAtTime(frequency, start)
  gain.gain.setValueAtTime(0.0001, start)
  gain.gain.exponentialRampToValueAtTime(gainValue, start + 0.02)
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration)
  oscillator.connect(gain)
  gain.connect(ctx.destination)
  oscillator.start(start)
  oscillator.stop(start + duration + 0.02)
}

function playChime(ctx: AudioContext) {
  const now = ctx.currentTime
  tone(ctx, 880, now, 0.12, 0.08)
  tone(ctx, 1174, now + 0.11, 0.16, 0.07)
}

/** Play a short incoming-message chime when the sound option is on. */
export function playTeamChatSound(options?: { force?: boolean }): void {
  if (!options?.force && !isTeamChatSoundEnabled()) return
  const now = Date.now()
  if (!options?.force && now - lastPlayedAt < MIN_PLAY_GAP_MS) return
  lastPlayedAt = now

  const ctx = getAudioContext()
  if (!ctx) return

  const start = () => {
    try {
      playChime(ctx)
    } catch {
      /* ignore playback failures */
    }
  }

  if (ctx.state === 'suspended') {
    void ctx.resume().then(start).catch(() => undefined)
    return
  }
  start()
}
