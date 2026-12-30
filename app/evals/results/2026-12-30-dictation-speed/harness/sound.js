// Clips as the 16 kHz samples the app hears, and the cuts the app makes in them.
export const RATE = 16_000
const BLOCK = RATE * 0.02
const loudness = block => Math.sqrt(block.reduce((sum, x) => sum + x * x, 0) / block.length)

async function readWav(url) {
  const answer = await fetch(url)
  if (!answer.ok) throw new Error(`${url}: ${answer.status}`)
  const view = new DataView(await answer.arrayBuffer())
  if (view.getUint32(24, true) !== RATE || view.getUint16(22, true) !== 1 || view.getUint16(34, true) !== 16) throw new Error(`${url} is not 16 kHz mono`)
  let at = 12
  while (view.getUint32(at, false) !== 0x64617461) at += 8 + view.getUint32(at + 4, true) // "data"
  return Float32Array.from({ length: view.getUint32(at + 4, true) >> 1 }, (_, i) => view.getInt16(at + 8 + i * 2, true) / 32768)
}

/** The files one after another with `gap` seconds of silence between them. `seconds` cuts it to that length. */
export async function joined(files, gap = 0, seconds = Infinity) {
  const parts = []
  for (const file of files) {
    if (parts.length > 0) parts.push(new Float32Array(gap * RATE))
    parts.push(await readWav(`/clips/${file}`))
  }
  const all = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) { all.set(p, at); at += p.length }
  return all.slice(0, Math.min(all.length, seconds * RATE))
}

/** Without what's quiet after the last word, so "Stop, half a second after the last word" means that. */
export function toLastWord(audio, silence) {
  for (let end = audio.length; end > BLOCK; end -= BLOCK) if (loudness(audio.subarray(end - BLOCK, end)) >= silence) return audio.slice(0, end)
  return audio
}

/** The pieces capture.ts hands over for this sound, by the app's own pause rule. */
export function pieces(audio, makePauses, silence) {
  const pauses = makePauses()
  const out = []
  let from = 0
  let to = 0
  let loudest = 0
  const hand = end => {
    if (loudest >= silence && end - from >= 0.3 * RATE) out.push(audio.slice(from, end))
    from = end
    loudest = 0
  }
  while (to + BLOCK <= audio.length) {
    const loud = loudness(audio.subarray(to, to + BLOCK))
    to += BLOCK
    loudest = Math.max(loudest, loud)
    const cut = pauses(loud)
    if (cut > 0) hand(from + cut * BLOCK)
  }
  hand(audio.length)
  return out
}
