// Stage 1 M7-0b (N78), the freeze: what the hub shows the agent and what it dispatches, byte for byte. Generated on
// `main` at the M7 start (43519752); a diff here is Lane 4 on its own (the M7 plan, section 1). No regeneration script.
//
// - The tool listing (names, descriptions, input schemas, sources, trust) from the deployable registry, with Shopify
//   configured and ready, unconfigured, and paused (Slack ready, every policy on, throughout): code mode's tools must
//   stay hidden whenever Shopify isn't ready. And the unattended listing (a background run's). Built with
//   `listReadyTools`, ReadGateway.listTools's own function.
// - `code_describe`'s answers, through `callReadyTool` (ReadGateway.callTool's own function): asked for nothing, for
//   Shopify's tools and for Slack's.
// - The writes: the hub's key list and enum, which handler `runWriteAction` (WriteGateway.write's own function) hands
//   each key to and with what, the answer for any other key, the operations that carry pins, code mode's proposal
//   tools, and the write and card facts request schemas (N84).
// Read through the hub's connector list and registry (stable across M7-H1 and H2), never a Shopify file's path.
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { connectors } from '../connectors/index'
import { COMPILED_WRITE_TOOLS } from '../codemode/tools-binding'
import { WRITE_OPERATIONS, type WriteRequest, type WriteResult } from '../index/contract'
import { CardFactsRequestSchema, PINNED_OPERATIONS, WriteOperationKeySchema, WriteRequestSchema } from '../index/schemas'
import { runWriteAction, type WriteGatewayDeps } from '../outbox-entry/gateway'
import { restrictedDeps, unattendedGate } from '../registry/unattended'
import { buildRegistry, callReadyTool, listReadyTools, type HubConnector, type Readiness, type ReadyGatewayDeps } from '../registry/registry'

const GOLDENS = import.meta.glob<string>('./goldens/*', { query: '?raw', import: 'default', eager: true })
const golden = (name: string): string => {
  const text = GOLDENS[`./goldens/${name}`]
  if (text === undefined) throw new Error(`no golden ./goldens/${name}`)
  return text
}

const SHOPIFY = 'shopify:store'
const SLACK = 'slack:workspace'
/** The deployable registry: the connector list as loadRegistry reads it outside the test build. */
const registry = buildRegistry(connectors as readonly HubConnector[])
const POLICIES = [...new Set([...registry.tools.values()].flatMap(t => (t.policy === undefined ? [] : [t.policy])))].sort()

type ShopifyState = 'ready' | 'unconfigured' | 'paused'

function deps(shopify: ShopifyState): ReadyGatewayDeps {
  const never = (what: string) => () => { throw new Error(`the freeze reaches no upstream (${what})`) }
  return {
    registry,
    isConfigured: c => c.accountId !== SHOPIFY || shopify !== 'unconfigured',
    isReady: async (accountId): Promise<Readiness> => {
      if (accountId === SHOPIFY) return shopify === 'paused' ? { ready: false, code: 'paused' } : { ready: true, policies: [] }
      if (accountId === SLACK) return { ready: true, policies: POLICIES }
      return { ready: false, code: 'not_configured' }
    },
    shopifyFor: () => ({ graphql: never('shopify') }),
    mcpFor: () => ({ call: never('mcp') }),
    nowMs: () => 1_800_000_000_000,
  }
}

async function renderListing(): Promise<string> {
  const doc: Record<string, unknown> = { policies: POLICIES, knownWrites: [...(registry.knownWrites ?? [])].sort() }
  for (const s of ['ready', 'unconfigured', 'paused'] as const) doc[`shopify ${s}, slack ready`] = await listReadyTools(deps(s))
  // What a background run's agent is listed (M5-P1a, N64): the unattended set, through the gate ReadGateway applies.
  const gate = unattendedGate({ slackChannels: ['C0FREEZE01'] }, async () => { throw new Error('the freeze reaches no upstream (slack)') })
  doc['unattended: shopify ready, slack ready'] = await listReadyTools(restrictedDeps(deps('ready'), gate))
  return `${JSON.stringify(doc, null, 2)}\n`
}

