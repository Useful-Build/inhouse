// Clips as the 16 kHz samples the app hears, and in the pieces the app makes of them.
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

/**
 * The clip through the app's own pieces.ts, on a computer that transcribes in no time: every pause gets its guess, so this
 * makes as many cuts as the app ever can. `write` answers a clip's text.
 */
export async function inPieces(audio, makePieces, write) {
  const clips = []
  let last = Promise.resolve()
  const talk = makePieces(blocks => {
    const clip = new Float32Array(blocks.length * BLOCK)
    blocks.forEach((block, i) => clip.set(block, i * BLOCK))
    const row = { seconds: clip.length / RATE }
    clips.push(row)
    const text = last.then(() => write(clip)).then(t => { row.text = t; return t })
    last = text.catch(() => {})
    return { text, cancel() {} }
  })
  for (let at = 0; at + BLOCK <= audio.length; at += BLOCK) {
    const block = audio.slice(at, at + BLOCK)
    const before = clips.length
    talk.hear(block, loudness(block))
    if (clips.length > before) { await last; await new Promise(resolve => setTimeout(resolve)) }
  }
  return { texts: await Promise.all(talk.end()), clips }
}
