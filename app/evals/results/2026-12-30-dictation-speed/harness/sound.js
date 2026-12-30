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

/** `seconds` of the room the clip was said in: its quietest fifth of a second, there and back again. Nobody stops talking into nothing. */
export function room(audio, seconds) {
  const blocks = blocksOf(audio)
  const levels = blocks.map(loudness)
  let from = 0
  let quietest = Infinity
  for (let i = 0; i + 10 <= blocks.length; i++) {
    const level = Math.max(...levels.slice(i, i + 10))
    if (level < quietest) { quietest = level; from = i * BLOCK }
  }
  const length = 10 * BLOCK
  return Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => audio[from + (i % (2 * length) < length ? i % length : length - 1 - i % length)])
}

/** Without what's quiet after the last word, so "Stop, half a second after the last word" means that. */
export function toLastWord(audio, silence) {
  for (let end = audio.length; end > BLOCK; end -= BLOCK) if (loudness(audio.subarray(end - BLOCK, end)) >= silence) return audio.slice(0, end)
  return audio
}

const blocksOf = audio => Array.from({ length: Math.floor(audio.length / BLOCK) }, (_, i) => audio.slice(i * BLOCK, (i + 1) * BLOCK))

/**
 * The clip through the app's own pieces.ts, on a computer that transcribes in no time: every pause gets its guess, so this
 * makes as many cuts as the app ever can. `write` answers the text of the samples `from` to `to`.
 */
export async function inPieces(audio, makePieces, write) {
  const blocks = blocksOf(audio)
  const index = new Map(blocks.map((block, i) => [block, i]))
  const clips = []
  let last = Promise.resolve()
  const talk = makePieces(part => {
    const from = index.get(part[0]) * BLOCK
    const row = { from: from / RATE, seconds: part.length * BLOCK / RATE }
    clips.push(row)
    const text = last.then(() => write(from, from + part.length * BLOCK)).then(t => { row.text = t; return t })
    last = text.catch(() => {})
    return { text, cancel() {} }
  })
  for (const block of blocks) {
    const before = clips.length
    talk.hear(block, loudness(block))
    if (clips.length > before) { await last; await new Promise(resolve => setTimeout(resolve)) }
  }
  return { texts: await Promise.all(talk.end()), clips }
}

/** The clip as the app cut it before pieces.ts was there, by its old pause rule. */
export async function byPauses(audio, makePauses, silence, write) {
  const pauses = makePauses()
  const loud = blocksOf(audio).map(loudness)
  const clips = []
  const texts = []
  let from = 0
  const hand = async (to, end) => {
    if (loud.slice(from, to).some(l => l >= silence) && (end - from * BLOCK) >= 0.3 * RATE) {
      texts.push(await write(from * BLOCK, end))
      clips.push({ from: from * BLOCK / RATE, seconds: end / RATE - from * BLOCK / RATE, text: texts.at(-1) })
    }
    from = to
  }
  for (const [i, l] of loud.entries()) {
    const cut = pauses(l)
    // The open piece started at `from`, so that's where the cut is counted from.
    if (cut > 0 && i >= from) await hand(from + cut, (from + cut) * BLOCK)
  }
  await hand(loud.length, audio.length)
  return { texts, clips }
}