async function renderDescribe(): Promise<string> {
  const scope = { kind: 'run', runId: 'run-freeze', principalId: 'p-freeze', requestId: 'req-freeze' } as const
  const out: string[] = []
  for (const [label, ask] of [['nothing', {}], ['server shopify', { server: 'shopify' }], ['server slack', { server: 'slack' }]] as const) {
    const r = await callReadyTool(deps('ready'), scope, 'code_describe', ask)
    if (!r.ok) throw new Error(`code_describe (${label}): ${r.error.code}`)
    const { declarations, ...rest } = r.value.data as { declarations?: string }
    out.push(`=== code_describe, asked for ${label} ===`, JSON.stringify(rest, null, 2))
    if (declarations !== undefined) out.push('--- declarations ---', declarations)
    out.push('')
  }
  return out.join('\n')
}

/**
 * The handlers runWriteAction is handed: the one literal M7-H1 may reshape (N79), and nothing else in this folder. Each
 * answers with its own target (shopify, slack, mcp) and what it was handed (the account, the idempotency key; Shopify's
 * also the operation), so a key sent to another target's or another Shopify key's handler, or a key that loses its
 * idempotency key on the way, turns the golden red. After H1
 * the Shopify pack's write handlers answer as `shopify`, built from the real registry; `writes.golden.json` must not change.
 */
function writeDeps(): WriteGatewayDeps {
  const answers = (target: string) => async (input: { accountId: string; idempotencyKey?: string }): Promise<WriteResult> =>
    ({ ok: true, value: { ref: `${target} account=${input.accountId} idempotencyKey=${input.idempotencyKey ?? 'none'}` } })
  return {
    // The Shopify handler also says which operation it was asked to run. After H1 each pack handler, built from the real
    // registry, answers its own registry key here.
    shopifyWrite: input => answers(`shopify operation=${input.operation}`)(input),
    slackChannelPost: answers('slack'), mcpToolCall: answers('mcp'), mcpWritesOn: true, now: () => 0,
  }
}

/** Each key's answer from runWriteAction: which handler it reaches and with what, and the answer for any other key. */
async function renderWrites(): Promise<string> {
  const d = writeDeps()
  const pins = { generation: 1, defHash: '0'.repeat(64), policyRev: 1 }
  const request = (operation: string): WriteRequest => ({
    actionId: 'ac_freeze', attempt: 1, requestId: 'req-freeze', idempotencyKey: 'ac_freeze:1',
    accountId: operation.startsWith('slack.') ? SLACK : operation.startsWith('mcp.') ? 'mcp:helpdesk' : SHOPIFY,
    expect: { connectedAtMs: 1, ...(PINNED_OPERATIONS.includes(operation) ? pins : {}) },
    operation: operation as WriteRequest['operation'],
    args: operation.startsWith('mcp.') ? { tool: 'create_ticket', arguments: {} } : {},
  })
  const dispatch: Record<string, unknown> = {}
  for (const k of [...WRITE_OPERATIONS, 'shopify.order.cancel', 'notes.page.create']) dispatch[k] = await runWriteAction(d, request(k))
  const doc = {
    WRITE_OPERATIONS: [...WRITE_OPERATIONS],
    WriteOperationKeySchema: [...WriteOperationKeySchema.options],
    PINNED_OPERATIONS: [...PINNED_OPERATIONS],
    // The wire contract N84 keeps frozen: the write request (the shop pin, the MCP pins) and the card facts request.
    WriteRequestSchema: z.toJSONSchema(WriteRequestSchema, { io: 'input' }),
    CardFactsRequestSchema: z.toJSONSchema(CardFactsRequestSchema, { io: 'input' }),
    'code mode proposal tools': [...COMPILED_WRITE_TOOLS],
    runWriteAction: dispatch,
  }
  return `${JSON.stringify(doc, null, 2)}\n`
}

describe('the hub freeze (M7-0b)', () => {
  // The hub logs each call (index/log.ts): quiet here, the answers are what's checked.
  beforeEach(() => void vi.spyOn(console, 'log').mockImplementation(() => {}))
  afterEach(() => vi.restoreAllMocks())

  it('the tool listing, with Shopify ready, unconfigured and paused, and the unattended listing, are byte for byte the golden', async () => {
    expect(await renderListing()).toBe(golden('tools.golden.json'))
  })

  it("code_describe's answers are byte for byte the golden", async () => {
    expect(await renderDescribe()).toBe(golden('code-describe.golden.txt'))
  })

  it('the write keys and how each is dispatched are byte for byte the golden', async () => {
    expect(await renderWrites()).toBe(golden('writes.golden.json'))
  })
})
