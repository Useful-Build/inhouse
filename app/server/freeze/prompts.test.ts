// The freeze: the system prompt each turn sends, byte for byte, over a matrix of what the turn
// reads, and the morning-check routine's prompt, description and output format. Generated on `main` at commit
// 43519752. Moving Shopify code behind a seam must change no byte the agent reads: a diff here is Lane 4 on its
// own. There is no regeneration script: a planned prompt change rewrites the golden by hand,
// with a new SYSTEM_PROMPT_VERSION and eval results.
//
// Everything is built through the entry points the product calls (`turnSystemPrompt`, `routinePrompt`,
// `systemDescription`, `outputFormatOf`), never from a Shopify file's path, so the goldens hold while files move.
// The goldens are read as text the way server/outbox/boundary.test.ts reads sources (this project runs in workerd).
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AccountStatus, AccountSummary, HubResult, WriteOperationKey } from '../../hub/index/contract.ts'
import { turnSystemPrompt, type PromptConnection, type TurnPromptDeps } from '../prompt/connected.ts'
import { SYSTEM_PROMPT_V1, SYSTEM_PROMPT_V2, SYSTEM_PROMPT_VERSION } from '../prompt/system.ts'
import { outputFormatOf, routinePrompt, systemDescription } from '../routines/prompts.ts'

const GOLDENS = import.meta.glob<string>('./goldens/*', { query: '?raw', import: 'default', eager: true })
const golden = (name: string): string => {
  const text = GOLDENS[`./goldens/${name}`]
  if (text === undefined) throw new Error(`no golden ./goldens/${name}`)
  return text
}

function account(accountId: string, o: Partial<AccountStatus> & { configured?: boolean } = {}): AccountSummary {
  const { configured = true, ...status } = o
  return {
    // The brand's Slack is a connection (`mcp:<slug>`) the hub names `slack`.
    accountId, connector: accountId.startsWith('mcp:') ? 'slack' : accountId.split(':')[0]!, configured,
    status: {
      accountId, state: 'active', kid: 'k1', expiresAt: null, scopes: [], lastError: null, paused: false, kind: 'mcp_runtime',
      connectedBy: null, connectedAt: null, revokeFailedAt: null, needsReconnect: false, ...status,
    },
  }
}

/** The accounts the turn reads: unreadable is the fallback; Shopify present but not connected, two ways. */
const ACCOUNTS: Readonly<Record<string, HubResult<AccountSummary[]>>> = {
  unreadable: { ok: false, error: { code: 'upstream_unavailable', message: 'hub down' } },
  none: { ok: true, value: [] },
  shopify: { ok: true, value: [account('shopify:store')] },
  'shopify-disconnected': { ok: true, value: [account('shopify:store', { state: 'disconnected' })] },
  'shopify-paused': { ok: true, value: [account('shopify:store', { paused: true })] },
  slack: { ok: true, value: [account('mcp:teamslack')] },
  both: { ok: true, value: [account('shopify:store'), account('mcp:teamslack')] },
}

/** The operations enabled for the brand, written out: every compiled one (never `mcp.tool.call`: enabledOperations). */
const OPERATIONS: Readonly<Record<string, readonly WriteOperationKey[]>> = {
  none: [],
  all: ['shopify.order.tag_add', 'slack.channel.post', 'shopify.order.tag_remove', 'shopify.draft_order.create',
    'shopify.inventory.restock', 'shopify.inventory.reduce', 'shopify.refund.create',
    'shopify.product.stop_overselling', 'shopify.product.allow_overselling', 'shopify.product.pause_selling', 'shopify.product.resume_selling', 'shopify.order.hold', 'shopify.order.release_hold', 'shopify.order.cancel', 'shopify.discount.create', 'shopify.discount.end',
    'shopify.product.change_prices', 'shopify.product.edit_text', 'shopify.collection.add_products', 'shopify.collection.remove_products',
    'shopify.return.approve', 'shopify.return.decline', 'shopify.return.process', 'shopify.fulfillment.create', 'shopify.fulfillment.update_tracking'],
  'slack-only': ['slack.channel.post'],
}

/** No connection, and one live trusted connection with a read and a write tool the agent can use. */
const CONNECTIONS: Readonly<Record<string, readonly PromptConnection[]>> = {
  none: [],
  'one-with-write': [{ slug: 'helpdesk', name: 'Helpdesk', about: 'Tickets from the support desk', trusted: true, reads: 2, writes: 1 }],
}

const CHANNELS: Readonly<Record<string, readonly string[]>> = { none: [], one: ['ops'] }

/** v1 opens every built and fallback prompt: written once at the top, and shown as a marker where each prompt starts with it. */
const V1 = '{{SYSTEM_PROMPT_V1}}'
const withMarker = (text: string): string => (text.startsWith(SYSTEM_PROMPT_V1) ? V1 + text.slice(SYSTEM_PROMPT_V1.length) : text)

async function renderPrompts(): Promise<string> {
  const out = [
    `SYSTEM_PROMPT_VERSION: ${SYSTEM_PROMPT_VERSION}`,
    '',
    `=== ${V1} ===`,
    SYSTEM_PROMPT_V1,
    '',
    '=== SYSTEM_PROMPT_V2 ===',
    withMarker(SYSTEM_PROMPT_V2),
  ]
  for (const [a, accounts] of Object.entries(ACCOUNTS)) {
    for (const [o, ops] of Object.entries(OPERATIONS)) {
      for (const [c, conns] of Object.entries(CONNECTIONS)) {
        for (const [ch, channels] of Object.entries(CHANNELS)) {
          const deps: TurnPromptDeps = {
            gateway: { listAccounts: async () => accounts },
            delivery: true,
            channels: async () => channels,
            operations: async () => ops,
            connections: async () => ({ list: conns, dropped: 0 }),
          }
          const p = await turnSystemPrompt(deps, 't_freeze')
          out.push(
            '',
            `=== accounts=${a} operations=${o} connections=${c} channels=${ch} ===`,
            `version: ${p.version}; apps: ${JSON.stringify(p.apps)}; actions: ${p.actions}`,
            withMarker(p.text),
          )
        }
      }
    }
  }
  return `${out.join('\n')}\n`
}

function renderRoutines(): string {
  const format = outputFormatOf('morning_check')
  if (format === undefined) throw new Error('morning_check has no output format')
  return [
    '=== routinePrompt (system, morning-check) ===',
    routinePrompt({ origin: 'system', kind: 'morning_check', instruction: '', prompt_ref: 'morning-check' }),
    '',
    '=== systemDescription (morning-check) ===',
    systemDescription('morning-check'),
    '',
    '=== outputFormatOf (morning_check) ===',
    JSON.stringify(format, null, 2),
    '',
  ].join('\n')
}

describe('the prompt freeze (M7-0b)', () => {
  afterEach(() => vi.restoreAllMocks())

  it('every turn prompt in the matrix is byte for byte the golden', async () => {
    // The unreadable accounts are logged loud on that path: quiet here, the text is what's checked.
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await renderPrompts()).toBe(golden('prompts.golden.txt'))
  })

  it('the morning-check routine prompt, description and output format are byte for byte the golden', async () => {
    expect(renderRoutines()).toBe(golden('routines.golden.txt'))
  })
})
