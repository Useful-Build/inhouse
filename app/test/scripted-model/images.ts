// The scripted image models: what OpenRouter's Images API answers the image tools in the test build, which reaches no gateway. Pictures
// are real PNGs of a flat colour, inline, so nothing is fetched and no two are the same file.
// A word in the prompt picks the other answers: `[refused]` the provider's policy refusal, `[short]` one picture fewer
// than asked, `[down]` a failure of the service, `[no credits]` an account with no credits left.
import { concat, pngChunk, zlib } from '../../server/files-io/testing/images.ts'

const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]

async function flatPng(width: number, height: number, rgb: readonly number[]): Promise<string> {
  const row = [0, ...Array.from({ length: width }, () => rgb).flat()]
  const file = concat(
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    pngChunk('IHDR', [...u32(width), ...u32(height), 8, 2, 0, 0, 0]),
    pngChunk('IDAT', await zlib(new Uint8Array(Array.from({ length: height }, () => row).flat()))),
    pngChunk('IEND', []),
  )
  return btoa(Array.from(file, b => String.fromCharCode(b)).join(''))
}

let made = 0

export async function scriptedImage(body: Record<string, unknown>, signal: AbortSignal): Promise<Response> {
  signal.throwIfAborted()
  // A cut-out has no prompt: its answer is one small picture.
  const prompt = String(body.prompt ?? '')
  const refuse = (code: number, message: string, metadata: Record<string, unknown>) => Response.json({ error: { code, message, metadata } }, { status: code })
  if (prompt.includes('[refused]')) return refuse(403, 'Provider returned error', { error_type: 'content_policy_violation' })
  if (prompt.includes('[down]')) return refuse(502, 'Provider returned error', { error_type: 'provider_unavailable' })
  if (prompt.includes('[no credits]')) return refuse(402, 'Insufficient credits. Add more using https://openrouter.ai/credits', { limit_source: 'openrouter_credits' })
  const asked = typeof body.n === 'number' ? body.n : 1
  const [w, h] = (/^(\d+):(\d+)$/.exec(String(body.aspect_ratio ?? '')) ?? ['', '1', '1']).slice(1).map(Number) as [number, number]
  const scale = 64 / Math.max(w, h)
  const images: string[] = []
  for (let i = 0; i < asked - (prompt.includes('[short]') ? 1 : 0); i++) {
    made++
    images.push(await flatPng(Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)), [90 + (made * 37) % 120, 110 + (made * 53) % 100, 130 + (made * 71) % 90]))
  }
  return Response.json({ created: 0, data: images.map(b64_json => ({ b64_json, media_type: 'image/png' })) })
}
