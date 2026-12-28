// The composer's dictation: press the mic to record, press again (or Enter) to stop and send the clip to be turned into
// text, Escape to throw it away. The text goes into the field at the cursor. No live partial text: it comes when the
// clip is done. A clip stops by itself at 60 seconds. The recorder loads on the first press (./lib/dictation-recorder).
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { holdReload } from '../release'
import type { RefObject } from 'react'
import { agent } from '../agent'
import { DICTATION_MAX_SECONDS, insertAtCursor, makeStarter } from '../lib/dictation'
import type { Recording } from '../lib/dictation-recorder'

export type DictationPhase = 'idle' | 'recording' | 'transcribing'

/** Said when even the recorder's own words couldn't load. */
const GENERIC = "Couldn't turn that into text. Try again."
/** Said when the recorder's own code couldn't load. */
const NO_RECORDER = "Couldn't start recording. Check your connection and try again."

interface Field {
  /** The field's text now. */
  value(): string
  set(value: string): void
  input: RefObject<HTMLTextAreaElement | null>
  /** Which conversation the field is in now (Today, or a chat's id): the text is dropped when it has changed by the time it arrives. */
  scope(): string | null
}

/** The recorder's chunk didn't load (not the microphone's fault). */
class LoadFailed extends Error {}

type Words = typeof import('../lib/dictation-recorder')['dictationErrorText']

export function useDictation(field: Field) {
  const [phase, setPhase] = useState<DictationPhase>('idle')
  const [seconds, setSeconds] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [capped, setCapped] = useState(false)
  const rec = useRef<Recording | null>(null)
  const alive = useRef(true)
  const abort = useRef<AbortController | null>(null)
  const words = useRef<Words | null>(null)
  const fieldRef = useRef(field)
  useLayoutEffect(() => { fieldRef.current = field })

  const fail = (e: unknown) => setError(words.current ? words.current(e) : GENERIC)

  const cancel = () => { rec.current?.cancel(); rec.current = null; setPhase('idle') }

  const stop = async (atCap = false) => {
    const r = rec.current
    if (!r) return
    rec.current = null
    setCapped(atCap)
    setPhase('transcribing')
    const controller = new AbortController()
    abort.current = controller
    const scope = fieldRef.current.scope()
    try {
      const text = (await agent.dictate(await r.stop(), controller.signal)).trim()
      // Gone from the page, or moved to another chat, while it transcribed: the words belong to where they were said.
      if (!alive.current || fieldRef.current.scope() !== scope) return
      if (text === '') { setError("Didn't hear anything. Try again, a little closer to the microphone."); return }
      const f = fieldRef.current
      const el = f.input.current
      const v = f.value()
      const next = insertAtCursor(v, text, el?.selectionStart ?? v.length, el?.selectionEnd ?? v.length)
      f.set(next.value)
      requestAnimationFrame(() => { const t = f.input.current; if (t) { t.focus(); t.setSelectionRange(next.caret, next.caret) } })
    } catch (e) {
      if (alive.current && !controller.signal.aborted) fail(e)
    } finally {
      if (alive.current) { setPhase('idle'); setCapped(false) }
    }
  }

  const starter = useRef<ReturnType<typeof makeStarter> | null>(null)

  const start = async () => {
    if (rec.current || phase !== 'idle') return
    setError(null)
    try {
      starter.current ??= makeStarter(async () => {
        const m = await import('../lib/dictation-recorder').catch(() => { throw new LoadFailed() })
        words.current = m.dictationErrorText
        return m.startRecording()
      }, () => alive.current)
      const r = await starter.current.start()
      if (!r) return
      rec.current = r
      setSeconds(0)
      setPhase('recording')
    } catch (e) {
      if (alive.current) { if (e instanceof LoadFailed) setError(NO_RECORDER); else fail(e) }
    }
  }

  // A recording, or its words on their way, is only in this page.
  useEffect(() => (phase === 'idle' ? undefined : holdReload()), [phase])

  // The timer, the 60-second stop, and the keys while recording: Enter stops (it must not send the message), Escape cancels.
  useEffect(() => {
    if (phase !== 'recording') return
    const begun = Date.now()
    const tick = setInterval(() => {
      const s = Math.floor((Date.now() - begun) / 1000)
      setSeconds(s)
      if (s >= DICTATION_MAX_SECONDS) void stop(true)
    }, 250)
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel() }
      else if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); void stop() }
    }
    window.addEventListener('keydown', key, true)
    return () => { clearInterval(tick); window.removeEventListener('keydown', key, true) }
    // `stop` and `cancel` only read refs and set state.
  }, [phase])

  // Leaving the page ends a transcription in flight and releases the microphone. (`alive` is set again on mount, for StrictMode's second pass.)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; abort.current?.abort(); rec.current?.cancel(); rec.current = null }
  }, [])

  return {
    phase, seconds, error, capped,
    toggle: () => { if (phase === 'idle') void start(); else if (phase === 'recording') void stop() },
    cancel,
    dismiss: () => setError(null),
  }
}
