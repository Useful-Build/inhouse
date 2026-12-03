// The cap the client shows and judges against, under the Inhouse spending ceiling (A3). Ways it can fail, written first:
//  1. the typed Monthly cap overrides the server's clamped cap, so Usage shows "$9.90 of $320", no banner and an open
//     composer while the ledger refuses every turn;
//  2. the ceiling lifts a cap instead of only lowering it, or an unset ceiling changes anything;
//  3. a saved ceiling that isn't valid money lifts the limit (the server sets the cap to 0).
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { HttpAgent } from '../agent/http/client'
import type { Money } from '../agent/types'
import { capStatus, capUnderCeiling, usageCap } from './derive'
import type { Ctx } from './derive'

const stub = new HttpAgent()
const EMPTY = stub.read()
const NO_STATE = stub.getSnapshot()
const usd = (minor: number): Money => ({ minor, currency: 'USD' })
const ctxOf = (settings: Record<string, string>, usage: { cap: number; total: number; capReached?: boolean }): Ctx => ({
  S: 1, agent: { ...NO_STATE, settings },
  data: { ...EMPTY, status: 'ready', usage: { ...EMPTY.usage, cap: usd(usage.cap), total: usd(usage.total), ...(usage.capReached === undefined ? {} : { capReached: usage.capReached }) } },
})

describe('capStatus under a ceiling', () => {
  it.each([['$10', 1_000, 990], ['$20', 2_000, 2_500]])('cap $320, ceiling %s, server cap %i and spend %i: the cap shown is the ceiling and it is reached', (ceiling, capMinor, total) => {
    const status = capStatus(ctxOf({ 's:cap': '$320', 's:cap_ceiling': ceiling }, { cap: capMinor, total, capReached: true }))
    expect(status.cap).toEqual(usd(capMinor))
    expect(status.spent).toEqual(usd(total))
    expect(status.reached).toBe(true)
  })
  it('the exact failing case: cap $320, ceiling $10, server cap $10, spend $9.90, reached true', () => {
    const status = capStatus(ctxOf({ 's:cap': '$320', 's:cap_ceiling': '$10' }, { cap: 1_000, total: 990, capReached: true }))
    expect([status.cap, status.reached]).toEqual([usd(1_000), true])
  })
  it('no ceiling: the typed cap as before; a ceiling above the cap changes nothing', () => {
    expect(usageCap(ctxOf({ 's:cap': '$320' }, { cap: 32_000, total: 0 }))).toEqual(usd(32_000))
    expect(usageCap(ctxOf({ 's:cap': '$320', 's:cap_ceiling': '$500' }, { cap: 32_000, total: 0 }))).toEqual(usd(32_000))
  })
  it('with no typed cap the server cap is still held to the ceiling', () => {
    expect(usageCap(ctxOf({ 's:cap_ceiling': '$10' }, { cap: 32_000, total: 0 }))).toEqual(usd(1_000))
  })
  it('a ceiling saved but not valid money gives a cap of nothing, as the server does', () => {
    for (const bad of ['$0', '$1,000', '10', '$12.5']) expect(usageCap(ctxOf({ 's:cap': '$320', 's:cap_ceiling': bad }, { cap: 0, total: 0 })), bad).toEqual(usd(0))
  })
  test.prop([fc.integer({ min: 1, max: 10_000_000 }), fc.integer({ min: 1, max: 10_000_000 })])('capUnderCeiling is the lower of the two', (cap, ceiling) => {
    const text = `$${Math.floor(ceiling / 100)}.${String(ceiling % 100).padStart(2, '0')}`
    expect(capUnderCeiling(usd(cap), text).minor).toBe(Math.min(cap, ceiling))
    expect(capUnderCeiling(usd(cap), undefined).minor).toBe(cap)
  })
})
