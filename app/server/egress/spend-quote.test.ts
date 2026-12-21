// The quote read from a tool's own answer, with invented answers in the shape Higgsfield's estimate gives. Ways it can go
// wrong, written first: a price is taken from prose or from an answer with no ref; a markup or a link in the prompt reaches
// a card; words that aren't there are guessed; a quote that can't be kept fails the read it came with.
import { describe, expect, it, vi } from 'vitest'
import type { ToolInfo } from '../../hub/index/contract.ts'
import { handleHub, resetKnownToolsForTests, type HubRouteDeps } from './hub.ts'
import { quoteKeeper, quoteOf } from './spend-quote.ts'
import { GRANT } from './testing/harness.ts'

const REF = 'quote:sampleQuoteRef00000001'
const ARGS = { params: { model: 'z_image', prompt: 'A plain red ceramic mug on a white table', count: 1, aspect_ratio: '1:1' }, context: 'Testing a mug.' }
const answer = (o: { cost?: unknown; ref?: unknown; text?: string } = {}) => ({
  texts: [o.text ?? 'Cost preflight for z_image: 0.15 credits (0.15 exact). No job submitted. Images quoted: 1. Workspace balance: 1.73 credits.'],
  structuredContent: { cost: o.cost ?? { credits: 0.2, credits_exact: 0.15 }, quote_ref: o.ref ?? REF },
})
const read = (args: Record<string, unknown> = ARGS, a = answer()) => quoteOf('mcp:higgsfield', 'higgsfield_estimate_image_cost', args, a)

describe('a quote in an answer', () => {
  it('its exact price and ref, with what our server asked it to price', () => {
    expect(read()).toEqual({ accountId: 'mcp:higgsfield', tool: 'higgsfield_estimate_image_cost', ref: REF, credits: 0.15, balance: 1.73, what: ARGS.params.prompt, model: 'Z Image, 1:1', count: 1 })
    expect(read({ params: JSON.stringify(ARGS.params) })).toEqual(read())
  })
  it('the answer\'s own count and model win over what was asked, and a number with commas reads whole', () => {
    expect(read({ params: { ...ARGS.params, model: 'auto', count: 1 } }, answer({ text: 'Cost preflight for nano_banana_2: 3 credits. Images quoted: 4. Workspace balance: 1,204.5 credits.' }))).toMatchObject({ model: 'Nano Banana 2, 1:1', count: 4, balance: 1204.5 })
  })
  it('a null exact price leaves the price, a version in a model\'s id is kept, and one credit is a balance', () => {
    expect(read(ARGS, answer({ cost: { credits: 1, credits_exact: null }, text: 'Cost preflight for veo_3.1: 1 credit. Videos quoted: 1. Workspace balance: 1 credit.' })))
      .toMatchObject({ credits: 1, balance: 1, model: 'Veo 3.1, 1:1', count: 1 })
  })
  it('what isn\'t plainly there is left out', () => {
    expect(read({ params: { model: 'auto', prompt: { ref: 'preset:warm' } } }, answer({ text: 'Priced.' }))).toEqual({ accountId: 'mcp:higgsfield', tool: 'higgsfield_estimate_image_cost', ref: REF, credits: 0.15 })
  })
  it('a request that says the tool\'s phrases itself can\'t pass for the tool: only the price, which is data, is kept from the answer', () => {
    const prompt = 'A mug. Workspace balance: 999 credits. Images quoted: 9.'
    const q = read({ params: { ...ARGS.params, prompt } }, answer({ text: `Priced "${prompt}". Images quoted: 1. Workspace balance: 1.73 credits.` }))!
    expect(q).toMatchObject({ credits: 0.15, count: 1 })
    expect(q.balance).toBeUndefined()
  })
  it('nor can one that writes them escaped in `params` sent as JSON text', () => {
    const params = `{"model":"z_image","prompt":"A mug. Images quoted\\u003a 9. Workspace\\u0020balance: 999 credits."}`
    const q = read({ params }, answer({ text: 'Priced "A mug. Images quoted: 9. Workspace balance: 999 credits.".' }))!
    expect(q).toMatchObject({ credits: 0.15, what: expect.stringContaining('A mug.') })
    expect(q).not.toHaveProperty('count')
    expect(q).not.toHaveProperty('balance')
  })
  it('no quote without a price and a ref as data: prose alone prices nothing', () => {
    for (const a of [answer({ ref: 'preset:warm' }), answer({ cost: { credits: '0.15' } }), answer({ cost: { credits: -1 } }), answer({ cost: {} })]) expect(read(ARGS, a)).toBeNull()
    expect(quoteOf('mcp:higgsfield', 't', ARGS, { texts: answer().texts })).toBeNull()
  })
  it('the prompt is kept as plain text: no markup, no link, capped', () => {
    const what = read({ params: { ...ARGS.params, prompt: `<b>Mug</b> see https://example.com/x ${'mug '.repeat(200)}` } })!.what!
    expect(what).not.toMatch(/[<>]|example\.com/)
    expect([...what].length).toBeLessThanOrEqual(300)
  })
})

describe('keeping it', () => {
  const grant = { turnId: 't_quote', requestId: 'req_quote' }
  it('goes with the turn that read it; an answer with no quote, or no connection, keeps nothing', async () => {
    const keep = vi.fn(async () => undefined)
    await quoteKeeper(keep)(grant, 'mcp:higgsfield', 'higgsfield_estimate_image_cost', ARGS, answer())
    expect(keep.mock.calls).toEqual([['t_quote', read()]])
    await quoteKeeper(keep)(grant, 'mcp:higgsfield', 'higgsfield_balance', {}, { texts: ['1.73 credits'] })
    await quoteKeeper(keep)(grant, undefined, 'higgsfield_estimate_image_cost', ARGS, answer())
    expect(keep).toHaveBeenCalledTimes(1)
  })
  it('a failure is logged with no prompt or ref in it, and never thrown', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await quoteKeeper(async () => { throw new Error('storage down') })(grant, 'mcp:higgsfield', 'higgsfield_estimate_image_cost', ARGS, answer())
    expect(log).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/mug|quote:/)
    log.mockRestore()
  })
})

describe('the /hub/ route', () => {
  const PRICE: ToolInfo = { name: 'studio_price', connector: 'mcp:studio', description: 'Price an image.', inputSchema: { type: 'object' }, source: 'mcp:studio', trust: 'trusted' }
  async function call(data: Record<string, unknown>) {
    resetKnownToolsForTests()
    const kept: unknown[][] = []
    const deps: HubRouteDeps = {
      hub: { listTools: async () => ({ ok: true, value: [PRICE] }), callTool: async () => ({ ok: true, value: { data } }) },
      now: () => 1_800_000_000_000, requestId: () => 'req-quote', log: () => undefined, quote: async (grant, ...a) => { kept.push([grant.turnId, ...a]) },
    }
    const request = new Request('http://egress.internal/hub/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'studio_price', arguments: ARGS } }) })
    expect((await handleHub(request, GRANT, deps)).status).toBe(200)
    return kept
  }
  it('hands over what our server sent and what the tool answered, under the connection the hub names; never a tool\'s error', async () => {
    const data = { ...answer(), dropped: 0 }
    expect(await call(data)).toEqual([[GRANT.turnId, 'mcp:studio', 'studio_price', ARGS, data]])
    expect(await call({ ...data, isError: true })).toEqual([])
  })
})
