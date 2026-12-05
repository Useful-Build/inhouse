// Route 173, `POST /api/dictation` (a clip of the member's voice: 16 kHz mono 16-bit WAV, `audio/wav`): `{ text }`.
// The clip goes to Workers AI's Whisper once and is never kept: no R2, no D1, no log line holds the audio or the text.
// Only a use row (who, when, audio seconds) is written, which is the member's rate limit and the usage figure.
// https://developers.cloudflare.com/workers-ai/models/whisper-large-v3-turbo/ (read 2026-12-05)
import { DICTATION_READ_CAP_BYTES, readWav } from '../../shared/dictation/wav.ts'
import { readCapped, storesOf, writer } from '../db/handler-kit.ts'
import { transcribeClip } from '../dictation/transcribe.ts'
import { apiError, apiJson } from '../http.ts'
import type { Handler } from '../routes.ts'

/** What a rate-limited member is told to wait (the window is a minute; a slot frees sooner). */
const RETRY_AFTER_SECONDS = '10'

export const transcribeDictation: Handler = async c => {
  const at = writer(c)
  c.access.requireObject({ ownerId: at.actorId })
  if (c.request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'audio/wav') return apiError('invalid', { reason: 'bad_type' })
  const bytes = await readCapped(c.request, DICTATION_READ_CAP_BYTES)
  if (bytes === null) return apiError('invalid', { reason: 'too_large' })
  const clip = readWav(bytes)
  if (!clip.ok) return apiError('invalid', { reason: clip.reason })
  const stores = storesOf(c)
  const use = await stores.dictation.claim(at.actorId, at.nowMs)
  if (use === null) return apiError('rate_limited', { headers: { 'Retry-After': RETRY_AFTER_SECONDS } })
  let done: { text: string; seconds: number | null }
  try {
    // Called without the AI Gateway, so no gateway log can hold the audio.
    done = await transcribeClip(c.env.AI, bytes)
  } catch (err) {
    // The error's name only: its message can echo the request.
    console.error({ event: 'dictation_failed', requestId: c.requestId, error: err instanceof Error ? err.name : 'unknown' })
    return apiError('unavailable')
  }
  await stores.dictation.settle(use, done.seconds ?? clip.seconds)
  return apiJson({ text: done.text })
}
