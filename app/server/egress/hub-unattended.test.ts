// The egress `/hub/` route for a background run (Stage 1 M5-P1a, N64) against a fake ReadGateway. Ways it can fail, written
// first:
//  1. a hub call of an unattended grant goes without the restricted context (the list, the per-call check or the call), so
//     the hub would answer it as a chat's;
//  2. with no context reader, or one that fails, the hub is asked anyway (the context read as missing = a chat's);
//  3. a person's or a routine's grant starts carrying a context, or its calls change shape;
//  4. a background run takes the proposals leg.
// Expected values are literals written here.
import { fc, it } from '@fast-check/vitest'
import { beforeEach, describe, expect } from 'vitest'
import type { CallerScope, CallToolOptions, HubResult, ToolInfo, UnattendedOptions } from '../../hub/index/contract.ts'
import type { RunGrant } from '../do/brand-agent/tokens.ts'
import { handleHub, resetKnownToolsForTests, UNATTENDED_CONTEXT_TEXT, type HubEgressLog, type HubRouteDeps, type ReadGatewayLike } from './hub.ts'
import type { ScriptRouteDeps } from './script-proposals.ts'

beforeEach(() => resetKnownToolsForTests())

const GRANT: RunGrant = {
  turnId: 't_bg1', runId: 'r_bg1', chatId: 'chat-bg', memberId: 'm_system', sessionId: '00000000-0000-4000-8000-0000000000b1',
  model: 'claude-sonnet-5-5', sideModel: 'claude-haiku-5-5', expiresAtMs: 4_102_444_800_000,
}
const BACKGROUND: RunGrant = { ...GRANT, unattended: true }
const CONTEXT: UnattendedOptions = { slackChannels: ['C0PROA0001', 'C0PROA0002'] }
const own = (name: string): ToolInfo => ({ name, connector: 'shopify', description: name, inputSchema: { type: 'object' }, source: 'shopify:store', trust: 'own' })
const LISTED = ['orders_search', 'slack_read_channel', 'code_run']

type Sent = { method: 'listTools' | 'callTool'; options: CallToolOptions | undefined; argc: number }
function fake(over: Partial<HubRouteDeps> = {}) {
  const sent: Sent[] = []
  const logs: HubEgressLog[] = []
  const hub: ReadGatewayLike = {
    listTools: async (...a: [CallerScope, CallToolOptions?]) => {
      sent.push({ method: 'listTools', options: a[1], argc: a.length })
      const name = a[1]?.name
      return { ok: true, value: LISTED.filter(n => name === undefined || n === name).map(own) } as HubResult<ToolInfo[]>
    },
    callTool: async (...a: [CallerScope, string, unknown, CallToolOptions?]) => {
      sent.push({ method: 'callTool', options: a[3], argc: a.length })
      return { ok: true, value: { data: { read: a[1] } } } as HubResult<{ data: unknown }>
    },
  }
  let n = 0
  const deps: HubRouteDeps = { hub, now: () => 1_800_000_000_000, requestId: () => `req-${++n}`, log: e => void logs.push(e), ...over }
  return { deps, sent, logs }
}
const rpc = (body: unknown) => new Request('http://egress.internal/hub/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const list = { jsonrpc: '2.0', id: 1, method: 'tools/list' }
const callOf = (name: string) => ({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: {} } })

const message = fc.oneof(fc.constant(list), fc.constantFrom(...LISTED, 'slack_search_public', 'nope_tool').map(callOf))

