// Discount codes made and ended, through the shared write core against the fake write upstream.
// Ways it can go wrong, written first:
// - a code goes out with other terms than the approved ones: it combines, has no end or no limit, or is for everyone twice;
// - a code the store already has is overwritten, or one made in between reads as a fault;
// - an answer that never came is sent again, or reads as done when the store shows something else;
// - ending one code ends others with it, or a code that already ended reads as a change;
// - a store without the permission isn't told which, or an approver is asked for what can't go out.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CardFactsRequestSchema, CardFactsSchema } from '../index/schemas'
import { START_MS } from '../signin/testing/kit'
import { SHOPIFY_WRITE_ACCOUNT, SHOPIFY_WRITE_SCOPES } from '../packs/ecommerce-shopify/write/provider'
import { errorOf, writeCore } from '../packs/ecommerce-shopify/write/testing/kit'
import { createShopifyWriteUpstream, SHOPIFY_WRITE_SHOP } from '../../test/upstreams/shopify/write/server'
import { settingRefusalOf } from '../../shared/setting-refusal'
import { missingScopeOf } from '../../shared/missing-scope'

const EXPECT = { connectedAtMs: START_MS, shop: SHOPIFY_WRITE_SHOP }
const iso = (days: number) => new Date(START_MS + days * 86_400_000).toISOString()
const NEW = { code: 'WINTER20', percentOff: 20, endsAt: iso(30), usageLimit: 500 }

beforeEach(() => void vi.spyOn(console, 'log').mockImplementation(() => {}))
afterEach(() => vi.restoreAllMocks())

function world(over: Parameters<typeof writeCore>[1] = {}) {
  const fake = createShopifyWriteUpstream()
  const core = writeCore(fake, over)
  const run = (op: 'create' | 'end', args: unknown) => core.run({ operation: `shopify.discount.${op}`, accountId: SHOPIFY_WRITE_ACCOUNT, expect: EXPECT, args })
  const facts = (discountCode: string) => core.cardFacts({ accountId: SHOPIFY_WRITE_ACCOUNT, expect: EXPECT, orderIds: [], variantIds: [], discountCode })
  const codeOf = (code: string) => fake.discounts.find(d => d.code === code)
  /** The store runs the mutation, and its answer is lost on the way back. */
  const loseAnswer = (root: string) => {
    const inner = fake.fetch
    fake.fetch = async q => {
      const isWrite = (await q.clone().text()).includes(`${root}(`)
      const r = await inner(q)
      return isWrite ? new Response('gateway', { status: 502 }) : r
    }
  }
  return { fake, core, run, facts, codeOf, loseAnswer }
}

const why = (r: Awaited<ReturnType<ReturnType<typeof world>['run']>>) => settingRefusalOf(errorOf(r).code, errorOf(r).message)

