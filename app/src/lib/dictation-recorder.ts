// The recorder: MediaRecorder, then the clip decoded, mixed to mono and written as the 16 kHz WAV route 173 takes. Loaded on
// the first press of the mic, so none of it weighs on the page's first load. Also what each failure says.
import { RATE_LIMITED, REASON } from '../../shared/contract/error-codes'
import { DICTATION_MAX_SECONDS, DICTATION_SAMPLE_RATE, encodeWav } from '../../shared/dictation/wav'
import { AgentError } from '../agent/types'

/** What a person is told when dictation doesn't produce text (the mic or the server). */
export function dictationErrorText(e: unknown): string {
  if (e instanceof DOMException) {
    if (e.name === 'NotAllowedError' || e.name === 'SecurityError') return "The microphone is blocked. Allow it in your browser's site settings, then try again."
    if (e.name === 'NotFoundError' || e.name === 'OverconstrainedError') return "Couldn't find a microphone. Plug one in and try again."
    if (e.name === 'NotReadableError') return 'The microphone is in use by another app. Close that app and try again.'
    if (e.name === 'NotSupportedError') return "This browser can't record audio. Use a current Chrome, Edge, Firefox or Safari."
  }
  if (e instanceof AgentError) {
    if (e.reason === REASON.tooLong || e.reason === REASON.tooLarge) return 'That recording is over a minute. Record a shorter one.'
    if (e.reason === REASON.empty) return 'That recording was too short. Speak a little longer.'
    if (e.reason === REASON.dailyLimit) return "You've used today's hour of dictation. It resets over the next day."
    if (e.code === RATE_LIMITED) return 'Too many recordings in a row. Wait a moment and try again.'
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

const stopTracks = (stream: MediaStream) => stream.getTracks().forEach(t => t.stop())

/** Opens the microphone and starts recording. Rejects with the browser's error (a blocked, missing or unsupported microphone); the microphone is never left open on a failure. */
export async function startRecording(): Promise<Recording> {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') throw new DOMException('Recording audio is not supported here', 'NotSupportedError')
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
  const chunks: Blob[] = []
  let recorder: MediaRecorder
  try {
    recorder = new MediaRecorder(stream)
    recorder.ondataavailable = e => { if (e.data.size > 0) chunks.push(e.data) }
    recorder.start()
  } catch (e) {
    stopTracks(stream)
    throw e
  }
  const ended = new Promise<void>(resolve => { recorder.onstop = () => resolve() })
  return {
    async stop() {
      if (recorder.state !== 'inactive') recorder.stop()
      await ended
      stopTracks(stream)
      return toWav(new Blob(chunks, { type: recorder.mimeType }))
    },
    cancel() {
      recorder.ondataavailable = null
      if (recorder.state !== 'inactive') recorder.stop()
      stopTracks(stream)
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