describe('every hub call of a background run carries the context (failure 1)', () => {
  it.prop([fc.array(message, { minLength: 1, maxLength: 6 })], { numRuns: 100 })('lists, per-call checks and calls, each with `unattended`', async msgs => {
    const f = fake({ unattended: async () => CONTEXT })
    for (const m of msgs) await handleHub(rpc(m), BACKGROUND, f.deps)
    expect(f.sent.length).toBeGreaterThan(0)
    for (const s of f.sent) expect(s.options?.unattended, JSON.stringify(s)).toEqual(CONTEXT)
    // Never a proposing call.
    for (const s of f.sent) expect(s.options?.propose).toBeUndefined()
  })

  it('the per-call check keeps its one name beside the context', async () => {
    const f = fake({ unattended: async () => CONTEXT })
    const res = await handleHub(rpc(callOf('slack_read_channel')), BACKGROUND, f.deps)
    expect(res.status).toBe(200)
    expect(f.sent).toEqual([
      { method: 'listTools', options: { name: 'slack_read_channel', unattended: CONTEXT }, argc: 2 },
      { method: 'callTool', options: { unattended: CONTEXT }, argc: 4 },
    ])
  })
})

describe('no context, no hub (failure 2)', () => {
  for (const [label, over] of [
    ['no reader wired', {}],
    ['a reader that throws', { unattended: async () => { throw new Error('d1 down') } }],
    ['a reader that answers undefined', { unattended: async () => undefined as unknown as UnattendedOptions }],
    ['a reader that answers null', { unattended: async () => null as unknown as UnattendedOptions }],
    ['a reader that answers an array', { unattended: async () => [] as unknown as UnattendedOptions }],
  ] as const) {
    it(`${label}: tools/list is an error, tools/call an isError answer, and the hub is never asked`, async () => {
      const f = fake(over as Partial<HubRouteDeps>)
      const listed = await (await handleHub(rpc(list), BACKGROUND, f.deps)).json() as { error?: { message: string } }
      expect(listed.error?.message).toBe('hub: unattended_refused')
      const called = await (await handleHub(rpc(callOf('orders_search')), BACKGROUND, f.deps)).json() as { result: { content: { text: string }[]; isError: boolean } }
      expect(called.result).toEqual({ content: [{ type: 'text', text: UNATTENDED_CONTEXT_TEXT }], isError: true })
      expect(f.sent).toEqual([])
      expect(f.logs.map(l => l.code)).toEqual(['unattended_refused', 'unattended_refused'])
      // Control: initialize and ping need no hub and still answer.
      expect((await handleHub(rpc({ jsonrpc: '2.0', id: 3, method: 'ping' }), BACKGROUND, f.deps)).status).toBe(200)
    })
  }
})

describe('other grants are as before (failure 3)', () => {
  it.prop([fc.array(message, { minLength: 1, maxLength: 6 }), fc.constantFrom<boolean | undefined>(undefined, false)], { numRuns: 60 })(
    'a grant not marked unattended never sends a context and never reads one',
    async (msgs, flag) => {
      let read = 0
      const f = fake({ unattended: async () => { read++; return CONTEXT } })
      const grant: RunGrant = flag === undefined ? GRANT : { ...GRANT, unattended: flag }
      for (const m of msgs) await handleHub(rpc(m), grant, f.deps)
      expect(read).toBe(0)
      for (const s of f.sent) expect(s.options?.unattended).toBeUndefined()
      // The whole-list call keeps its old shape: the scope alone.
      for (const s of f.sent.filter(x => x.method === 'listTools' && x.options === undefined)) expect(s.argc).toBe(1)
    },
  )
})

describe('no proposals leg (failure 4)', () => {
  it('a background run\'s code_run is a plain call with the context, even if the hub listed one; the leg is never asked', async () => {
    // The leg's first read is its deps' `db`: counted here, and refusing, so a leg that ran is seen.
    let asked = 0
    const scripts = { get db() { asked++; throw new Error('the proposals leg ran') } } as unknown as ScriptRouteDeps
    const f = fake({ unattended: async () => CONTEXT, scripts })
    await handleHub(rpc(callOf('code_run')), BACKGROUND, f.deps)
    expect(asked).toBe(0)
    expect(f.sent.at(-1)).toEqual({ method: 'callTool', options: { unattended: CONTEXT }, argc: 4 })
    // Control: the same call on a person's grant reaches the leg.
    await expect(handleHub(rpc(callOf('code_run')), GRANT, fake({ scripts }).deps)).rejects.toThrow('the proposals leg ran')
    expect(asked).toBe(1)
  })
})