describe('creating a code', () => {
  it('sends exactly the approved terms: once per customer, combined with nothing, starting now', async () => {
    const w = world()
    expect(await w.run('create', NEW)).toEqual({ ok: true, value: { ref: 'discount code WINTER20 created, 20% off' } })
    expect(w.fake.writes).toHaveLength(1)
    expect(w.fake.writes[0]!.variables).toEqual({
      discount: {
        title: 'WINTER20', code: 'WINTER20', startsAt: iso(0), endsAt: iso(30), context: { all: 'ALL' },
        customerGets: { value: { percentage: 0.2 }, items: { all: true } }, usageLimit: 500, appliesOncePerCustomer: true,
        combinesWith: { orderDiscounts: false, productDiscounts: false, shippingDiscounts: false },
      },
    })
  })

  it('keeps a start and more than one use a customer when they were approved', async () => {
    const w = world()
    expect(await w.run('create', { ...NEW, startsAt: iso(2), oncePerCustomer: false })).toMatchObject({ ok: true })
    expect(w.codeOf('WINTER20')).toMatchObject({ startsAt: iso(2), oncePerCustomer: false })
  })

  it.each([
    ['no end', { endsAt: undefined }], ['no limit on uses', { usageLimit: undefined }], ['more uses than any brand may set', { usageLimit: 10_001 }],
    ['over 100 percent', { percentOff: 101 }], ['no percent', { percentOff: 0 }], ['a code with a space', { code: 'WINTER 20' }], ['a field of its own', { combinesWith: true }],
  ])('%s is refused before Shopify is asked', async (_name, over) => {
    const w = world()
    expect(await w.run('create', { ...NEW, ...over })).toMatchObject({ ok: false, error: { code: 'invalid_args' }, sent: 'no' })
    expect(w.fake.requests).toEqual([])
  })

  it('a code the store has, in any case, is never written over', async () => {
    const w = world()
    expect(why(await w.run('create', { ...NEW, code: 'welcome10' }))).toBe('code_taken')
    expect(await w.run('create', NEW)).toMatchObject({ ok: true })
    // The same change again finds it done; another percent under the code is another discount.
    expect(why(await w.run('create', NEW))).toBe('code_exists')
    for (const other of [{ percentOff: 21 }, { usageLimit: 501 }, { endsAt: iso(31) }, { oncePerCustomer: false }, { startsAt: iso(1) }]) expect(why(await w.run('create', { ...NEW, ...other })), JSON.stringify(other)).toBe('code_taken')
    expect(w.fake.writes).toHaveLength(1)
  })

  it('a code someone made between the read and the send is taken, and nothing changed', async () => {
    const w = world()
    const inner = w.fake.fetch
    w.fake.fetch = async q => {
      const isRead = (await q.clone().text()).includes('codeDiscountNodeByCode(')
      const r = await inner(q)
      if (isRead) w.codeOf('SPRING10')!.code = 'WINTER20'
      return r
    }
    const r = await w.run('create', NEW)
    expect(r).toMatchObject({ ok: false, sent: 'no' })
    expect(why(r)).toBe('code_taken')
  })

  it('an end that passed while it waited for a yes is refused', async () => {
    const w = world()
    expect(why(await w.run('create', { ...NEW, endsAt: iso(0) }))).toBe('end_passed')
    expect(w.fake.writes).toEqual([])
  })
})

describe('ending a code', () => {
  it('ends that code alone, found in any case', async () => {
    const w = world()
    expect(await w.run('end', { code: 'welcome10' })).toEqual({ ok: true, value: { ref: 'discount code welcome10 ended' } })
    expect(w.fake.discounts.filter(d => d.status === 'EXPIRED').map(d => d.code)).toEqual(['WELCOME10', 'SPRING10'])
  })

  it.each([['NOPE', 'code_missing'], ['SPRING10', 'code_ended'], ['PARTNER-A', 'code_shared']])('%s: refused as %s, nothing sent', async (code, reason) => {
    const w = world()
    const r = await w.run('end', { code })
    expect(r).toMatchObject({ ok: false, sent: 'no' })
    expect(why(r)).toBe(reason)
    expect(w.fake.writes).toEqual([])
  })
})

