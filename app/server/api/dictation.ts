// Route 173, `POST /api/dictation` (a clip of the member's voice: 16 kHz mono 16-bit WAV, `audio/wav`): `{ text }`.
// The clip goes to Workers AI's Whisper once and is never kept: no R2, no D1, no log line holds the audio or the text.
// Only a use row (who, when, audio seconds) is written, which is the member's rate limit and the usage figure.
// https://developers.cloudflare.com/workers-ai/models/whisper-large-v3-turbo/ (read 2026-12-05)
import { cleanDictation } from '../../shared/dictation/clean.ts'
import { DICTATION_READ_CAP_BYTES, readWav } from '../../shared/dictation/wav.ts'
import { readCapped, storesOf, writer } from '../db/handler-kit.ts'
import { apiError, apiJson } from '../http.ts'
import type { Handler } from '../routes.ts'

export const DICTATION_MODEL = '@cf/openai/whisper-large-v3-turbo'
/** What a rate-limited member is told to wait (the window is a minute; a slot frees sooner). */
const RETRY_AFTER_SECONDS = '10'

/** Base64 of the bytes, in slices so `String.fromCharCode` never gets an argument list too long. */
function base64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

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
  let out: { text?: string; transcription_info?: { duration?: number } }
  try {
    // English only, with voice activity detection so silence isn't "heard" as words. `initial_prompt` stays empty until the
    // brand's product names can be had without a Shopify call per clip (a follow-up). Called without the AI Gateway, so no
    // gateway log can hold the audio.
    out = await c.env.AI.run(DICTATION_MODEL, { audio: base64(bytes), task: 'transcribe', language: 'en', vad_filter: true })
  } catch (err) {
    // The error's name only: its message can echo the request.
    console.error({ event: 'dictation_failed', requestId: c.requestId, error: err instanceof Error ? err.name : 'unknown' })
    return apiError('unavailable')
  }
  const seconds = out.transcription_info?.duration
  await stores.dictation.settle(use, typeof seconds === 'number' && Number.isFinite(seconds) ? seconds : clip.seconds)
  return apiJson({ text: cleanDictation((out.text ?? '').trim()) })
}
