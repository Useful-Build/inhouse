// Transcribing ahead while someone talks. What can go wrong, written first:
//  1. words said after a guess are lost, or said twice;
//  2. the pieces come out in the wrong order;
//  3. a stale guess holds up Finish, or its text is used;
//  4. an order number is cut in two, or a sentence is cut on the word of a model that ends one at every pause.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { BLOCK_SECONDS } from './pauses'
import { makePieces } from './pieces'

const SOFT = 0.004
const blocksIn = (seconds: number) => Math.round(seconds / BLOCK_SECONDS)

/** Each block holds its own number, so a clip's text can say which blocks it heard. */
function setUp(how: { ahead?: () => boolean; cutEarly?: boolean } = {}) {
  let next = 0
  const clips: { from: number; to: number; loud: number[]; cancelled: boolean; answer: (text: string) => Promise<void>; fail: () => Promise<void> }[] = []
  const loud = new Set<number>()
  const settled = () => new Promise<void>(resolve => setTimeout(resolve))
  const pieces = makePieces(blocks => {
    const ids = blocks.map(b => b[0]!)
    let done!: (text: string) => void
    let failed!: (e: Error) => void
    const text = new Promise<string>((resolve, reject) => { done = resolve; failed = reject })
    text.catch(() => {})
    const clip = {
      from: ids[0]!, to: ids.at(-1)! + 1, loud: ids.filter(id => loud.has(id)), cancelled: false,
      answer: (t: string) => { done(t); return settled() }, fail: () => { failed(new Error('stuck')); return settled() },
    }
    clips.push(clip)
    return { text, cancel: () => { clip.cancelled = true } }
  }, how)
  const sound = (seconds: number, loudness: number) => { // From 0.004, a soft voice, it's something that was said.
    for (let i = 0; i < blocksIn(seconds); i++) {
      if (loudness >= SOFT) loud.add(next)
      pieces.hear(new Float32Array([next++]), loudness)
    }
  }
  return { pieces, clips, loud, talk: (seconds: number) => sound(seconds, 0.1), whisper: (seconds: number) => sound(seconds, SOFT), breathe: (seconds: number) => sound(seconds, 0.003), pause: (seconds: number) => sound(seconds, 0), end: async () => Promise.all(pieces.end()) }
}