describe('a send with no clear answer', () => {
  it.each([['create', NEW, 'discountCodeBasicCreate'], ['end', { code: 'WELCOME10' }, 'discountCodeDeactivate']] as const)('%s: the store shows it, so it is done, and it was sent once', async (op, args, root) => {
    const w = world()
    w.loseAnswer(root)
    expect(await w.run(op, args)).toMatchObject({ ok: true })
    expect(w.fake.writes).toHaveLength(1)
    expect(w.fake.reads).toHaveLength(2)
  })

  it.each([['create', NEW], ['end', { code: 'WELCOME10' }]] as const)('%s: the store doesn\'t show it, so it stays unknown and is not sent again', async (op, args) => {
    // The deadline itself is what's tested: the fake never answers this one.
    const w = world({ writeTimeoutMs: 200 })
    w.fake.faults = { [`shopify.discount.${op}`]: 'timeout' }
    expect(await w.run(op, args)).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
    expect(w.fake.writes).toHaveLength(1)
    expect(w.fake.reads).toHaveLength(2)
  })

  it('a code with other terms than the approved ones is not taken for ours', async () => {
    const w = world()
    w.loseAnswer('discountCodeBasicCreate')
    const inner = w.fake.fetch
    w.fake.fetch = async q => {
      const r = await inner(q)
      const made = w.codeOf('WINTER20')
      if (made) made.usageLimit = 9
      return r
    }
    expect(await w.run('create', NEW)).toMatchObject({ ok: false, sent: 'unknown' })
  })

  it('the read that would settle it fails too, so it stays unknown and is not sent again', async () => {
    const w = world()
    const inner = w.fake.fetch
    w.fake.fetch = async q => {
      const r = await inner(q)
      return w.fake.writes.length > 0 ? new Response('gateway', { status: 502 }) : r
    }
    expect(await w.run('create', NEW)).toMatchObject({ ok: false, sent: 'unknown' })
    expect(w.fake.writes).toHaveLength(1)
    expect(w.fake.reads).toHaveLength(2)
  })

  it('a clear refusal is never read again', async () => {
    const w = world()
    w.fake.faults = { 'shopify.discount.create': 'refuse' }
    expect(await w.run('create', NEW)).toMatchObject({ ok: false, error: { code: 'upstream_rejected' }, sent: 'no' })
    expect(w.fake.reads).toHaveLength(1)
  })
})

describe('a store without the permission', () => {
  it('each is refused by its name with nothing sent, and works once an Admin adds it', async () => {
    const w = world()
    w.fake.scope = [...SHOPIFY_WRITE_SCOPES]
    for (const [op, args] of [['create', NEW], ['end', { code: 'WELCOME10' }]] as const) {
      const r = await w.run(op, args)
      expect(r).toMatchObject({ ok: false, sent: 'no' })
      expect(missingScopeOf(errorOf(r).code, errorOf(r).message)).toBe('write_discounts')
    }
    expect(await w.facts('WELCOME10')).toEqual({ ok: true, value: { orders: null, variants: null, discount: { state: 'no_permission' } } })
    expect(w.fake.requests.filter(q => q.operation)).toEqual([])
    w.fake.scope = [...SHOPIFY_WRITE_SCOPES, 'write_discounts']
    expect(await w.run('create', NEW)).toMatchObject({ ok: true })
  })
})

describe('what the card reads', () => {
  it.each([
    ['WELCOME10', { state: 'active', percent: 10, endsAtMs: Date.parse('2027-01-31T22:59:00Z'), uses: 214, usageLimit: 1000, shared: false }],
    ['SPRING10', { state: 'ended', percent: 10, endsAtMs: Date.parse('2026-04-01T00:00:00Z'), uses: 31, usageLimit: 500, shared: false }],
    ['PARTNER-A', { state: 'active', percent: 15, endsAtMs: null, uses: 5, usageLimit: null, shared: true }],
    ['FREESHIP', { state: 'active', percent: null, endsAtMs: null, uses: 0, usageLimit: null, shared: false }],
    ['NOPE', { state: 'missing' }],
  ])('%s', async (code, discount) => {
    const w = world()
    expect(CardFactsRequestSchema.safeParse({ accountId: SHOPIFY_WRITE_ACCOUNT, expect: EXPECT, orderIds: [], variantIds: [], discountCode: code }).success).toBe(true)
    const r = await w.facts(code)
    expect(r).toEqual({ ok: true, value: { orders: null, variants: null, discount } })
    expect(CardFactsSchema.safeParse((r as { value: unknown }).value).success).toBe(true)
  })

  it('an answer that doesn\'t read is an error, never a missing code', async () => {
    const w = world()
    w.codeOf('WELCOME10')!.uses = -1
    expect(await w.facts('WELCOME10')).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' } })
    expect(await w.run('end', { code: 'WELCOME10' })).toMatchObject({ ok: false, sent: 'no' })
  })
})
