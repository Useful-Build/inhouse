// The freeze: what the hub shows the agent and what it dispatches, byte for byte. Generated on
// `main` at the freeze point (43519752); a diff here is Lane 4 on its own. No regeneration script.
//
// - The tool listing (names, descriptions, input schemas, sources, trust) from the deployable registry, with Shopify
//   configured and ready, unconfigured, and paused (Slack has no compiled tools since open-tools T3b): code mode's tools must
//   stay hidden whenever Shopify isn't ready (no connection here; code mode lists them with a trusted connection, tested in
//   codemode/route.test.ts). Built with `listReadyTools`, ReadGateway.listTools's own function. Those three know no grant;
//   a fourth entry holds the descriptions that change under a grant known to hold no optional scope (a permission is
//   said to be missing only then).
// - `code_describe`'s answers, through `callReadyTool` (ReadGateway.callTool's own function): asked for nothing, for
//   Shopify's tools.
// - The writes: the hub's key list and enum, which handler `runWriteAction` (WriteGateway.write's own function) hands
//   each key to and with what, the answer for any other key, the operations that carry pins, code mode's proposal
//   tools, and the write and card facts request schemas.
// Read through the hub's connector list and registry (stable across the pack refactor), never a Shopify file's path.
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { connectors } from '../connectors/index'
import { COMPILED_WRITE_TOOLS } from '../codemode/tools-binding'
import { WRITE_OPERATIONS, type WriteRequest, type WriteResult } from '../index/contract'
import { CardFactsRequestSchema, PINNED_OPERATIONS, WriteOperationKeySchema, WriteRequestSchema } from '../index/schemas'
import { runWriteAction, type WriteGatewayDeps } from '../outbox-entry/gateway'
import { buildRegistry, callReadyTool, listReadyTools, type HubConnector, type Readiness, type ReadyGatewayDeps } from '../registry/registry'

const GOLDENS = import.meta.glob<string>('./goldens/*', { query: '?raw', import: 'default', eager: true })
const golden = (name: string): string => {
  const text = GOLDENS[`./goldens/${name}`]
  if (text === undefined) throw new Error(`no golden ./goldens/${name}`)
  return text
}

const SHOPIFY = 'shopify:store'
/** The brand's Slack connection, which `slack.channel.post` names (connectors/slack/connection.ts). */
const SLACK = 'mcp:teamslack'
/** The deployable registry: the connector list as loadRegistry reads it outside the test build. */
const registry = buildRegistry(connectors as readonly HubConnector[])

type ShopifyState = 'ready' | 'unconfigured' | 'paused'

function deps(shopify: ShopifyState): ReadyGatewayDeps {
  const never = (what: string) => () => { throw new Error(`the freeze reaches no upstream (${what})`) }
  return {
    registry,
    isConfigured: c => c.accountId !== SHOPIFY || shopify !== 'unconfigured',
    isReady: async (accountId): Promise<Readiness> => {
      if (accountId === SHOPIFY) return shopify === 'paused' ? { ready: false, code: 'paused' } : { ready: true }
      return { ready: false, code: 'not_configured' }
    },
    shopifyFor: () => ({ graphql: never('shopify') }),
    nowMs: () => 1_800_000_000_000,
  }
}

async function renderListing(): Promise<string> {
  const doc: Record<string, unknown> = {}
  for (const s of ['ready', 'unconfigured', 'paused'] as const) doc[`shopify ${s}`] = await listReadyTools(deps(s))
  // On a call that may read customer details, so the customer lookup is in it.
  const required = registry.modules.find(c => c.accountId === SHOPIFY)!.scopes.required
  const ready = await listReadyTools(deps('ready'))
  const lacking = await listReadyTools({ ...deps('ready'), grantedScopes: async () => required, customerDetails: true })
  doc['shopify ready, a grant known to hold no optional scope: the descriptions that change'] = lacking
    .filter(t => !ready.some(r => r.name === t.name && r.description === t.description))
    .map(t => ({ name: t.name, description: t.description }))
  return `${JSON.stringify(doc, null, 2)}\n`
}

async function renderDescribe(): Promise<string> {
  const scope = { kind: 'run', runId: 'run-freeze', principalId: 'p-freeze', requestId: 'req-freeze' } as const
  const out: string[] = []
  for (const [label, ask] of [['nothing', {}], ['server shopify', { server: 'shopify' }]] as const) {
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
 * The handlers runWriteAction is handed: the one literal the pack refactor may reshape, and nothing else in this folder. Each
 * answers with its own target (shopify, slack, mcp) and what it was handed (the account, the idempotency key; Shopify's
 * also the operation), so a key sent to another target's or another Shopify key's handler, or a key that loses its
 * idempotency key on the way, turns the golden red. After the pack refactor
 * the Shopify pack's write handlers answer as `shopify`, built from the real registry; `writes.golden.json` must not change.
 */
function writeDeps(): WriteGatewayDeps {
  const answers = (target: string) => async (input: { accountId: string; idempotencyKey?: string }): Promise<WriteResult> =>
    ({ ok: true, value: { ref: `${target} account=${input.accountId} idempotencyKey=${input.idempotencyKey ?? 'none'}` } })
  return {
    // The Shopify handler also says which operation it was asked to run. After the pack refactor each pack handler, built from the real
    // registry, answers its own registry key here.
    shopifyWrite: input => answers(`shopify operation=${input.operation}`)(input),
    slackChannelPost: answers('slack'), mcpToolCall: answers('mcp'), now: () => 0,
  }
}

/** Each key's answer from runWriteAction: which handler it reaches and with what, and the answer for any other key. */
async function renderWrites(): Promise<string> {
  const d = writeDeps()
  const pins = { generation: 1, defHash: '0'.repeat(64), policyRev: 1, authority: 'approval' as const }
  const request = (operation: string): WriteRequest => ({
    actionId: 'ac_freeze', attempt: 1, requestId: 'req-freeze', idempotencyKey: 'ac_freeze:1',
    accountId: operation.startsWith('slack.') ? SLACK : operation.startsWith('mcp.') ? 'mcp:helpdesk' : SHOPIFY,
    expect: { connectedAtMs: 1, ...(PINNED_OPERATIONS.includes(operation) ? pins : {}) },
    operation: operation as WriteRequest['operation'],
    args: operation.startsWith('mcp.') ? { tool: 'create_ticket', arguments: {} } : {},
  })
  const dispatch: Record<string, unknown> = {}
  for (const k of [...WRITE_OPERATIONS, 'shopify.order.delete', 'notes.page.create']) dispatch[k] = await runWriteAction(d, request(k))
  const doc = {
    WRITE_OPERATIONS: [...WRITE_OPERATIONS],
    WriteOperationKeySchema: [...WriteOperationKeySchema.options],
    PINNED_OPERATIONS: [...PINNED_OPERATIONS],
    // The wire contract kept frozen: the write request (the shop pin, the MCP pins) and the card facts request.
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

  it('the tool listing, with Shopify ready, unconfigured and paused, is byte for byte the golden', async () => {
    expect(await renderListing()).toBe(golden('tools.golden.json'))
  })

  it("code_describe's answers are byte for byte the golden", async () => {
    expect(await renderDescribe()).toBe(golden('code-describe.golden.txt'))
  })

  it('the write keys and how each is dispatched are byte for byte the golden', async () => {
    expect(await renderWrites()).toBe(golden('writes.golden.json'))
  })
})
