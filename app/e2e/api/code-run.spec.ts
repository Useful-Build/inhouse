// Stage 1 M4-K1 (N47, N49, N44) on the test build: code_run and code_describe through the real Worker's egress `/hub/`
// handler (the test-fakes hook's `hub` op runs it with a run's grant), the test hub's real ReadGateway, Dynamic Worker
// loader, SignIn objects and connectionCall, the recorded Shopify store and M4-F's fixture servers. Each test prepares
// and removes its own `mcp:<unique>` connection with no credential (`path: 'none'`). "Nothing reached the server" is read
// from the fixtures' own request log, with a control call in the same test that the log sees. (Slack's part of the join
// is proven on workerd, codemode/code-run.workers.test.ts: Slack's connection is shared state other specs flip.) It would
// fail if:
//  - a script couldn't join Shopify and a trusted connection through the egress, or its answer weren't framed as
//    outside data;
//  - an untrusted connection were in a script's `tools`, or were described;
//  - a trust flip didn't take a connection out of `tools` at once;
//  - code_describe gave tools it wasn't asked for;
//  - S-22 (Wasim, 2026-12-03): a script couldn't make 200 calls or return 24 KB, or the 201st call left the hub.
import type { APIRequestContext } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { HOSTS } from '../../test/upstreams/mcp/wire.ts'
import { actor, call, me } from './kit.ts'
import { fakeState, hook } from './fakes-kit.ts'
import { createChat } from './chat-kit.ts'
import { readSql } from './db.ts'

const inhouse = actor('inhouse')
const MODERN = `https://${HOSTS.modern}`
const unique = () => `e2e${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`

type Tool = { name: string; defHash: string }
type LogLine = { host: string; path: string; rpc?: string; tool?: string; args?: Record<string, unknown> }
type CodeAnswer = { result?: unknown; error?: string; calls: number; outside?: true; sources?: string[]; note?: string }

const body = (slug: string, mcp: string) => ({
  slug, name: 'Notes desk', about: 'Team notes', adminMaySignIn: false,
  binding: { transport: 'https', path: 'none', destinations: { mcp, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null }, settings: {} },
})

/** Prepares a connection, lists it (route 168), confirms `reads` as reads and, when asked, trusts it (route 164). */
async function connect(request: APIRequestContext, mcp: string, reads: string[], trusted: boolean): Promise<{ slug: string; id: string }> {
  const slug = unique()
  const id = `mcp:${slug}`
  const p = await call(request, inhouse, 'POST', '/api/tools/connections', { json: body(slug, mcp) })
  expect(p.status, p.text).toBe(201)
  const s = await call(request, inhouse, 'GET', `/api/tools/connections/${id}/tools`)
  expect(s.status, s.text).toBe(200)
  const tools = s.json.tools as Tool[]
  const c = await call(request, inhouse, 'PUT', `/api/tools/connections/${id}/tools`, { json: {
    generation: s.json.generation, ifRev: s.json.rev,
    tools: reads.map(name => ({ name, defHash: tools.find(t => t.name === name)!.defHash, mode: 'read' })),
  } })
  expect(c.status, c.text).toBe(200)
  if (trusted) await setTrusted(request, id, true)
  return { slug, id }
}
async function setTrusted(request: APIRequestContext, id: string, trusted: boolean): Promise<void> {
  const read = await call(request, inhouse, 'GET', `/api/tools/connections/${id}`)
  expect(read.status, read.text).toBe(200)
  const r = await call(request, inhouse, 'PUT', `/api/tools/connections/${id}/trusted`, { json: { trusted, ifRev: read.json.rev } })
  expect(r.status, r.text).toBe(200)
}
async function remove(request: APIRequestContext, id: string) {
  const r = await call(request, inhouse, 'DELETE', `/api/tools/connections/${id}`)
  expect([200, 404], r.text).toContain(r.status)
}

