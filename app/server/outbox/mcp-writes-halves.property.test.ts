// Stage 2 A6 (decision 10, Fable M6 and its answer to question 2): the master switch for writes in tools connected by
// address has two halves, the product's technical setting `t:mcp_writes` (permissions/mcp-writes.ts) and the hub's
// Worker variable `MCP_WRITES` (hub/connections/mcp-writes.ts). Real D1, the real outbox (request, answer), the real
// claim and dispatcher, and behind the dispatcher the hub's own write entry (`runWriteAction`, loaded from the hub as
// write-safety.property.test.ts loads it) with a recording connection. Ways it can fail, written down first:
//  H1. a connected tool's write leaves the hub unless both halves are on: the product's stored text is missing, true or
//      null, and the hub's variable is exactly "on";
//  H2. the product's half off during the hold lets the claim through (the hub is asked at all), or leaves the card
//      anything but withdrawn `policy_changed`;
//  H3. the product's half off at the request makes a card;
//  H4. (PR #901 review) the product's half off while a card waits lets anyone approve it (to be withdrawn at the
//      claim), or the refusal doesn't say why.
// The oracle names the stored texts that are on as literals (missing, `true`, `null`), never the code under test.
// The two halves are drawn independently, each over the values that turn it on and a spread of near misses.
import { fc, test } from '@fast-check/vitest'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { WriteGateway, WriteRequest, WriteResult } from '../../hub/index/contract.ts'
import type { ConnectionWriteTools } from '../do/brand-agent/write-tools.ts'
import { ceiling, mcpWritesSetting } from '../permissions/test-support.ts'
import { sendAction } from './dispatch.ts'
import { outboxFacts } from './facts.ts'
import { openOutbox } from './store.ts'
import { ADMIN, HUB_FACTS, fresh, notices, requestCtx, rowOf, world } from './test-support.ts'

// The hub's compile-time test switch (hub/globals.d.ts): off here, as in the hub's deployable build, so its log lines
// go straight to the console (as write-safety.property.test.ts sets it).
declare global {
  var __INHOUSE_HUB_TEST__: boolean
}
globalThis.__INHOUSE_HUB_TEST__ = false

/** The hub's own code under test (hub/outbox-entry/gateway.ts `WriteGatewayDeps`, hub/connections/mcp-writes.ts). */
interface McpInput { accountId: string; tool: string; args: Record<string, unknown>; expect: { generation: number; defHash: string; policyRev: number } }
interface HubDeps {
  shopifyWrite(input: unknown): Promise<WriteResult>; slackChannelPost(input: unknown): Promise<WriteResult>
  mcpToolCall(input: McpInput): Promise<WriteResult>; mcpWritesOn: boolean
}
interface HubCode {
  runWriteAction(deps: HubDeps, req: WriteRequest): Promise<WriteResult>
  hubMcpWritesOn(env: { MCP_WRITES?: unknown }): boolean
}
const HUB_FILES = ['../../hub/outbox-entry/gateway.ts', '../../hub/connections/mcp-writes.ts']
async function loadHub(): Promise<HubCode> {
  const mods = await Promise.all(HUB_FILES.map(f => import(/* @vite-ignore */ f) as Promise<Record<string, unknown>>))
  const code = Object.assign({}, ...mods) as Record<string, unknown>
  for (const name of ['runWriteAction', 'hubMcpWritesOn']) if (typeof code[name] !== 'function') throw new Error(`the hub no longer exports ${name}`)
  return code as unknown as HubCode
}

const db = env.DB
const T0 = 1_800_000_000_000
const HASH = 'b'.repeat(64)
const NOTES: ConnectionWriteTools = {
  accountId: 'mcp:notes', label: 'Notes desk', generation: 7, policyRev: 3, paused: false, live: true, trusted: true,
  writeTools: [{ name: 'notes_write', hubName: 'notes_notes_write', defHash: HASH, description: 'Add a note.', inputSchema: { type: 'object' } }],
}
const PROPOSAL = { operation: 'mcp.tool.call' as const, args: { connection: 'mcp:notes', tool: 'notes_write', arguments: { text: 'Restock done' } } }

/** The product's stored text: the three that are on, and near misses (a forged row can hold any text). */
const productArb = fc.oneof(
  { weight: 3, arbitrary: fc.constantFrom<string | null>(null, 'true', 'null') },
  fc.constantFrom('false', '"true"', 'TRUE', ' true', '1', '0', '"on"', '{}', '[]', ''),
  fc.string({ maxLength: 6 }),
)
/** The hub's variable: unset, exactly "on", and near misses. */
const hubArb = fc.oneof(
  { weight: 3, arbitrary: fc.constantFrom<string | undefined>('on') },
  fc.constantFrom<string | undefined>(undefined),
  fc.constantFrom('', 'off', 'On', 'ON', ' on', 'on ', 'true', '1', '"on"'),
  fc.string({ maxLength: 4 }),
)

/** The oracle: the product's half is on for exactly these stored texts (no row, `true`, `null`). */
const ON_TEXTS: readonly (string | null)[] = [null, 'true', 'null']
const productIsOn = (product: string | null): boolean => ON_TEXTS.includes(product)

