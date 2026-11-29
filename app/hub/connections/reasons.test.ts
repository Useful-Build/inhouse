// The plain reasons (connections/reasons.ts, refusal.ts, app/shared/connect-reasons.ts; Stage 1 M4-D, N38). Ways they can
// go wrong, written first: a code on the hub's list that the product has no sentence for (or the other way round), so a
// refusal reaches a screen as nothing; two codes that read the same; a sentence that carries an address, a number or a
// server's words; `refuse` passing text that isn't a code; a hop refusal with no reason.
import { describe, expect, it } from 'vitest'
import { CONNECT_REASON_TEXT, connectReasonText, isConnectReasonCode } from '../../shared/connect-reasons'
import { CONNECT_REASONS, isConnectReason } from './reasons'
import { reasonOfHop, refuse } from './refusal'
import type { HopRefusal } from './send'

describe('the list', () => {
  it('the hub\'s codes and the product\'s sentences are the same set, in the same order, with no repeats', () => {
    expect(Object.keys(CONNECT_REASON_TEXT)).toEqual([...CONNECT_REASONS])
    expect(new Set(CONNECT_REASONS).size).toBe(CONNECT_REASONS.length)
    for (const c of CONNECT_REASONS) {
      expect(isConnectReason(c)).toBe(true)
      expect(isConnectReasonCode(c)).toBe(true)
      expect(c).toMatch(/^[a-z][a-z0-9_]{0,63}$/)
    }
    expect(isConnectReason('timed_out ')).toBe(false)
    expect(isConnectReasonCode('toString')).toBe(false)
    expect(isConnectReasonCode(7)).toBe(false)
  })

  it('every sentence is plain: one sentence, no em dash, no address, digit or markup, and none repeats', () => {
    const sentences = Object.values(CONNECT_REASON_TEXT)
    expect(new Set(sentences).size).toBe(sentences.length)
    for (const [code, text] of Object.entries(CONNECT_REASON_TEXT)) {
      expect(text.length, code).toBeGreaterThan(10)
      expect(text.length, code).toBeLessThanOrEqual(130)
      expect(text, code).not.toMatch(/—|–|https?:|\d|[<>{}`]/)
      expect(text, code).toMatch(/[.!?]$/)
      expect(connectReasonText(code)).toBe(text)
    }
    expect(connectReasonText('nope')).toBeNull()
    expect(connectReasonText(undefined)).toBeNull()
  })
})

describe('how a refusal is made', () => {
  it('`refuse` is `connect_refused` with the code after the hub\'s text, and nothing else', () => {
    for (const c of CONNECT_REASONS) expect(refuse(c)).toEqual({ ok: false, error: { code: 'connect_refused', message: `connect refused by the provider: ${c}` } })
  })

  it('every hop refusal has a reason or is a bug, and a hop to an address a server named is one reason whatever the cause', () => {
    const own: Record<HopRefusal, string | null> = { not_https: 'address_not_https', address: 'address_not_public', dns: 'address_unresolved', aborted: 'timed_out', class: null, not_listed: null, never_sent: null, stopped: null }
    for (const [r, reason] of Object.entries(own)) expect(reasonOfHop(r as HopRefusal, true), r).toBe(reason)
    for (const r of ['not_https', 'address', 'dns'] as const) expect(reasonOfHop(r, false), r).toBe('metadata_address_refused')
    expect(reasonOfHop('aborted', false)).toBe('timed_out')
  })
})
