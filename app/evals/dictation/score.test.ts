import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { PHRASES } from './dataset.ts'
import { hasEntity, summarise, wer } from './score.ts'

describe('wer', () => {
  it('is 0 for the same words, however cased or punctuated', () => expect(wer('Refund order 48213, please.', 'refund order 48213 please')).toBe(0))
  it('counts a substitution, a deletion and an insertion', () => {
    expect(wer('a b c d', 'a x c d')).toBe(0.25)
    expect(wer('a b c d', 'a c d')).toBe(0.25)
    expect(wer('a b c d', 'a b x c d')).toBe(0.25)
  })
  it('is 1 against nothing, and handles an empty reference', () => {
    expect(wer('a b', '')).toBe(1)
    expect(wer('', '')).toBe(0)
    expect(wer('', 'a')).toBe(1)
  })
  test.prop([fc.array(fc.stringMatching(/^[a-z]{1,6}$/), { maxLength: 10 })])('a text against itself is 0', ws => { expect(wer(ws.join(' '), ws.join(' '))).toBe(0) })
  test.prop([fc.array(fc.stringMatching(/^[a-z]{1,6}$/), { minLength: 1, maxLength: 10 }), fc.array(fc.stringMatching(/^[a-z]{1,6}$/), { maxLength: 10 })])('is never negative', (a, b) => { expect(wer(a.join(' '), b.join(' '))).toBeGreaterThanOrEqual(0) })
})

describe('hasEntity', () => {
  it('finds an id or price whole, with sentence punctuation around it', () => {
    expect(hasEntity('Refund order 48213, please.', '48213')).toBe(true)
    expect(hasEntity('It came to $12.50.', '$12.50')).toBe(true)
    expect(hasEntity('Order #204 is late', '#204')).toBe(true)
    expect(hasEntity('Is ts-204 in stock', 'TS-204')).toBe(true)
  })
  it('does not find it inside a longer number, a longer price or another word', () => {
    expect(hasEntity('order 482130', '48213')).toBe(false)
    expect(hasEntity('order 148213', '48213')).toBe(false)
    expect(hasEntity('it came to $12.505', '$12.50')).toBe(false)
    expect(hasEntity('it came to $12.50', '$12')).toBe(false)
    expect(hasEntity('order 48 213', '48213')).toBe(false)
  })
})

describe('the dataset', () => {
  it('has about 50 phrases with unique ids', () => {
    expect(PHRASES.length).toBeGreaterThanOrEqual(50)
    expect(new Set(PHRASES.map(p => p.id)).size).toBe(PHRASES.length)
  })
  it('has each entity whole in its reference, no digit in anything spoken and no em dash', () => {
    for (const p of PHRASES) {
      expect(p.entities.length, p.id).toBeGreaterThan(0)
      for (const e of p.entities) expect(hasEntity(p.reference, e), `${p.id}: ${e}`).toBe(true)
      expect(p.speak, p.id).not.toMatch(/[0-9$#]/)
      expect(p.reference + p.speak, p.id).not.toContain('—')
    }
  })
  it('covers every kind', () => expect(new Set(PHRASES.map(p => p.kind))).toEqual(new Set(['order', 'sku', 'product', 'money', 'mixed'])))
})

describe('summarise', () => {
  it('averages the word error rate and counts entities, overall and by kind', () => {
    const s = summarise([
      { id: 'a', kind: 'order', reference: '', hypothesis: '', wer: 0, entities: [{ entity: '1', ok: true }] },
      { id: 'b', kind: 'money', reference: '', hypothesis: '', wer: 0.5, entities: [{ entity: '2', ok: false }, { entity: '3', ok: true }] },
    ])
    expect(s.all).toEqual({ phrases: 2, wer: 0.25, entities: 3, entityExact: 2 / 3 })
    expect(s.byKind.order).toEqual({ phrases: 1, wer: 0, entities: 1, entityExact: 1 })
  })
})
