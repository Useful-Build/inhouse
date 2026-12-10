// The demo's live words, as the product's live lane sends them: the status line's states and the answer's words as the
// model writes them, each text before its stored part. Ways it can fail:
//  1. no Thinking state at the turn's start, or no Writing before the words;
//  2. a block's words skip or overlap (an offset that isn't the text so far), or differ from the stored part they precede;
//  3. a stored part comes before its live words, or live words come after it;
//  4. a run nobody follows live is slower than before (its parts wait on words no tab shows).
import { describe, expect, it, vi } from 'vitest'
import type { LiveFrame, RunFrame } from './types'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
const { MockAgent } = await import('./mock')
const { wordPieces } = await import('./mock-chat')

type Seen = { live: LiveFrame } | { stored: RunFrame['event']; at: number }
let sent = 0

/** One demo turn in a chat, followed live or not; everything it sent, in order, with the fake clock's time of each part. */
async function turn(followLive: boolean): Promise<Seen[]> {
  store.clear()
  const a = new MockAgent()
  await a.getChat('order-tags') // loads the chat's stores (real I/O) before the fake clock starts
  vi.useFakeTimers()
  const seen: Seen[] = []
  try {
    // The fake clock, read as the steps it took (50 ms each).
    let at = 0
    const s = await a.send('order-tags', { clientTurnKey: `live-words-${String(++sent).padStart(4, '0')}`, text: 'Which orders are stuck?', model: 'sonnet' })
    const off = a.attach(s.runId, f => seen.push({ stored: f.event, at }), 0, undefined, followLive ? frames => frames.forEach(live => seen.push({ live })) : undefined)
    for (; at < 2400; at++) await vi.advanceTimersByTimeAsync(50)
    off()
  } finally { vi.useRealTimers() }
  return seen
}

describe('the demo streams the answer as the product does', () => {
  it('says Thinking, then Writing, then each text as it is written, right before its stored part', async () => {
    const seen = await turn(true)
    const live = seen.flatMap(s => ('live' in s ? [s.live] : []))
    expect(live[0]).toMatchObject({ kind: 'state', state: 'thinking' })
    const texts = seen.flatMap(s => ('stored' in s && s.stored.type === 'part' && s.stored.part.type === 'text' ? [s.stored.part.text] : []))
    expect(texts.length).toBeGreaterThan(0)
    // Each block, in order: Writing, its words at the offsets of the text so far, then its stored part with the same text.
    let i = seen.findIndex(s => 'live' in s && s.live.kind === 'state' && s.live.state === 'writing')
    texts.forEach((text, block) => {
      expect(seen[i], `block ${block} starts with Writing`).toMatchObject({ live: { kind: 'state', state: 'writing' } })
      let words = ''
      for (i++; 'live' in seen[i]!; i++) {
        const f = (seen[i] as { live: LiveFrame }).live
        expect(f).toMatchObject({ kind: 'text', block, offset: words.length })
        if (f.kind === 'text') words += f.text
      }
      expect(seen[i], 'the stored part comes right after its words').toMatchObject({ stored: { type: 'part', part: { type: 'text', text } } })
      expect(words).toBe(text)
      i = seen.findIndex((s, j) => j > i && 'live' in s)
    })
    expect(i, 'no live frame after the last text part').toBe(-1)
  })

  it('a run nobody follows live gets its parts when it did before, and no frame is kept for later', async () => {
    const followed = await turn(true)
    const alone = await turn(false)
    const partsAt = (seen: Seen[]) => seen.flatMap(s => ('stored' in s && s.stored.type === 'part' ? [s.at] : []))
    expect(alone.every(s => 'stored' in s)).toBe(true)
    expect(partsAt(alone).length).toBe(partsAt(followed).length)
    expect(partsAt(alone).at(-1)!).toBeLessThan(partsAt(followed).at(-1)!)
  })

  it("cuts a text at whole words, about twenty pieces at most, that put it back together exactly", () => {
    for (const text of ['', 'One', 'Two words', ' leading and trailing ', 'a'.repeat(5000), Array.from({ length: 300 }, (_, k) => `w${k}`).join(' \n')]) {
      const pieces = wordPieces(text)
      expect(pieces.join('')).toBe(text)
      expect(pieces.length).toBeLessThanOrEqual(20)
      expect(pieces.every(p => p.length > 0)).toBe(true)
    }
  })
})
