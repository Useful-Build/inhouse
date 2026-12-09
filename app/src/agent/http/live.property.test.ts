// What a `changed` notice makes stale in a tab, and who reads again (live.ts). Ways it can fail, written first:
//  1. a page that keeps its own copy of a named list isn't told, or is told for a list it didn't ask about;
//  2. a page listening to several lists of one notice reads once per list (a burst of reads for one change);
//  3. a name this build doesn't know (a newer server's) throws, or tells someone;
//  4. the audit log goes stale on a person's own change (their chats, their settings), or stays fresh after a shared one;
//  5. a listener that stopped is still told;
//  6. two reads of one list overlap (an older answer can land last), or a change during a read is never read;
//  7. a change under an open editor reads at once, or is forgotten when the editor closes.
// The oracles are worked out here from the lists themselves, never by calling the code under test.
import { fc, test } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { LIVE_LISTS, PERSON_LISTS } from '../../../shared/contract/keys'
import { runs } from '../../../shared/testing/prop-runs'
import type { LiveRead } from '../types'
import { ChangeListeners, holdable, oneAtATime, staleAfter } from './live'

const params = { numRuns: runs('default') }
const READS: readonly LiveRead[] = [...LIVE_LISTS, 'audit']
const name = fc.oneof(fc.constantFrom(...LIVE_LISTS), fc.constantFrom('nope', 'audit', 'constructor', ''))
const notice = fc.array(name, { maxLength: 8 })
/** The oracle: the known names of a notice, and the audit log when one of them is the team's. */
const expected = (names: readonly string[]): Set<string> => {
  const known = names.filter(n => (LIVE_LISTS as readonly string[]).includes(n))
  const shared = known.some(n => !(PERSON_LISTS as readonly string[]).includes(n))
  return new Set(shared ? [...known, 'audit'] : known)
}

describe('staleAfter', () => {
  test.prop([notice], params)('names each known list once, drops the rest, and adds the audit log only for a shared list', names => {
    const got = staleAfter(names)
    expect(new Set(got).size).toBe(got.length)
    expect(new Set<string>(got)).toEqual(expected(names))
  })
  test('a person\'s own lists leave the audit log alone; every list after a gap makes it stale', () => {
    expect(staleAfter(['chat', 'personal'])).toEqual(['chat', 'personal'])
    expect(staleAfter(LIVE_LISTS)).toEqual([...LIVE_LISTS, 'audit'])
  })
})

describe('ChangeListeners', () => {
  const subs = fc.array(fc.record({ lists: fc.uniqueArray(fc.constantFrom(...READS), { minLength: 1, maxLength: 4 }), stopped: fc.boolean() }), { maxLength: 6 })
  test.prop([subs, fc.array(notice, { maxLength: 6 })], params)('each notice tells a listener once when one of its lists is stale, and never otherwise', (pages, notices) => {
    const hub = new ChangeListeners()
    const told = pages.map(() => 0)
    const stops = pages.map((p, i) => hub.on(p.lists, () => { told[i]++ }))
    pages.forEach((p, i) => { if (p.stopped) stops[i]() })
    const want = pages.map(() => 0)
    for (const names of notices) {
      hub.tell(staleAfter(names))
      const stale = expected(names)
      pages.forEach((p, i) => { if (!p.stopped && p.lists.some(l => stale.has(l))) want[i]++ })
    }
    expect(told).toEqual(want)
  })
})

describe('oneAtATime', () => {
  // Each step is a change (a call) or the read out now answering.
  test.prop([fc.array(fc.constantFrom('change', 'answer'), { maxLength: 30 })], params)('never two reads at once, and the last read always starts after the last change', steps => {
    let out: (() => void) | null = null
    let starts = 0
    let lastChangeAt = -1
    let lastStartAt = -1
    let clock = 0
    const run = oneAtATime(() => {
      expect(out).toBeNull()
      starts++
      lastStartAt = clock++
      return new Promise<void>(resolve => { out = resolve })
    })
    const answer = async () => { const r = out; out = null; r?.(); await Promise.resolve(); await Promise.resolve() }
    return (async () => {
      for (const s of steps) {
        if (s === 'change') { lastChangeAt = clock++; run() } else await answer()
      }
      // Let everything out answer: nothing more than one further read may follow.
      for (let i = 0; i < 3; i++) await answer()
      expect(out).toBeNull()
      if (lastChangeAt >= 0) expect(lastStartAt).toBeGreaterThan(lastChangeAt)
      expect(starts).toBeLessThanOrEqual(steps.filter(s => s === 'change').length)
    })()
  })
  test('a read that fails still lets the next one start', async () => {
    let n = 0
    const run = oneAtATime(() => { n++; return n === 1 ? Promise.reject(new Error('offline')) : Promise.resolve() })
    run(); run()
    await Promise.resolve(); await Promise.resolve()
    expect(n).toBe(2)
  })
})

describe('holdable', () => {
  test.prop([fc.array(fc.constantFrom('change', 'hold', 'release'), { maxLength: 30 })], params)('nothing fires while held; one fire follows a hold that saw a change', steps => {
    let fired = 0
    const gate = holdable(() => { fired++ })
    let want = 0
    let held = false
    let missed = false
    for (const s of steps) {
      if (s === 'change') { gate.changed(); if (held) missed = true; else want++ }
      else if (s === 'hold') { gate.hold(true); held = true }
      else { gate.hold(false); held = false; if (missed) { missed = false; want++ } }
      expect(fired).toBe(want)
    }
  })
})
