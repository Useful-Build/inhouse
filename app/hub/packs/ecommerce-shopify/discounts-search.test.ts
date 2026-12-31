// The discount code read, against the recorded store.
// Ways it can go wrong, written first: an ended code is left out or reads as active; an automatic discount or a customer's
// name is asked for; an amount reads as a percent; a store without the permission reads as one with no codes.
import { describe, expect, it } from 'vitest'
import { DISCOUNTS_SCOPE, SHOPIFY_READ_SCOPES } from './documents'
import { call, fakeClient, handDataset, value } from './test-kit'
import { discountsSearch, variablesFor } from './tools/discounts-search'

type Page = { items: { code: string; status: string }[]; nextCursor: string | null }
const granted = () => fakeClient(handDataset, { scope: [...SHOPIFY_READ_SCOPES, DISCOUNTS_SCOPE] })
const codes = async (input: object) => (await value<Page>('discounts_search', input, granted())).items.map(i => `${i.code} ${i.status}`)

describe('discounts_search', () => {
  it('lists active, scheduled and ended codes, newest first', async () => {
    expect(await codes({})).toEqual(['WINTER20 scheduled', 'TWOFORONE active', 'FIVEOFF active', 'FREESHIP active', 'SPRING10 ended'])
    expect(await codes({ status: 'active' })).toEqual(['TWOFORONE active', 'FIVEOFF active', 'FREESHIP active'])
    expect(await codes({ status: 'scheduled' })).toEqual(['WINTER20 scheduled'])
    expect(await codes({ status: 'ended' })).toEqual(['SPRING10 ended'])
    expect(await codes({ code: 'winter20' })).toEqual(['WINTER20 scheduled'])
  })

  it('says each code\'s terms and uses, a percent apart from an amount', async () => {
    const one = async (code: string) => (await value<Page>('discounts_search', { code }, granted())).items[0]
    expect(await one('WINTER20')).toEqual({
      code: 'WINTER20', moreCodes: 0, status: 'scheduled', kind: 'percent', percentOff: 20, amountOff: null,
      startsAt: { iso: '2027-01-02T08:00:00.000Z', ms: Date.parse('2027-01-02T08:00:00Z') }, endsAt: { iso: '2027-01-31T22:59:00.000Z', ms: Date.parse('2027-01-31T22:59:00Z') },
      uses: 0, usageLimit: 250, oncePerCustomer: true, truncated: false,
    })
    expect(await one('FIVEOFF')).toMatchObject({ kind: 'amount', percentOff: null, amountOff: { minor: 500, currency: 'USD' }, uses: 37 })
    expect(await one('TWOFORONE')).toMatchObject({ kind: 'buy_x_get_y', percentOff: null, amountOff: null, moreCodes: 1, endsAt: null, usageLimit: null })
    expect(await one('FREESHIP')).toMatchObject({ kind: 'free_shipping' })
  })

  it('pages with the same filters', async () => {
    const first = await value<Page>('discounts_search', { first: 2, status: 'active' }, granted())
    expect(first.items.map(i => i.code)).toEqual(['TWOFORONE', 'FIVEOFF'])
    const next = await value<Page>('discounts_search', { first: 2, status: 'active', after: first.nextCursor }, granted())
    expect(next).toMatchObject({ items: [{ code: 'FREESHIP' }], nextCursor: null })
  })

  it('finds one code in any case, even one of many on a discount, under the name asked for', async () => {
    expect(await codes({ code: 'twoforone' })).toEqual(['TWOFORONE active'])
    expect(await codes({ code: 'TWOFORONE-VIP' })).toEqual(['TWOFORONE-VIP active'])
    expect(await codes({ code: 'TWOFORONE-VIP', status: 'ended' })).toEqual([])
    expect(await codes({ code: 'NOSUCH' })).toEqual([])
  })

  it('looks a code up by its own query, since the list leaves out a discount with many codes', async () => {
    const asked: [string, unknown][] = []
    const inner = granted()
    await value<Page>('discounts_search', { code: 'WINTER20' }, { graphql: (doc, variables, v) => { asked.push([/^query (\w+)/.exec(doc)![1]!, variables]); return inner.graphql(doc, variables, v) } })
    expect(asked).toEqual([['DiscountByCode', { code: 'WINTER20' }]])
  })

  it('asks only for discounts with a code', () => {
    expect(variablesFor({}).query).toBe('method:"code"')
    expect(variablesFor({ status: 'ended' }).query).toBe('method:"code" status:"expired"')
  })

  it('a store without the permission is told so by name, before and after the call', async () => {
    expect(await call('discounts_search', {}, fakeClient())).toMatchObject({ ok: false, error: { code: 'scope_mismatch', message: expect.stringContaining('missing read_discounts') } })
    expect(await call('discounts_search', { code: 'WINTER20' }, fakeClient())).toMatchObject({ ok: false, error: { code: 'scope_mismatch', message: expect.stringContaining('missing read_discounts') } })
    expect(discountsSearch.description).toContain('hasn\'t given Inhouse the read_discounts permission')
    expect(discountsSearch.withScope).toMatchObject({ scope: 'read_discounts', description: expect.not.stringContaining('permission') })
  })
})
