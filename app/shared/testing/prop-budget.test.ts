// Proof that every tier resolves to the count its file held before the resolver, in every mode the old code knew,
// and the deep tier draws at least DEEP_DRAWS per property across its shares.
import { describe, expect, it } from 'vitest'
import { budgetLines, DEEP_DRAWS, describeMode, floorAt, readPropMode, resolveRuns, TIERS } from './prop-budget.ts'
import type { TierName } from './prop-budget.ts'

/** What each file computed before the resolver, given VITE_PROP_RUNS (`n`, or undefined when unset), copied from main f408fcf5. */
const BEFORE: Record<TierName, (n: number | undefined) => number> = {
  'write-safety.main': () => 400,
  'write-safety.send-path': () => 300,
  'write-safety.m3': () => 300,
  'write-safety.scripts': () => 80,
  'write-safety.batch-send': () => 300,
  'write-safety.rare': () => 150,
  'outbox': () => 300,
  'outbox.send-path': () => 300,
  'outbox.group': () => 150,
  'jobs': () => 150,
  'batch': () => 200,
  'answer-links.render': n => Math.max(n || 0, 3000),
  'answer-links.parser': n => Math.max(n || 0, 2000),
  'answer-links.route': n => Math.max(n || 2, 40),
  'grid': n => n || 2,
  'fold': n => n || 1000,
  'tool-search': n => n || 40,
  'default': n => n || 100,
}
const NAMES = Object.keys(TIERS) as TierName[]

describe('the property budget (CH-27)', () => {
  it('names the same tiers the table above checks', () => {
    expect([...NAMES].sort()).toEqual((Object.keys(BEFORE) as TierName[]).sort())
  })

  it.each([undefined, 1, 20, 1000, 20000])('every count equals the one before the resolver, VITE_PROP_RUNS=%s', n => {
    const mode = readPropMode({ VITE_PROP_RUNS: n === undefined ? undefined : String(n) })
    const resolved = Object.fromEntries(NAMES.map(t => [t, resolveRuns(t, mode)]))
    console.info(`${describeMode(mode)}\n${budgetLines(mode).join('\n')}`)
    expect(resolved).toEqual(Object.fromEntries(NAMES.map(t => [t, BEFORE[t](n)])))
  })

  it.each([10, 20, 50])('the deep tier in %i shares draws at least DEEP_DRAWS per share tier, and never fewer than the PR count per share', n => {
    for (let k = 1; k <= n; k++) {
      const mode = readPropMode({ PROP_TIER: 'deep', PROP_SHARE: `${k}/${n}` })
      for (const t of NAMES) {
        const per = resolveRuns(t, mode)
        expect(per).toBeGreaterThanOrEqual(TIERS[t].pr)
        if (TIERS[t].deep === 'share') expect(per * n, t).toBeGreaterThanOrEqual(DEEP_DRAWS)
        else expect(per, t).toBe(TIERS[t].pr)
      }
    }
  })

  it('at deep.yml\'s 10 shares only the tiers under 100 runs a share run past their PR count, to 100 (scripts: 100 of 1.08 s in a 600 s timeout)', () => {
    const mode = readPropMode({ PROP_TIER: 'deep', PROP_SHARE: '3/10' })
    const over = NAMES.filter(t => resolveRuns(t, mode) > TIERS[t].pr)
    expect(over).toEqual(['write-safety.scripts', 'answer-links.route', 'tool-search'])
    for (const t of over) expect(resolveRuns(t, mode)).toBe(100)
  })

  it.each([
    [{ PROP_TIER: 'nightly' }, /PROP_TIER/],
    [{ PROP_SHARE: '1/2' }, /PROP_SHARE is for the deep tier/],
    [{ PROP_TIER: 'deep', PROP_SHARE: '3/2' }, /PROP_SHARE/],
    [{ PROP_TIER: 'deep', PROP_SHARE: '0/2' }, /PROP_SHARE/],
    [{ PROP_TIER: 'deep', PROP_SHARE: 'a' }, /PROP_SHARE/],
    [{ VITE_PROP_RUNS: '0' }, /VITE_PROP_RUNS/],
    [{ VITE_PROP_RUNS: '1e3' }, /VITE_PROP_RUNS/],
    [{ VITE_PROP_RUNS: '1000', PROP_TIER: 'deep' }, /two budgets/],
    // Under 10 shares a property with no count of its own would draw fast-check's 100 a share, under DEEP_DRAWS.
    [{ PROP_TIER: 'deep' }, /10 shares or more.*"1\/1"/],
    [{ PROP_TIER: 'deep', PROP_SHARE: '4/4' }, /10 shares or more/],
    [{ PROP_TIER: 'deep', PROP_SHARE: '1/9' }, /10 shares or more/],
  ])('refuses a mode it can\'t read: %o', (env, message) => {
    expect(() => readPropMode(env)).toThrow(message)
  })

  it('a random floor holds at its calibrated count and above, scaled; below it only in the deep tier', () => {
    const pr = readPropMode({})
    const deep = readPropMode({ PROP_TIER: 'deep', PROP_SHARE: '1/10' })
    expect(floorAt(70, 400, 400, pr)).toBe(70)
    expect(floorAt(70, 400, 800, pr)).toBe(140)
    expect(floorAt(70, 400, 60, pr)).toBeNull()
    expect(floorAt(70, 400, 100, deep)).toBe(17.5)
  })
})
