// The demo's and the tests' engine: a real microphone question, then a scripted voice, one sample sentence and a
// scripted download. The demo is "set up already" and downloads nothing.
import { DEMO_DICTATION, DEMO_DICTATION_MS } from '../agent/demo-dictation.ts'
import { closeMicrophone, openMicrophone } from './microphone.ts'
import type { DictationEngine, ModelStatus } from './engine.ts'

/** What a test can ask of it, in `window.__dictation` before the page loads. */
export interface DictationScript {
  /** `none` starts at the first-use question. */
  model?: 'ready' | 'none'
  /** How long the download takes. */
  downloadMs?: number
  /** How long the model takes to load after that. */
  loadMs?: number
  /** How long the text takes after Finish. */
  finishMs?: number
  /** What was said. Null fails. */
  text?: string | null
  /** A microphone that hears nothing. */
  silent?: boolean
  canRun?: boolean
  /** A browser that gives the model one thread. */
  slow?: boolean
  /** Stops the download at this share, once. */
  stopAt?: { share: number; as: 'failed' | 'full' }
}

declare global {
  interface Window { __dictation?: DictationScript }
}

const LOAD_MS = 300
const TICK_MS = 50
/** The voice starts this long after the press, as a person does. */
const VOICE_AFTER_MS = 700

export function makeScriptedEngine(script: DictationScript = window.__dictation ?? {}): DictationEngine {
  let status: ModelStatus = { state: script.model === 'none' ? 'none' : 'ready', share: 0, left: '' }
  const listeners = new Set<() => void>()
  const set = (change: Partial<ModelStatus>) => { status = { ...status, ...change }; for (const changed of listeners) changed() }
  let stopAt = script.stopAt
  let timer: ReturnType<typeof setInterval> | undefined

  const run = () => {
    clearInterval(timer)
    if (!navigator.onLine) { set({ state: 'offline' }); return }
    set({ state: 'down', left: 'about 10 seconds left' })
    timer = setInterval(() => {
      const share = Math.min(1, status.share + TICK_MS / (script.downloadMs ?? 2000))
      if (stopAt && share >= stopAt.share) {
        clearInterval(timer)
        set({ state: stopAt.as, share: stopAt.share })
        stopAt = undefined
      } else if (share < 1) set({ share })
      else {
        clearInterval(timer)
        set({ state: 'open', share: 1 })
        setTimeout(() => { if (status.state === 'open') set({ state: 'ready' }) }, script.loadMs ?? LOAD_MS)
      }
    }, TICK_MS)
  }
  window.addEventListener('offline', () => { if (status.state === 'down') { clearInterval(timer); set({ state: 'offline' }) } })
  window.addEventListener('online', () => { if (status.state === 'offline') run() })

  return {
    canRun: () => script.canRun !== false,
    slow: () => script.slow === true,
    ready: async () => {},
    status: () => status,
    subscribe(changed) { listeners.add(changed); return () => { listeners.delete(changed) } },
    download: run,
    cancelDownload() { clearInterval(timer); set({ state: 'none', share: 0 }) },
    async remove() { set({ state: 'none', share: 0 }) },
    async listen(onEnd) {
      const stream = await openMicrophone()
      for (const track of stream.getTracks()) track.onended = onEnd
      const from = performance.now()
      const close = () => closeMicrophone(stream)
      return {
        level() {
          const t = performance.now() - from - VOICE_AFTER_MS
          return script.silent || t < 0 ? 0 : 0.35 + 0.5 * Math.abs(Math.sin(t / 130)) * Math.abs(Math.sin(t / 470 + 1))
        },
        cancel: close,
        async finish() {
          close()
          await new Promise(resolve => setTimeout(resolve, script.finishMs ?? DEMO_DICTATION_MS))
          if (script.text === null) throw new Error('scripted failure')
          return script.silent ? '' : script.text ?? DEMO_DICTATION
        },
      }
    },
  }
}
