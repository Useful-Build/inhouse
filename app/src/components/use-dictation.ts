// The composer's dictation: press the mic to record, press again (or Enter) to stop and send the clip to be turned into
// text, Escape to throw it away. The text goes into the field at the cursor. No live partial text: it comes when the
// clip is done. A clip stops by itself at 60 seconds.
import { useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { agent } from '../agent'
import { DICTATION_MAX_SECONDS, dictationErrorText, insertAtCursor, startRecording } from '../lib/dictation'
import type { Recording } from '../lib/dictation'

export type DictationPhase = 'idle' | 'recording' | 'transcribing'

interface Field {
  /** The field's text now. */
  value(): string
  set(value: string): void
  input: RefObject<HTMLTextAreaElement | null>
}

export function useDictation(field: Field) {
  const [phase, setPhase] = useState<DictationPhase>('idle')
  const [seconds, setSeconds] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const rec = useRef<Recording | null>(null)
  // Where the cursor was when recording began; the text goes there (clamped, in case the field changed since).
  const at = useRef({ start: 0, end: 0 })
  const fieldRef = useRef(field)
  fieldRef.current = field

  const cancel = () => { rec.current?.cancel(); rec.current = null; setPhase('idle') }

  const stop = async () => {
    const r = rec.current
    if (!r) return
    rec.current = null
    setPhase('transcribing')
    try {
      const text = (await agent.dictate(await r.stop())).trim()
      if (text === '') { setError("Didn't hear anything. Try again, a little closer to the microphone."); return }
      const f = fieldRef.current
      const next = insertAtCursor(f.value(), text, at.current.start, at.current.end)
      f.set(next.value)
      requestAnimationFrame(() => { const el = f.input.current; if (el) { el.focus(); el.setSelectionRange(next.caret, next.caret) } })
    } catch (e) {
      setError(dictationErrorText(e))
    } finally {
      setPhase('idle')
    }
  }

  const start = async () => {
    setError(null)
    const el = fieldRef.current.input.current
    at.current = { start: el?.selectionStart ?? fieldRef.current.value().length, end: el?.selectionEnd ?? fieldRef.current.value().length }
    try {
      rec.current = await startRecording()
      setSeconds(0)
      setPhase('recording')
    } catch (e) {
      setError(dictationErrorText(e))
    }
  }

  // The timer, the 60-second stop, and the keys while recording: Enter stops (it must not send the message), Escape cancels.
  useEffect(() => {
    if (phase !== 'recording') return
    const begun = Date.now()
    const tick = setInterval(() => {
      const s = Math.floor((Date.now() - begun) / 1000)
      setSeconds(s)
      if (s >= DICTATION_MAX_SECONDS) void stop()
    }, 250)
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel() }
      else if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); void stop() }
    }
    window.addEventListener('keydown', key, true)
    return () => { clearInterval(tick); window.removeEventListener('keydown', key, true) }
    // `stop` and `cancel` only read refs and set state.
  }, [phase])

  // Leaving the page releases the microphone.
  useEffect(() => () => { rec.current?.cancel(); rec.current = null }, [])

  return {
    phase, seconds, error,
    toggle: () => { if (phase === 'idle') void start(); else if (phase === 'recording') void stop() },
    cancel,
    dismiss: () => setError(null),
  }
}
