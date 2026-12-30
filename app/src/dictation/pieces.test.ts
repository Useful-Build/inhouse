// Transcribing ahead while someone talks. What can go wrong, written first:
//  1. words said after a guess are lost, or said twice;
//  2. the pieces come out in the wrong order;
//  3. a stale guess holds up Finish, or its text is used;
//  4. an order number is cut in two.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { BLOCK_SECONDS, SILENCE } from './pauses'
import { makePieces } from './pieces'

const blocksIn = (seconds: number) => Math.round(seconds / BLOCK_SECONDS)

/** Each block holds its own number, so a clip's text can say which blocks it heard. */
function setUp() {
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
  })
  const sound = (seconds: number, loudness: number) => {
    for (let i = 0; i < blocksIn(seconds); i++) {
      if (loudness >= SILENCE) loud.add(next)
      pieces.hear(new Float32Array([next++]), loudness)
    }
  }
  return { pieces, clips, loud, talk: (seconds: number) => sound(seconds, 0.1), pause: (seconds: number) => sound(seconds, 0), end: async () => Promise.all(pieces.end()) }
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
  it('settles a piece where the model ends a sentence, and starts the next one inside the pause', async () => {
    const t = setUp()
    t.talk(4)
    t.pause(0.3)
    t.talk(1)
    await t.clips[0]!.answer('Refund the order for Maya.')
    t.pause(0.3)
    expect(t.clips[1]!.from).toBeGreaterThan(blocksIn(4))
    expect(t.clips[1]!.from).toBeLessThan(blocksIn(4.3))
    await t.clips[1]!.answer('Then tell her.')
    expect(await t.end()).toEqual(['Refund the order for Maya.', 'Then tell her.'])
  })
  it.each([['Refund order 104.', 4], ['and then', 4], ['Yeah.', 1]])('does not settle "%s" after %i s of talking', async (text, seconds) => {
    const t = setUp()
    t.talk(seconds)
    t.pause(0.3)
    await t.clips[0]!.answer(text)
    t.talk(2)
    t.pause(0.3)
    expect(t.clips[1]!.from).toBe(0)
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

  const part = fc.tuple(fc.constantFrom('talk' as const, 'pause' as const), fc.double({ min: 0.3, max: 9, noNaN: true }), fc.constantFrom(null, 'It ended.', 'and then', 'Order 104.'))
  test.prop([fc.array(part, { minLength: 1, maxLength: 14 })], { numRuns: 60 })('every word is heard once and in order, whatever the model answers and whenever', async parts => {
    const t = setUp()
    const byText = new Map<string, number[]>()
    let answered = 0
    const answer = async (says: string) => {
      const clip = t.clips[answered++]!
      const text = `${answered} ${says}`
      byText.set(text, clip.loud)
      await clip.answer(text)
    }
    for (const [kind, seconds, says] of parts) {
      t[kind](seconds)
      if (says !== null && answered < t.clips.length) await answer(says)
    }
    const texts = t.end()
    while (answered < t.clips.length) await answer('rest')
    const heard = (await texts).flatMap(text => byText.get(text)!)
    expect(heard).toEqual([...t.loud])
  })
})
