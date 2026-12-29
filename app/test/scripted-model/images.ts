// The scripted image models: what `AI.run` answers for the image tools in the test build, which has no AI binding. Pictures
// are real PNGs of a flat colour, inline as `data:` addresses, so nothing is fetched and no two are the same file.
// A word in the prompt picks the other answers: `[refused]` the provider's policy refusal, `[short]` one picture fewer
// than asked, `[down]` a failure of the service, `[no credits]` an account with no prepaid credits.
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
  return `data:image/png;base64,${btoa(Array.from(file, b => String.fromCharCode(b)).join(''))}`
}

let made = 0

export async function scriptedImage(_model: string, body: Record<string, unknown>, signal: AbortSignal): Promise<Response> {
  signal.throwIfAborted()
  // A cut-out has no prompt: its answer is one small picture.
  const prompt = String(body.prompt ?? '')
  if (prompt.includes('[refused]')) return Response.json({ success: false, errors: [{ code: 7003, message: 'content_policy_violation' }] }, { status: 400 })
  if (prompt.includes('[down]')) return Response.json({ success: false, errors: [{ code: 7005, message: 'upstream unavailable' }] }, { status: 503 })
  if (prompt.includes('[no credits]')) return Response.json({ success: false, errors: [{ code: 2052, message: 'Insufficient unified billing balance for this request. Your available balance is $0.00.' }] }, { status: 402 })
  const asked = typeof body.n === 'number' ? body.n : 1
  const [w, h] = (/^(\d+)x(\d+)$/.exec(String(body.size ?? '')) ?? /^(\d+):(\d+)$/.exec(String(body.aspect_ratio ?? '')) ?? ['', '1', '1']).slice(1).map(Number) as [number, number]
  const scale = 64 / Math.max(w, h)
  const images: string[] = []
  for (let i = 0; i < asked - (prompt.includes('[short]') ? 1 : 0); i++) {
    made++
    images.push(await flatPng(Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)), [90 + (made * 37) % 120, 110 + (made * 53) % 100, 130 + (made * 71) % 90]))
  }
  if (images.length === 0) return Response.json({ state: 'Completed', result: {} })
  return Response.json({ state: 'Completed', result: { image: images[0], ...(body.n === undefined ? {} : { images }) } })
}
