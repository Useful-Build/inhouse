// Dictation in the composer (client side): record with MediaRecorder, write the clip as the 16 kHz mono WAV route 173 takes,
// put the text it comes back with into the field at the cursor. The pieces with logic (where the text goes, what each
// failure says, the timer) are plain functions so each has a test; the recorder is the browser's.
import { DICTATION_MAX_SECONDS, DICTATION_SAMPLE_RATE, encodeWav } from '../../shared/dictation/wav'
import { RATE_LIMITED, REASON } from '../../shared/contract/error-codes'
import { AgentError } from '../agent/types'

export { DICTATION_MAX_SECONDS }

/** Where dictated text lands: at `start` to `end` of `value` (a selection is replaced), with a space kept between it and the words around it. */
export function insertAtCursor(value: string, text: string, start: number, end: number): { value: string; caret: number } {
  const s = Math.min(Math.max(0, start), value.length)
  const e = Math.min(Math.max(s, end), value.length)
  const before = value.slice(0, s)
  const after = value.slice(e)
  const lead = before !== '' && !/\s$/.test(before) ? ' ' : ''
  const trail = after !== '' && !/^\s/.test(after) ? ' ' : ''
  const inserted = `${lead}${text}${trail}`
  return { value: `${before}${inserted}${after}`, caret: before.length + lead.length + text.length }
}

/** m:ss for the recording timer. */
export const clock = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`

/** What a person is told when dictation doesn't produce text (the mic or the server). */
export function dictationErrorText(e: unknown): string {
  if (e instanceof DOMException) {
    if (e.name === 'NotAllowedError' || e.name === 'SecurityError') return "The microphone is blocked. Allow it in your browser's site settings, then try again."
    if (e.name === 'NotFoundError' || e.name === 'OverconstrainedError') return "Couldn't find a microphone. Plug one in and try again."
    if (e.name === 'NotReadableError') return "The microphone is in use by another app. Close it and try again."
  }
  if (e instanceof AgentError) {
    if (e.reason === REASON.tooLong || e.reason === REASON.tooLarge) return 'That recording is over a minute. Record a shorter one.'
    if (e.reason === REASON.empty) return "That recording was too short to hear. Hold on a little longer."
    if (e.code === RATE_LIMITED) return 'Too many recordings in a row. Wait a few seconds and try again.'
  }
  return "Couldn't turn that into text. Try again."
}

/** A recording in progress. */
export interface Recording {
  /** Ends it and answers the clip as a WAV file. */
  stop(): Promise<Blob>
  /** Ends it and drops the clip, and releases the microphone. */
  cancel(): void
}

/** Opens the microphone and starts recording. Rejects with the browser's error (a blocked or missing microphone). */
export async function startRecording(): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
  const chunks: Blob[] = []
  const recorder = new MediaRecorder(stream)
  recorder.ondataavailable = e => { if (e.data.size > 0) chunks.push(e.data) }
  const ended = new Promise<void>(resolve => { recorder.onstop = () => resolve() })
  const release = () => stream.getTracks().forEach(t => t.stop())
  recorder.start()
  return {
    async stop() {
      if (recorder.state !== 'inactive') recorder.stop()
      await ended
      release()
      return toWav(new Blob(chunks, { type: recorder.mimeType }))
    },
    cancel() {
      recorder.ondataavailable = null
      if (recorder.state !== 'inactive') recorder.stop()
      release()
    },
  }
}

/** The recording decoded, mixed to mono and resampled to 16 kHz, as a WAV file (never longer than the cap). */
async function toWav(recorded: Blob): Promise<Blob> {
  const ctx = new AudioContext()
  try {
    const decoded = await ctx.decodeAudioData(await recorded.arrayBuffer())
    const frames = Math.max(1, Math.ceil(decoded.duration * DICTATION_SAMPLE_RATE))
    const offline = new OfflineAudioContext(1, frames, DICTATION_SAMPLE_RATE)
    const source = offline.createBufferSource()
    source.buffer = decoded
    source.connect(offline.destination)
    source.start()
    const rendered = await offline.startRendering()
    const samples = rendered.getChannelData(0).subarray(0, DICTATION_MAX_SECONDS * DICTATION_SAMPLE_RATE)
    return new Blob([encodeWav(samples)], { type: 'audio/wav' })
  } finally {
    void ctx.close()
  }
}