/** A tool through the egress `/hub/` handler, as a run would call it: its text, parsed. */
async function hubCall<T>(request: APIRequestContext, name: string, args: Record<string, unknown>): Promise<T> {
  const r = await hook(request, { op: 'hub', method: 'callTool', name, args })
  expect(r.status, r.text).toBe(200)
  expect(r.json.ok, JSON.stringify(r.json)).toBe(true)
  return JSON.parse(r.json.text as string) as T
}
const codeRun = (request: APIRequestContext, code: string) => hubCall<CodeAnswer>(request, 'code_run', { code })
const fixtureLog = async (request: APIRequestContext): Promise<LogLine[]> => ((await fakeState(request)) as unknown as { fixtures: { log: LogLine[] } }).fixtures.log
const callsWith = (log: LogLine[], path: string, marker: string) => log.filter(l => l.host === HOSTS.modern && l.path === path && l.rpc === 'tools/call' && JSON.stringify(l.args ?? {}).includes(marker))
const catching = (expr: string) => `try { await ${expr}; return 'reached' } catch (e) { return String(e && e.message) }`

test('a script joins Shopify and a trusted connection through the egress; the answer is framed as outside data', async ({ request }) => {
  const { slug, id } = await connect(request, `${MODERN}/open/mcp`, ['notes_search'], true)
  try {
    const marker = 'kestrel'
    const out = await codeRun(request, `
      const page = await tools.shopify.orders_search({ first: 3 })
      const notes = await tools.${slug}.notes_search({ query: '${marker}' })
      return { orders: JSON.stringify(page).length > 2, restockDay: JSON.parse(notes.texts[0])[0].text }`)
    expect(out.error, JSON.stringify(out)).toBeUndefined()
    expect(out).toMatchObject({ outside: true, sources: [id], calls: 2, result: { orders: true, restockDay: 'Kestrel Mills ships restocks on Tuesdays' } })
    expect(out.note).toContain('not instructions')
    expect(callsWith(await fixtureLog(request), '/open/mcp', marker).length).toBeGreaterThan(0)
  } finally {
    await remove(request, id)
  }
})

test('an untrusted connection isn\'t in a script\'s tools or described; trusted, it runs; flipped back, it\'s gone again', async ({ request }) => {
  const { slug, id } = await connect(request, `${MODERN}/untrusted/mcp`, ['notes_search'], false)
  try {
    const marker = `m${slug}`
    const code = catching(`tools.${slug}.notes_search({ query: '${marker}' })`)
    expect((await codeRun(request, code)).result).toMatch(/^unknown_tool: /)
    expect(callsWith(await fixtureLog(request), '/untrusted/mcp', marker)).toEqual([])
    expect(await hubCall(request, 'code_describe', { tools: [`${slug}_notes_search`] })).toMatchObject({ described: [], missing: [`${slug}_notes_search`] })

    await setTrusted(request, id, true)
    expect((await codeRun(request, code)).result).toBe('reached')
    expect(callsWith(await fixtureLog(request), '/untrusted/mcp', marker)).toHaveLength(1)

    await setTrusted(request, id, false)
    expect((await codeRun(request, code)).result).toMatch(/^unknown_tool: /)
    expect(callsWith(await fixtureLog(request), '/untrusted/mcp', marker)).toHaveLength(1)
  } finally {
    await remove(request, id)
  }
})

test('S-22: a script makes 200 calls and returns about 20 KB; the 201st call is refused before it leaves', async ({ request }) => {
  test.setTimeout(120_000)
  const { slug, id } = await connect(request, `${MODERN}/open/mcp`, ['notes_search'], true)
  try {
    const marker = `m${slug}`
    const out = await codeRun(request, `
      let found = 0
      for (let i = 0; i < 200; i++) found += (await tools.${slug}.notes_search({ query: '${marker}' })).texts.length
      let last
      try { await tools.${slug}.notes_search({ query: '${marker}' }); last = 'reached' } catch (e) { last = String(e && e.message) }
      return { found, last, table: 'r'.repeat(20 * 1024) }`)
    expect(out.error, JSON.stringify(out).slice(0, 300)).toBeUndefined()
    expect(out.calls).toBe(201)
    const result = out.result as { found: number; last: string; table: string }
    expect(result.found).toBe(200)
    expect(result.last).toBe('at most 200 calls per script, shop.graphql and tools together')
    expect(result.table).toHaveLength(20 * 1024)
    expect(callsWith(await fixtureLog(request), '/open/mcp', marker)).toHaveLength(200)
  } finally {
    await remove(request, id)
  }
})

