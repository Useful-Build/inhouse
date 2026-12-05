// The one transcription call: a clip (the 16 kHz mono WAV of shared/dictation/wav.ts) to cleaned text. The route
// (server/api/dictation.ts) and the accuracy eval (evals/dictation/) both go through it, so the eval measures what ships.
// https://developers.cloudflare.com/workers-ai/models/whisper-large-v3-turbo/ (read 2026-12-05)
import { cleanDictation } from '../../shared/dictation/clean.ts'

export const DICTATION_MODEL = '@cf/openai/whisper-large-v3-turbo'

/** The part of the AI binding this call needs (the eval passes a REST-backed one). */
export interface TranscribeAi {
  run(model: typeof DICTATION_MODEL, input: { audio: string; task: 'transcribe'; language: 'en'; vad_filter: true; initial_prompt?: string }, options?: { signal?: AbortSignal }): Promise<unknown>
}

/** Base64 of the bytes, in slices so `String.fromCharCode` never gets an argument list too long. */
export function base64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

/**
 * English only, with voice activity detection so silence isn't "heard" as words. `o.initialPrompt` (product names) stays
 * unset until they can be had without a Shopify call per clip (a follow-up). Throws what the binding throws.
 */
export async function transcribeClip(ai: TranscribeAi, wav: Uint8Array, o: { initialPrompt?: string; signal?: AbortSignal } = {}): Promise<{ text: string; seconds: number | null }> {
  const out = (await ai.run(DICTATION_MODEL, {
    audio: base64(wav), task: 'transcribe', language: 'en', vad_filter: true,
    ...(o.initialPrompt ? { initial_prompt: o.initialPrompt } : {}),
  }, o.signal ? { signal: o.signal } : undefined)) as { text?: string; transcription_info?: { duration?: number } }
  const seconds = out.transcription_info?.duration
  return { text: cleanDictation((out.text ?? '').trim()), seconds: typeof seconds === 'number' && Number.isFinite(seconds) ? seconds : null }
}