const port = (now: number) => openOutbox({
  db, requestId: fresh('h'), now: () => now, schedule: async () => {},
  facts: outboxFacts({ db, hubAccounts: async () => HUB_FACTS, connections: async () => [NOTES] }),
})

let hub!: HubCode
/** Which of the four (product on or off, hub on or off) the property reached: all four, or it proved less than it says. */
const reached = new Set<string>()
beforeEach(async () => { hub ??= await loadHub() })
/** Each run starts from the same world: no card left from the run before. */
async function freshWorld(): Promise<void> {
  await world(db)
  await ceiling(db, 'mcp.tool.call', { enabled: true, perDayMax: 50, loweredRev: 1 })
}

describe('both halves on, or no connected tool write goes out (Stage 2 A6)', () => {
  test.prop([productArb, hubArb], { numRuns: 60 })('H1, H2: an approved card, the product\'s half drawn during the hold, the hub\'s drawn', async (product, hubVar) => {
    await freshWorld()
    // The card is made and approved while the product's half is on (missing).
    const asked = await port(T0).request(requestCtx({ nowMs: T0 }), PROPOSAL, { mode: 'tool' })
    if (asked.outcome !== 'waiting') throw new Error(`no card: ${JSON.stringify(asked)}`)
    const id = asked.action.id
    await port(T0 + 1).answer({ memberId: ADMIN, role: 'admin' }, id, { choice: 'approve', ifRev: (await rowOf(db, id))!.rev })
    expect((await rowOf(db, id))!.state).toBe('approved')

    // The Inhouse team's switch as drawn, then the send after the hold, through the hub's own entry.
    await mcpWritesSetting(db, product)
    const sent: McpInput[] = []
    let asks = 0
    const gateway: WriteGateway = {
      runAction: async req => {
        asks++
        return hub.runWriteAction({
          shopifyWrite: async () => { throw new Error('no Shopify write here') },
          slackChannelPost: async () => { throw new Error('no Slack post here') },
          mcpToolCall: async input => { sent.push(input); return { ok: true, value: { ref: 'notes_notes_write ran' } } },
          mcpWritesOn: hub.hubMcpWritesOn({ MCP_WRITES: hubVar }),
        }, req)
      },
    }
    await sendAction(id, { db, nowMs: T0 + 20_000, hub: gateway, notify: notices().notify, requestId: fresh('send'), again: () => {}, gate: { paused: false, pauseGen: 0 }, timeoutMs: 1_000 })

    const productOn = productIsOn(product)
    const hubOn = hubVar === 'on'
    reached.add(`${productOn}|${hubOn}`)
    // H1: out exactly once when both are on, never otherwise.
    expect(sent.length, `product ${JSON.stringify(product)}, hub ${JSON.stringify(hubVar)}`).toBe(productOn && hubOn ? 1 : 0)
    const row = (await rowOf(db, id))!
    if (!productOn) {
      // H2: the claim's own statement stopped it: the hub was never asked, and the card is withdrawn.
      expect(asks).toBe(0)
      expect(row).toMatchObject({ state: 'withdrawn', lapsed_reason: 'policy_changed' })
    } else {
      expect(asks).toBe(1)
      expect(row.state).toBe(hubOn ? 'sent' : 'failed')
    }
  })

  it('the property above reached all four: both on, each half alone off, and both off', () => {
    expect([...reached].sort()).toEqual(['false|false', 'false|true', 'true|false', 'true|true'])
  })

  test.prop([productArb], { numRuns: 30 })('H3: with the product\'s half off at the request, no card is made', async product => {
    await freshWorld()
    await mcpWritesSetting(db, product)
    const asked = await port(T0).request(requestCtx({ nowMs: T0 }), PROPOSAL, { mode: 'tool' })
    if (productIsOn(product)) expect(asked.outcome).toBe('waiting')
    else expect(asked).toMatchObject({ outcome: 'refused', reason: 'over_ceiling' })
  })

  test.prop([productArb], { numRuns: 30 })('H4: with the product\'s half drawn while the card waits, an Approve lands exactly when it is on, else it is refused `writes_off` and the card waits', async product => {
    await freshWorld()
    const asked = await port(T0).request(requestCtx({ nowMs: T0 }), PROPOSAL, { mode: 'tool' })
    if (asked.outcome !== 'waiting') throw new Error(`no card: ${JSON.stringify(asked)}`)
    await mcpWritesSetting(db, product)
    const got = await port(T0 + 1).answer({ memberId: ADMIN, role: 'admin' }, asked.action.id, { choice: 'approve', ifRev: asked.action.rev })
    if (productIsOn(product)) {
      expect(got).toMatchObject({ action: { state: 'approved' } })
    } else {
      expect(got).toEqual({ refused: { code: 'conflict', reason: 'writes_off' } })
      expect(await rowOf(db, asked.action.id)).toMatchObject({ state: 'waiting', rev: asked.action.rev })
    }
  })
})