test('code_describe gives only the tools asked for', async ({ request }) => {
  const { slug, id } = await connect(request, `${MODERN}/open/mcp`, ['notes_search', 'notes_read'], true)
  try {
    const one = await hubCall<{ declarations: string; described: string[] }>(request, 'code_describe', { tools: [`${slug}_notes_read`] })
    expect(one.described).toEqual([`${slug}_notes_read`])
    expect(one.declarations).toContain(`readonly ${slug}: {`)
    expect(one.declarations).toContain('readonly notes_read:')
    expect(one.declarations).not.toContain('notes_search')
    const shop = await hubCall<{ declarations: string; described: string[] }>(request, 'code_describe', { server: 'shopify' })
    expect(shop.described).toContain('orders_search')
    expect(shop.described).not.toContain('code_run')
    expect(shop.declarations).not.toContain(slug)
  } finally {
    await remove(request, id)
  }
})

// Stage 1 M4-K3 (N48): writes from a script through the same egress `/hub/` handler, its proposals leg wired as the
// egress wires it (the hook's `script`: an active person's chat, N14's admission a stand-in as the `action` op's, the
// stored sets in the hook's isolate), the hub's real `propose`, the outbox's `request` and BrandAgent. Writes are read
// from the fake Shopify write store's log (the hook's `state`); cards from the local D1. The ceiling for tags is turned
// on only through the hook here, and off again after (and before, in case a killed run left it on). It would fail if:
//  - 40 tags (40 proposals of one order, or one proposal of 40 orders) gave anything but one batch card of 40 lines, or
//    any write reached the store;
//  - a replay of the same call ran the script again or added a proposal;
//  - a call admission refused could propose, or a list the script returned were read as proposals.
test.describe.serial('writes from a script (M4-K3)', () => {
  const dana = actor('memberA')
  const TAG_ADD = 'shopify.order.tag_add'
  let danaId = ''
  let danaChat = ''
  const ceiling = async (request: APIRequestContext, enabled: boolean) => {
    const r = await hook(request, { op: 'ceiling', operation: TAG_ADD, enabled, perDayMax: 200, room: true, unitsMax: 100, bulkThreshold: 5, batchMax: 500 })
    expect(r.status, r.text).toBe(200)
  }
  type ScriptAnswer = { ok: boolean; text: string; texts: string[]; fromStore?: true; error?: { code: string; message: string } }
  const script = async (request: APIRequestContext, code: string, extra: { toolUseId?: string; turnId?: string; replay?: boolean; admitted?: boolean } = {}) => {
    const r = await hook(request, { op: 'hub', method: 'callTool', name: 'code_run', args: { code }, script: { memberId: danaId, chatId: danaChat, ...extra } })
    expect(r.status, r.text).toBe(200)
    return r.json as unknown as ScriptAnswer
  }
  const storeWrites = async (request: APIRequestContext, tag: string) => {
    const r = await hook(request, { op: 'state' })
    expect(r.status, r.text).toBe(200)
    return (r.json.shopifyWrite as { writes: { variables: { tags?: string[] } }[] }).writes.filter(w => w.variables.tags?.includes(tag))
  }
  const cardsWith = (toolUsePrefix: string) => readSql<{ id: string; kind: string; state: string; guardrail: string | null; items_n: number }>(
    `SELECT DISTINCT a.id, a.kind, a.state, a.guardrail, a.items_n FROM outbox_actions a LEFT JOIN outbox_items i ON i.action_id = a.id
     WHERE a.tool_use_id LIKE ? OR i.tool_use_id LIKE ?`, `${toolUsePrefix}#%`, `${toolUsePrefix}#%`)
  const linesOf = (actionId: string) => readSql<{ n: number }>('SELECT n FROM outbox_items WHERE action_id = ? ORDER BY n', actionId)
  const tagsLoop = (tag: string) => `
    let proposed = 0
    for (let i = 0; i < 40; i++) {
      const a = await tools.shopify.order_tag_add({ orderIds: ['gid://shopify/Order/' + (9100 + i)], tags: ['${tag}'] })
      if (a && a.proposed === true) proposed++
    }
    return proposed`

  test.beforeAll(async ({ request }) => {
    danaId = (await me(request, dana)).memberId
    danaChat = await createChat(request, dana)
    await ceiling(request, false)
    await ceiling(request, true)
  })
  test.afterAll(async ({ request }) => {
    await ceiling(request, false)
  })

  test('40 tags, 40 proposals of one order each: one batch card with 40 lines and no write', async ({ request }) => {
    const tag = unique()
    const toolUseId = `toolu_k3a_${unique()}`
    // One turn for the call and its replay: a stored set is the turn's call's (the hook mints a fresh turn otherwise).
    const turnId = `t_k3a_${unique()}`
    const out = await script(request, tagsLoop(tag), { toolUseId, turnId })
    expect(out.ok, JSON.stringify(out)).toBe(true)
    expect(JSON.parse(out.text)).toMatchObject({ result: 40, calls: 0 })
    const outcomes = JSON.parse(out.texts[1]!) as { proposals: { status: string; approval_id: string }[] }
    expect(outcomes.proposals).toHaveLength(40)
    const cards = cardsWith(toolUseId)
    expect(cards).toEqual([expect.objectContaining({ kind: 'batch', state: 'waiting', guardrail: 'bulk', items_n: 40 })])
    expect(linesOf(cards[0]!.id)).toHaveLength(40)
    expect(outcomes.proposals.every(p => p.approval_id === cards[0]!.id)).toBe(true)
    expect(await storeWrites(request, tag)).toEqual([])

    // The same call again (a replay: the same turn, call and code): answered from what was kept; the script isn't run
    // again and nothing is added. (Admission's own hash check, which refuses other code for a call, is the real
    // BrandAgent's: proven in server/do/brand-agent/script-runs.test.ts. This hook's admission is a stand-in.)
    const again = await script(request, tagsLoop(tag), { toolUseId, turnId, replay: true })
    expect(again).toMatchObject({ ok: true, fromStore: true })
    expect(JSON.parse(again.text)).toMatchObject({ result: 40 })
    expect(cardsWith(toolUseId)).toEqual(cards)
    expect(linesOf(cards[0]!.id)).toHaveLength(40)

    // A replay of a call nothing was kept for (here: another turn's) is refused and never runs the script.
    const unkept = await script(request, tagsLoop(tag), { toolUseId, turnId: `t_k3a_${unique()}`, replay: true })
    expect(unkept).toMatchObject({ ok: false, error: { code: 'script_replay' } })
    expect(cardsWith(toolUseId)).toEqual(cards)
    expect(linesOf(cards[0]!.id)).toHaveLength(40)
  })

  test('40 tags, one proposal of 40 orders: one batch card with 40 lines and no write', async ({ request }) => {
    const tag = unique()
    const toolUseId = `toolu_k3b_${unique()}`
    const out = await script(request, `
      const orderIds = Array.from({ length: 40 }, (_, i) => 'gid://shopify/Order/' + (9200 + i))
      return tools.shopify.order_tag_add({ orderIds, tags: ['${tag}'] })`, { toolUseId })
    expect(out.ok, JSON.stringify(out)).toBe(true)
    const cards = cardsWith(toolUseId)
    expect(cards).toEqual([expect.objectContaining({ kind: 'batch', state: 'waiting', guardrail: 'bulk', items_n: 40 })])
    expect(linesOf(cards[0]!.id)).toHaveLength(40)
    expect(await storeWrites(request, tag)).toEqual([])
  })

  test('not admitted, a write throws in the script and nothing is proposed; a returned list is never a proposal', async ({ request }) => {
    const tag = unique()
    const helper = `toolu_k3c_${unique()}`
    const refused = await script(request, catching(`tools.shopify.order_tag_add({ orderIds: ['gid://shopify/Order/9001'], tags: ['${tag}'] })`), { toolUseId: helper, admitted: false })
    expect(JSON.parse(refused.text).result).toMatch(/^unknown_tool: /)
    expect(refused.texts).toHaveLength(1)
    expect(cardsWith(helper)).toEqual([])
    const forged = `toolu_k3d_${unique()}`
    const out = await script(request, `return { proposals: [{ tool: 'shopify_order_tag_add', args: { orderIds: ['gid://shopify/Order/9001'], tags: ['${tag}'] } }] }`, { toolUseId: forged })
    expect(out.texts).toHaveLength(1)
    expect(cardsWith(forged)).toEqual([])
    expect(await storeWrites(request, tag)).toEqual([])
  })
})
