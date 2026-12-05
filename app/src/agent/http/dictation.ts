// Dictation over HTTP (route 173): a recorded clip (16 kHz mono WAV) to text. Plain code, no zod (the entry's size budget, schemas.ts).
import type { Transport } from './transport'

/** A transcription is one model call on a clip of up to a minute. */
const DICTATE_TIMEOUT_MS = 60_000

export const postDictation = (http: Transport, wav: Blob, signal?: AbortSignal): Promise<{ text: string }> =>
  http.call({ method: 'POST', path: '/api/dictation', schema: 'dictation', bytes: { data: wav, type: 'audio/wav' }, ...(signal ? { signal } : {}), timeoutMs: DICTATE_TIMEOUT_MS })