describe('transcribing ahead', () => {
  it('has the text ready when Finish comes in the pause it was guessed at', async () => {
    const t = setUp()
    t.talk(4)
    t.pause(0.3)
    expect(t.clips).toHaveLength(1)
    await t.clips[0]!.answer('Order 104')
    t.pause(0.5)
    expect(await t.end()).toEqual(['Order 104'])
    expect(t.clips).toHaveLength(1)
  })
  it('waits for the guess that is still running, instead of starting over', async () => {
    const t = setUp()
    t.talk(4)
    t.pause(0.3)
    const text = t.end()
    expect(t.clips).toHaveLength(1)
    expect(t.clips[0]!.cancelled).toBe(false)
    void t.clips[0]!.answer('Tell the customer.')
    expect(await text).toEqual(['Tell the customer.'])
  })
  it('throws the guess away when more was said, and hears the whole piece again', async () => {
    const t = setUp()
    t.talk(4)
    t.pause(0.3)
    t.talk(1)
    const text = t.end()
    expect(t.clips[0]!.cancelled).toBe(true)
    expect(t.clips[1]).toMatchObject({ from: 0, to: blocksIn(5.3) })
    void t.clips[1]!.answer('all of it')
    expect(await text).toEqual(['all of it'])
  })
  it('transcribes only finished pieces when the model is too slow to guess ahead', async () => {
    const t = setUp({ ahead: () => false })
    t.talk(4)
    t.pause(0.5)
    t.talk(9)
    expect(t.clips).toHaveLength(0)
    t.pause(0.8)
    expect(t.clips).toHaveLength(1)
    t.talk(3)
    t.pause(0.5)
    const text = t.end()
    expect(t.clips).toHaveLength(2)
    void t.clips[0]!.answer('one')
    void t.clips[1]!.answer('two')
    expect(await text).toEqual(['one', 'two'])
  })
  it('guesses once in a pause, never at the gap between two words, and one at a time', async () => {
    const t = setUp()
    t.pause(1)
    t.talk(1)
    t.pause(0.1)
    t.talk(1)
    expect(t.clips).toHaveLength(0)
    t.pause(2)
    t.talk(1)
    t.pause(0.5)
    expect(t.clips).toHaveLength(1)
    await t.clips[0]!.answer('and')
    t.pause(0.1)
    expect(t.clips).toHaveLength(2)
  })
  it('cuts after a sentence once the next guess still ends it there, inside the pause', async () => {
    const t = setUp({ cutEarly: true })
    t.talk(4)
    t.pause(0.3)
    await t.clips[0]!.answer('Refund it for Maya.')
    t.talk(2)
    t.pause(0.3)
    // Not cut on the first guess alone: this one hears it all.
    expect(t.clips[1]!.from).toBe(0)
    await t.clips[1]!.answer('Refund it for Maya. Then tell her.')
    t.talk(2)
    t.pause(0.3)
    expect(t.clips[2]!.from).toBeGreaterThan(blocksIn(4))
    expect(t.clips[2]!.from).toBeLessThan(blocksIn(4.3))
    await t.clips[2]!.answer('Then tell her it shipped.')
    expect(await t.end()).toEqual(['Refund it for Maya.', 'Then tell her it shipped.'])
  })
  it('has the rest of the text ready after a cut, when Finish comes in that pause', async () => {
    const t = setUp({ cutEarly: true })
    t.talk(4)
    t.pause(0.3)
    await t.clips[0]!.answer('Refund it for Maya.')
    t.talk(2)
    t.pause(0.3)
    await t.clips[1]!.answer('Refund it for Maya. Then tell her.')
    expect(await t.end()).toEqual(['Refund it for Maya.', 'Then tell her.'])
    expect(t.clips).toHaveLength(2)
  })
  it.each([
    ['the words changed', 4, 'Ship the B to P.', 'Ship the bundle today.'],
    ['an order number went on', 6, 'Refund order 104.', 'Refund order 104 42 today.'],
    ['a code went on', 6, 'How many LAMP-seven?', 'How many LAMP-seven are left?'],
    ['the piece is only a word or two', 1, 'Yeah.', 'Yeah. That works.'],
    ['the sentence went on and the piece is short', 4, 'Votes are not gained.', 'Votes are not gained by fear.'],
  ])('does not cut when %s', async (_, seconds, first, then) => {
    const t = setUp({ cutEarly: true })
    t.talk(seconds)
    t.pause(0.3)
    await t.clips[0]!.answer(first)
    t.talk(1)
    t.pause(0.3)
    await t.clips[1]!.answer(then)
    t.talk(1)
    t.pause(0.3)
    expect(t.clips[2]!.from).toBe(0)
  })
  it('cuts a long sentence with the punctuation it has in context, and goes on in small letters', async () => {
    const t = setUp({ cutEarly: true })
    t.talk(6)
    t.pause(0.3)
    await t.clips[0]!.answer('Votes are not gained by playing on fears.')
    t.talk(1)
    t.pause(0.3)
    await t.clips[1]!.answer('Votes are not gained by playing on fears, because.')
    t.talk(1)
    const text = t.end()
    expect(t.clips[2]!.from).toBeGreaterThan(blocksIn(6))
    void t.clips[2]!.answer('Because elections pass.')
    expect(await text).toEqual(['Votes are not gained by playing on fears,', 'because elections pass.'])
  })
  it('hears a piece under 12 s whole, unless it was told to cut early', async () => {
    const t = setUp()
    t.talk(6)
    t.pause(0.3)
    await t.clips[0]!.answer('Refund it for Maya.')
    t.talk(4)
    t.pause(0.3)
    await t.clips[1]!.answer('Refund it for Maya. Then tell her.')
    t.talk(4)
    t.pause(0.3)
    expect(t.clips[2]!.from).toBe(0)
    await t.clips[2]!.answer('Refund it for Maya. Then tell her. She waits.')
    expect(await t.end()).toEqual(['Refund it for Maya. Then tell her. She waits.'])
  })
  it('starts to guess in the pause it is in once it may', () => {
    let ready = false
    const t = setUp({ ahead: () => ready })
    t.talk(1)
    t.pause(0.5)
    expect(t.clips).toHaveLength(0)
    ready = true
    t.pause(0.02)
    expect(t.clips).toHaveLength(1)
  })
  // After 10 s of talk the quiet moments are too few to show in the whole, and the soft word itself is the quietest part.
  it.each([4, 10])('hears words said too softly to count as a voice, after the pause that was guessed and %i s of talk', async seconds => {
    const t = setUp()
    t.talk(seconds)
    t.pause(0.3)
    await t.clips[0]!.answer('Ship it today.')
    t.whisper(0.4)
    const text = t.end()
    expect(t.clips[1]).toMatchObject({ from: 0, to: blocksIn(seconds + 0.7) })
    void t.clips[1]!.answer('Ship it today, please.')
    expect(await text).toEqual(['Ship it today, please.'])
  })
  it('guesses again after a breath in the same pause, once it is over', async () => {
    const t = setUp()
    t.talk(4)
    t.pause(0.3)
    await t.clips[0]!.answer('one')
    t.breathe(0.5)
    t.pause(0.1)
    expect(t.clips).toHaveLength(1)
    t.pause(0.1)
    expect(t.clips).toHaveLength(2)
  })
  it('does not take the click of the mouse on Finish for a word', async () => {
    const t = setUp()
    t.talk(4)
    t.pause(0.3)
    t.talk(0.08)
    const text = t.end()
    expect(t.clips).toHaveLength(1)
    void t.clips[0]!.answer('All of it.')
    expect(await text).toEqual(['All of it.'])
  })
  it('uses the guess at a long pause too, and forgets one that is out of date', async () => {
    const t = setUp()
    t.talk(13)
    t.pause(1)
    t.talk(1)
    t.pause(0.3)
    expect(t.clips.map(c => c.from > 0)).toEqual([false, true])
    await t.clips[0]!.answer('first')
    await t.clips[1]!.answer('second')
    expect(await t.end()).toEqual(['first', 'second'])
  })
  it('hands on why a guess failed only when its text was needed', async () => {
    const t = setUp()
    t.talk(4)
    t.pause(0.3)
    await t.clips[0]!.fail()
    await expect(t.end()).rejects.toThrow('stuck')
    const again = setUp()
    again.talk(4)
    again.pause(0.3)
    await again.clips[0]!.fail()
    again.talk(1)
    const text = again.end()
    void again.clips[1]!.answer('fine')
    expect(await text).toEqual(['fine'])
  })
  it('transcribes nothing for silence or a click, and stops the model when the recording is dropped', async () => {
    const t = setUp()
    t.pause(40)
    expect(await t.end()).toEqual([])
    const click = setUp()
    click.talk(0.1)
    expect(await click.end()).toEqual([])
    const dropped = setUp()
    dropped.talk(4)
    dropped.pause(0.3)
    dropped.pieces.drop()
    expect(dropped.clips[0]!.cancelled).toBe(true)
  })
  it('keeps the words said between the quietest moment and the 30 s limit', async () => {
    const t = setUp()
    t.talk(31)
    const text = t.end()
    for (const clip of t.clips) void clip.answer(`${clip.from}-${clip.to}`)
    expect(await text).toHaveLength(2)
    expect(t.clips.at(-1)!.to).toBe(blocksIn(31))
  })

  // A model that hears every word, ends each clip with a full stop and starts it with a capital, as the real one does.
  const part = fc.record({ talk: fc.double({ min: 0.1, max: 4, noNaN: true }), pause: fc.double({ min: 0.2, max: 2, noNaN: true }), mark: fc.constantFrom('', '', ',', '.'), answers: fc.boolean() })
  test.prop([fc.array(part, { minLength: 1, maxLength: 24 }), fc.boolean(), fc.boolean()])('every word is written once and in order, whenever the model answers', async (parts, ahead, cutEarly) => {
    const t = setUp({ ahead: () => ahead, cutEarly })
    /** The word each block belongs to. */
    const wordAt = new Map<number, number>()
    const letters = (n: number) => `w${String.fromCharCode(97 + (n % 26))}${n >= 26 ? 'x' : 'y'}`
    let answered = 0
    const answer = async () => {
      const said = [...new Set(t.clips[answered]!.loud.map(id => wordAt.get(id)!))].map(n => letters(n) + parts[n]!.mark).join(' ').replace(/[.,]?$/, '.')
      await t.clips[answered++]!.answer(said[0]!.toUpperCase() + said.slice(1))
    }
    for (const [n, p] of parts.entries()) {
      const before = t.loud.size
      t.talk(p.talk)
      for (const id of [...t.loud].slice(before)) wordAt.set(id, n)
      t.pause(p.pause)
      if (p.answers) while (answered < t.clips.length) await answer()
    }
    const texts = t.end()
    while (answered < t.clips.length) await answer()
    expect((await Promise.all(await texts)).join(' ').toLowerCase().replace(/[.,]/g, '')).toBe(parts.map((_, n) => letters(n)).join(' '))
  })
})
