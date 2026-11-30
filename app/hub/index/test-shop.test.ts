// The test shop override's decision (test-shop.ts). Ways it can go wrong, written first:
//  1. the deployable hub honours an override (it must refuse it, whatever the host);
//  2. the test build honours a host its seam doesn't register (a real store's host must never be reached);
//  3. a refused or malformed override quietly falls back to SHOPIFY_SHOP (it must be an error, never `shop: null`);
//  4. the handle is cut wrong (the hub builds `https://<handle>.myshopify.com`).
import { fc } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { decideTestShop } from './test-shop'

const HOST = 'example-mc-late-orders.myshopify.com'
const only = (h: string) => (host: string) => host === h
const refused = { ok: false, error: { code: 'invalid_args', message: 'invalid arguments: testShopHost' } }

describe('decideTestShop', () => {
  it('no options, or none asked for: the hub\'s own shop, in either build', () => {
    for (const testBuild of [false, true]) {
      expect(decideTestShop(undefined, testBuild, () => true)).toEqual({ ok: true, value: { shop: null } })
      expect(decideTestShop({}, testBuild, () => true)).toEqual({ ok: true, value: { shop: null } })
    }
  })

  it('the deployable hub refuses any override, even a host the seam would register (failure 1, 3)', () => {
    fc.assert(fc.property(fc.stringMatching(/^[a-z0-9][a-z0-9-]{0,20}$/), handle => {
      expect(decideTestShop({ testShopHost: `${handle}.myshopify.com` }, false, () => true)).toEqual(refused)
    }))
  })

  it('the test build refuses a host its seam doesn\'t register (failure 2, 3)', () => {
    expect(decideTestShop({ testShopHost: 'real-store.myshopify.com' }, true, only(HOST))).toEqual(refused)
  })

  it('the test build honours a registered host as its handle (failure 4)', () => {
    expect(decideTestShop({ testShopHost: HOST }, true, only(HOST))).toEqual({ ok: true, value: { shop: 'example-mc-late-orders' } })
  })

  it('malformed options are refused before the seam is asked, in either build (failure 3)', () => {
    for (const testBuild of [false, true]) {
      for (const options of [null, 'x', { testShopHost: 'evil.example' }, { testShopHost: HOST, extra: 1 }, { testShopHost: `${HOST}/x` }]) {
        let asked = false
        const r = decideTestShop(options, testBuild, () => { asked = true; return true })
        expect(r.ok, JSON.stringify(options)).toBe(false)
        expect(asked).toBe(false)
      }
    }
  })

  // Stage 1 M4 (M4-A): `name` is listTools' option only, so a call that sends one is refused as an unknown option was,
  // with or without a test shop, never run as if it hadn't sent it. M4-K3: `propose` (N48) passes, and changes nothing
  // about which shop is read.
  it('refuses `name` on a call, in either build; `propose` passes with or without a test shop', () => {
    const options = { ok: false, error: { code: 'invalid_args', message: 'invalid arguments: options' } }
    for (const testBuild of [false, true]) {
      for (const extra of [{ name: 'orders_search' }, { propose: true, name: 'orders_search' }]) {
        let asked = false
        expect(decideTestShop(extra, testBuild, () => { asked = true; return true }), JSON.stringify(extra)).toEqual(options)
        expect(decideTestShop({ testShopHost: HOST, ...extra }, testBuild, () => { asked = true; return true }), JSON.stringify(extra)).toEqual(options)
        expect(asked).toBe(false)
      }
      for (const propose of [true, false]) {
        expect(decideTestShop({ propose }, testBuild, () => true)).toEqual({ ok: true, value: { shop: null } })
        expect(decideTestShop({ propose: 'yes' }, testBuild, () => true).ok).toBe(false)
      }
      // Control: the same call without them still reads as before, and a test shop with `propose` reads that shop.
      expect(decideTestShop({ testShopHost: HOST }, true, only(HOST))).toEqual({ ok: true, value: { shop: 'example-mc-late-orders' } })
      expect(decideTestShop({ testShopHost: HOST, propose: true }, true, only(HOST))).toEqual({ ok: true, value: { shop: 'example-mc-late-orders' } })
    }
  })

  // Stage 1 M5 (M5-A, N64): without the caller's allow (ConnectGateway.listAccounts, which has no restricted mode), `unattended` is
  // refused, with or without a test shop, so a background call never runs as if it were a chat's. A plain control beside it proves the
  // same call without it still reads. (M5-P1a: ReadGateway.callTool allows it; the next test.)
  it('refuses `unattended` on a call, in either build, without the caller\'s allow', () => {
    const options = { ok: false, error: { code: 'invalid_args', message: 'invalid arguments: options' } }
    const unattended = { slackChannels: ['C0TEST0001'] }
    for (const testBuild of [false, true]) {
      let asked = false
      for (const extra of [{ unattended }, { propose: true, unattended }, { unattended: { ...unattended, tools: ['orders_search'] } }]) {
        expect(decideTestShop(extra, testBuild, () => { asked = true; return true }), JSON.stringify(extra)).toEqual(options)
        expect(decideTestShop({ testShopHost: HOST, ...extra }, testBuild, () => { asked = true; return true }), JSON.stringify(extra)).toEqual(options)
      }
      expect(asked).toBe(false)
      // Control: the call without it reads as before.
      expect(decideTestShop({}, testBuild, () => true)).toEqual({ ok: true, value: { shop: null } })
    }
  })

  // Stage 1 M5-P1a (N64): ReadGateway.callTool allows `unattended`: it comes back with the shop choice, a test shop included, and a
  // bad context or a bad host still refuses. Plant: the allow ignored (the context dropped) turns this red.
  it('with the allow, hands the context back beside the shop; everything else as before', () => {
    const unattended = { slackChannels: ['C0TEST0001'], tools: ['orders_search'] }
    for (const testBuild of [false, true]) {
      expect(decideTestShop({ unattended }, testBuild, () => true, { unattended: true })).toEqual({ ok: true, value: { shop: null, unattended } })
      expect(decideTestShop({}, testBuild, () => true, { unattended: true })).toEqual({ ok: true, value: { shop: null } })
      expect(decideTestShop({ unattended: { slackChannels: ['G0TEST0001'] } }, testBuild, () => true, { unattended: true })).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: options' } })
    }
    expect(decideTestShop({ testShopHost: HOST, unattended }, true, only(HOST), { unattended: true })).toEqual({ ok: true, value: { shop: 'example-mc-late-orders', unattended } })
    expect(decideTestShop({ testShopHost: HOST, unattended }, false, only(HOST), { unattended: true })).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
  })
})
