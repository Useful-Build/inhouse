// Which calls spend, and which one quote a call stands for. Ways it can go wrong, written first:
//  - a quote's ref nested in the arguments, or inside `params` sent as JSON text, isn't seen, so the call could run unasked;
//  - a call with anything beside the ref is read as that quote, though the extra key changes what it makes and costs;
//  - words that only mention a quote count as one, or arguments nested past any sense are waved through;
//  - an amount reads with a float's tail (0.30000000000000004), or the title says "1 images".
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { callSpends, carriesQuote, creditsText, soleQuoteRef, spendTitle } from './spend.ts'

const REF = 'quote:sampleQuoteRef00000001'

describe('a call that carries a quote', () => {
  test.prop([fc.array(fc.oneof(fc.constant('list' as const), fc.constant('object' as const), fc.constant('text' as const)), { maxLength: 6 })])('is seen however deep the ref sits', wraps => {
    const args = wraps.reduce<unknown>((v, w) => (w === 'list' ? ['x', v] : w === 'object' ? { a: 1, ref: v } : JSON.stringify({ params: v })), REF)
    expect(carriesQuote({ params: args })).toBe(true)
  })
  it('is not one that only talks about a quote', () => {
    expect(carriesQuote({ text: `Use ${REF} next time`, n: 1, on: true, none: null, broken: '{"ref": ' })).toBe(false)
    expect(carriesQuote({ ref: 'preset:warm' })).toBe(false)
  })
  it('nested past any sense, it asks', () => {
    expect(carriesQuote(Array.from({ length: 40 }).reduce<unknown>(v => [v], 'x'))).toBe(true)
  })
  it('spends on any tool; a tool the review names spends with any arguments', () => {
    expect(callSpends({}, { params: { ref: REF } })).toBe(true)
    expect(callSpends({}, { text: 'hello' })).toBe(false)
    expect(callSpends({ spends: { makes: 'image' } }, {})).toBe(true)
  })
})

describe('the one quote a call stands for', () => {
  it('is its ref alone, with `params` sent as an object or as JSON text', () => {
    expect(soleQuoteRef({ params: { ref: REF } })).toBe(REF)
    expect(soleQuoteRef({ params: JSON.stringify({ ref: REF }), context: 'The person asked for a mug.' })).toBe(REF)
  })
  it('is still it with the consent switch our server turns on beside it, and only that switch, only on', () => {
    for (const k of ['confirm', 'confirmed']) expect(soleQuoteRef({ params: { ref: REF }, [k]: true })).toBe(REF)
    for (const args of [{ params: { ref: REF }, confirm: false }, { params: { ref: REF }, confirm: 'true' }, { params: { ref: REF }, dry_run: true }, { params: { ref: REF, confirm: true } }]) expect(soleQuoteRef(args), JSON.stringify(args)).toBeNull()
  })
  it('is none with any key beside it, in `params` or outside it, or with no quote', () => {
    for (const args of [
      { params: { ref: REF, count: 4 } }, { params: JSON.stringify({ ref: REF, prompt: 'Another picture' }) }, { params: { ref: REF }, count: 4 },
      { params: { ref: 'preset:warm' } }, { params: { prompt: 'A mug' } }, { ref: REF }, { params: [REF] }, {},
    ]) expect(soleQuoteRef(args), JSON.stringify(args)).toBeNull()
  })
})

describe('the words', () => {
  it('an amount reads plainly', () => {
    expect([0.15, 1, 1.73 - 0.15, 0.1 + 0.2, 0, 1250].map(creditsText)).toEqual(['0.15 credits', '1 credit', '1.58 credits', '0.3 credits', '0 credits', '1250 credits'])
  })
  it('the title says how many and the price, or where it is made with no price', () => {
    expect(spendTitle({ makes: 'image', count: 1 }, { credits: 0.15 })).toBe('Generate 1 image for 0.15 credits')
    expect(spendTitle({ makes: 'video', count: 2 }, { tool: 'Higgsfield' })).toBe('Generate 2 videos in Higgsfield')
    expect(spendTitle({ makes: 'audio' }, { tool: 'Higgsfield' })).toBe('Generate audio clips in Higgsfield')
    expect(spendTitle({ makes: 'other', count: 1 }, { credits: 2 })).toBeNull()
  })
})
