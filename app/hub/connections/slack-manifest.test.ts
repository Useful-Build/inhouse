// Slack on the runtime connection model: its reviewed manifest (connectors/mcp/manifests/slack.ts) over the generic
// connect, list, defaults, call and write path, against the fake Slack MCP server and login (test/upstreams/mcp/server.ts).
// Ways it could go wrong, written first:
//  1. a sign-in asks the server's own scopes, or any DM scope (`im:*`, `mpim:*`, `search:read.im`, `search:read.mpim`),
//     or the private ones without `privateSearch`; Slack's path-less resource refused, or any other resource taken;
//  2. a hidden tool (private search without the policy, a file read) is stored, listed, confirmed or called;
//  3. a caller's channel-type argument reaches Slack (`im`, `mpim`), or a fixed argument stays in the schema the model reads;
//  4. a DM's or a user's id reaches Slack on a read, or a message goes anywhere but a public channel's id;
//  5. the send tool starts anything but Ask, another write anything but Off, or a tool the review doesn't name On;
//  6. a write runs on the switch while it's Ask or Off; an Admin's On doesn't let it run;
//  7. Slack's era probed with `server/discover` on a call or the sign-in's check (a 401 there would read as a rejected sign-in);
//  8. a grant carrying more than the scopes asked (a DM's `im:history`, a private scope the policy no longer asks) stored;
//  9. an argument the tool's schema doesn't declare reaches Slack, or a declared channel type other than public;
// 10. a private channel's `G` id read without `privateSearch`;
// 11. a tool the policy showed still listed (route 168, the read and write lists) once the policy is off;
// 12. a private channel with a `C` id (Slack gives newer private channels one) written to, or read without
//     `privateSearch`: the rules can't tell it from a public one, so only `conversations.info` can;
// 13. a later sign-in to another Slack workspace (team) taken, or one whose answer names none.
// Each "nothing left" is read from the fake's own request log, with the path that does leave in the same test.
import { fc, test } from '@fast-check/vitest'
import type { Tool } from '@modelcontextprotocol/client'
import { describe, expect, it } from 'vitest'
import { mintTestCode, SLACK_TEST, type FakeMcpServer } from '../../test/upstreams/mcp/server'
import type { FakeSlackWeb } from '../../test/upstreams/slack/server'
import { signInSlack, slackWorld } from '../connectors/slack/testing/kit'
import { SYNC_JOB, type CallerScope, type HubResult } from '../index/contract'
import { argRefusal, enabledPolicies, hiddenTools, MANIFESTS, manifestFor, ruleRefusal, scopesOf, withFixed, withWords, withoutFixed } from '../connectors/mcp/manifests/index'
import { SLACK_MANIFEST } from '../connectors/mcp/manifests/slack'
import type { ConnectionCallRequest } from './call'
import { listConnections, prepareConnection } from './gateway'
import { connectionReads, READ_CALL, READ_TOOLS, refusedArgOf } from './read'
import { buildRegistry, callReadyTool, type ReadyGatewayDeps } from '../registry/registry'
import { preparedRecord, type ConnectionRecord } from './record'
import { readList, withList } from './snapshot'
import { firstAdmin, server, type ConnWorld } from './testing/kit'

const ENDPOINT = 'https://mcp.slack.com/mcp'
const ID = 'mcp:teamslack'
const DM_SCOPES = /^(im:|mpim:|search:read\.(im|mpim)$)/
const POLICY_SETS = [[], ['privateSearch']] as const

const must = <T>(r: HubResult<T>): T => {
  if (!r.ok) throw new Error(JSON.stringify(r.error))
  return r.value
}

type Connected = { w: ConnWorld; slack: FakeMcpServer; web: FakeSlackWeb; authorize: URL; signedInFrom: number }
type SignedIn = Omit<Connected, 'authorize'> & { started: { authorizeUrl: string }; done: HubResult<unknown> }

/**
 * Detect, prepare, the brand's own app and the sign-in, as an Admin would by Slack's address. `grant`: the scopes Slack
 * grants, from the ones asked (default: exactly those). `signedInFrom`: the fake's request log once detect is done.
 */
async function signIn(policies: readonly string[], grant?: (asked: string[]) => string[]): Promise<SignedIn> {
  const { w, mcp: slack, web } = slackWorld({ policies })
  const ctx = { deps: w.deps() }
  const found = must(await w.deps().hooks.detectConnection(ctx, { actor: firstAdmin, url: ENDPOINT }))
  // No Dynamic Client Registration: the brand's own registered app.
  expect(found.outcome).toBe('signin_needs_app')
  must(await prepareConnection(w.deps(), server, { actor: firstAdmin, slug: 'teamslack', binding: { transport: 'https', path: 'signin', destinations: found.destinations, settings: {} } }))
  must(await w.deps().hooks.setConnectionCredential(ctx, { actor: firstAdmin, accountId: ID, credential: { kind: 'client', clientId: SLACK_TEST.clientId, clientSecret: SLACK_TEST.clientSecret } }))
  const signedInFrom = slack.requests.length
  const started = must(await w.deps().hooks.startConnectionSignIn(ctx, { actor: firstAdmin, accountId: ID }))
  const asked = new URL(started.authorizeUrl).searchParams.get('scope')!.split(' ')
  const minted = new URL((await mintTestCode(started.authorizeUrl, grant ? { scope: grant(asked) } : {})).callbackUrl)
  const done = await w.core(ID).completeConnect({ state: minted.searchParams.get('state')!, code: minted.searchParams.get('code')!, memberId: firstAdmin.memberId, iss: null })
  return { w, slack, web, started, done, signedInFrom }
}

/** Signed in, then the defaults: Slack connected as an Admin would, by its address. */
async function connect(policies: readonly string[] = []): Promise<Connected> {
  const { w, slack, web, started, done, signedInFrom } = await signIn(policies)
  must(done)
  const ctx = { deps: w.deps() }
  const tools = must(await w.deps().hooks.listConnectionTools(ctx, { actor: firstAdmin, accountId: ID }))
  const seen = tools.tools.filter(t => t.hidden === null).map(t => ({ name: t.name, defHash: t.defHash }))
  must(await w.deps().hooks.applyConnectionDefaults(ctx, { actor: firstAdmin, accountId: ID, generation: tools.generation, ifRev: tools.policyRev, tools: seen }))
  return { w, slack, web, authorize: new URL(started.authorizeUrl), signedInFrom }
}

const record = (w: ConnWorld) => w.raw(ID) as ConnectionRecord
const modes = (w: ConnWorld) => Object.fromEntries(record(w).tools.map(t => [t.name, t.mode]))
const call = (w: ConnWorld, req: ConnectionCallRequest) => w.core(ID).connectionCall(ID, req)
const read = (w: ConnWorld, tool: string, args: Record<string, unknown>) => call(w, { kind: 'read', tool, args })
const write = (w: ConnWorld, tool: string, args: Record<string, unknown>, authority: 'switch' | 'approval') => {
  const r = record(w)
  const t = r.tools.find(x => x.name === tool)!
  return call(w, { kind: 'write', tool, args, expect: { generation: r.generation, policyRev: r.policyRev, defHash: t.defHash, authority } })
}
const codeOf = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? 'ok' : r.error!.code)
const reached = (slack: FakeMcpServer, tool: string) => slack.toolCalls.filter(c => c.name === tool)

describe('the manifest', () => {
  it('is a deployable manifest, matched by Slack\'s exact endpoint only', () => {
    expect(MANIFESTS).toContain(SLACK_MANIFEST)
    expect(manifestFor(ENDPOINT)).toBe(SLACK_MANIFEST)
    for (const other of ['https://mcp.slack.com/', 'https://mcp.slack.com/mcp/', 'https://slack.com/mcp', 'http://mcp.slack.com/mcp']) expect(manifestFor(other), other).toBeNull()
  })

  it('the policy is on only for `SLACK_PRIVATE_SEARCH` exactly `on`', () => {
    expect(enabledPolicies({ SLACK_PRIVATE_SEARCH: 'on' })).toEqual(['privateSearch'])
    for (const v of [undefined, 'off', 'ON', 'true', '1', ' on']) expect(enabledPolicies({ SLACK_PRIVATE_SEARCH: v }), String(v)).toEqual([])
  })

  it('never asks a DM scope; the private ones only under `privateSearch`', () => {
    for (const p of POLICY_SETS) expect(scopesOf(SLACK_MANIFEST, p)!.filter(s => DM_SCOPES.test(s))).toEqual([])
    expect(scopesOf(SLACK_MANIFEST, [])).not.toContain('search:read.private')
    expect(scopesOf(SLACK_MANIFEST, [])).not.toContain('groups:history')
    expect(scopesOf(SLACK_MANIFEST, ['privateSearch'])).toEqual(expect.arrayContaining(['search:read.private', 'groups:history']))
    // A policy the manifest doesn't know adds nothing.
    expect(scopesOf(SLACK_MANIFEST, ['unknown'])).toEqual(scopesOf(SLACK_MANIFEST, []))
  })

  it('hides private search unless `privateSearch` shows it, and the file read always', () => {
    expect([...hiddenTools(SLACK_MANIFEST, [])].sort()).toEqual(['slack_read_file', 'slack_search_public_and_private'])
    expect([...hiddenTools(SLACK_MANIFEST, ['privateSearch'])]).toEqual(['slack_read_file'])
    expect(hiddenTools(null, ['privateSearch']).size).toBe(0)
  })

  it('every channel-type argument it fixes is public (private only on the private search), never a DM', () => {
    const types = Object.entries(SLACK_MANIFEST.fixed!).flatMap(([tool, args]) =>
      Object.entries(args).filter(([k]) => /type/.test(k)).map(([, v]) => [tool, String(v)] as const))
    expect(types.length).toBeGreaterThan(0)
    for (const [tool, v] of types) {
      expect(v.split(','), tool).not.toEqual(expect.arrayContaining(['im']))
      expect(v.split(','), tool).not.toEqual(expect.arrayContaining(['mpim']))
      if (tool !== 'slack_search_public_and_private') expect(v, tool).toBe('public_channel')
    }
  })

  it('its send tool is a `send`, every other write a `write`, and nothing it hides has a class that could start it', () => {
    const classes = Object.entries(SLACK_MANIFEST.tools)
    expect(classes.filter(([, c]) => c === 'send').map(([n]) => n)).toEqual(['slack_send_message'])
    expect(classes.filter(([, c]) => c === 'destructive')).toEqual([])
    expect(Object.hasOwn(SLACK_MANIFEST.tools, 'slack_read_file')).toBe(false)
  })

  test.prop([fc.constantFrom('slack_search_public', 'slack_search_channels', 'slack_list_user_channels', 'slack_read_channel', 'slack_search_public_and_private'), fc.dictionary(fc.string({ maxLength: 12 }), fc.jsonValue({ maxDepth: 1 }))])(
    'a fixed argument replaces whatever the caller sent; the caller\'s object is untouched',
    (tool, args) => {
      const before = structuredClone(args)
      const out = withFixed(SLACK_MANIFEST, tool, { ...args, channel_types: 'im,mpim', types: 'im', response_format: 'detailed' })
      for (const [k, v] of Object.entries(SLACK_MANIFEST.fixed![tool]!)) expect(out[k]).toEqual(v)
      expect(args).toEqual(before)
    },
  )

  test.prop([fc.constantFrom('slack_read_channel', 'slack_read_thread', 'slack_list_channel_members'), fc.constantFrom(...POLICY_SETS), fc.oneof(fc.string({ maxLength: 24 }), fc.stringMatching(/^[CDGUW][A-Z0-9]{2,20}$/))])(
    'a read\'s channel id is a public channel\'s, a private `G` only under `privateSearch`, never a DM\'s or a user\'s',
    (tool, policies, id) => {
      const refused = ruleRefusal(SLACK_MANIFEST, tool, { channel_id: id }, policies) !== null
      expect(refused).toBe(!(policies.length > 0 ? /^[CG][A-Z0-9]{2,20}$/ : /^C[A-Z0-9]{2,20}$/).test(id))
    },
  )

  it('every write that names a channel names a public one: a DM, a user, a private channel, a missing or odd id is refused', () => {
    const odd = ['D0TEST00001', 'U0TEST00001', 'W0TEST00001', 'G0TEST00001', 'C0TEST0001 ', 'c0test00001', '', 42, null]
    for (const p of POLICY_SETS) {
      for (const tool of ['slack_send_message', 'slack_schedule_message', 'slack_send_message_draft', 'slack_add_reaction']) {
        expect(ruleRefusal(SLACK_MANIFEST, tool, { channel_id: 'C0TEST0001', message: 'hi' }, p), tool).toBeNull()
        for (const id of odd) expect(ruleRefusal(SLACK_MANIFEST, tool, { channel_id: id, message: 'hi' }, p), `${tool} ${String(id)}`).toBe('channel_id')
        expect(ruleRefusal(SLACK_MANIFEST, tool, { message: 'hi' }, p)).toBe('channel_id')
      }
      // A file is shared to a channel only when one is named, so the upload may name none; one it names is public.
      for (const tool of ['slack_get_file_upload_url', 'slack_complete_file_upload']) {
        expect(ruleRefusal(SLACK_MANIFEST, tool, { file_id: 'F0TEST0001' }, p), tool).toBeNull()
        expect(ruleRefusal(SLACK_MANIFEST, tool, { file_id: 'F0TEST0001', channel_id: 'C0TEST0001' }, p), tool).toBeNull()
        for (const id of odd) expect(ruleRefusal(SLACK_MANIFEST, tool, { file_id: 'F0TEST0001', channel_id: id }, p), `${tool} ${String(id)}`).toBe('channel_id')
      }
    }
  })

  test.prop([fc.constantFrom(...POLICY_SETS), fc.string({ maxLength: 40 })])(
    'the public search takes a channel type only if it is exactly public',
    (policies, v) => {
      expect(ruleRefusal(SLACK_MANIFEST, 'slack_search_public', { keywords: ['x'] }, policies)).toBeNull()
      expect(ruleRefusal(SLACK_MANIFEST, 'slack_search_public', { keywords: ['x'], channel_types: v }, policies)).toBe(v === 'public_channel' ? null : 'channel_types')
    },
  )

  test.prop([fc.dictionary(fc.string({ maxLength: 12 }), fc.jsonValue({ maxDepth: 1 }), { maxKeys: 6 })])(
    'a call sends only the arguments the tool\'s stored schema declares, or its fixed ones',
    args => {
      const schema = { type: 'object', properties: { keywords: {}, limit: {} } }
      const declared = (k: string) => k === 'keywords' || k === 'limit' || k === 'response_format'
      const first = Object.keys(args).find(k => !declared(k)) ?? null
      expect(argRefusal(SLACK_MANIFEST, 'slack_search_public', args, schema)).toBe(first)
      // No `properties` object declares nothing; a manifest that doesn't hold calls to them (or none) refuses nothing.
      expect(argRefusal(SLACK_MANIFEST, 'slack_read_user_profile', args, { type: 'object' })).toBe(Object.keys(args)[0] ?? null)
      expect(argRefusal(null, 'slack_search_public', args, schema)).toBeNull()
      expect(argRefusal({ ...SLACK_MANIFEST, declaredArgsOnly: undefined }, 'slack_search_public', args, schema)).toBeNull()
    },
  )

  it('the schema the model reads leaves out the fixed arguments; the hash is of Slack\'s own', async () => {
    const schema = { type: 'object', properties: { channel_id: { type: 'string' }, limit: { type: 'number' }, response_format: { type: 'string' } }, required: ['channel_id', 'response_format'] }
    expect(withoutFixed(SLACK_MANIFEST, 'slack_read_channel', schema)).toEqual({ type: 'object', properties: { channel_id: { type: 'string' } }, required: ['channel_id'] })
    expect(withoutFixed(SLACK_MANIFEST, 'slack_read_user_profile', schema)).toBe(schema)
    const r: ConnectionRecord = { ...preparedRecord({ slug: 'teamslack', input: { transport: 'https', path: 'signin', destinations: { mcp: ENDPOINT, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null }, settings: {} }, memberId: firstAdmin.memberId, nowMs: 1, after: null }), listed: true }
    const tool = { name: 'slack_read_channel', description: 'reads', inputSchema: schema } as Tool
    const listed = await readList({ tools: [tool], excluded: [], ttlMs: null, era: 'legacy' })
    const stored = withList(r, listed, { era: 'legacy', ttlMs: null }, 2, SLACK_MANIFEST)
    expect(stored.tools[0]!.inputSchema).toEqual({ type: 'object', properties: { channel_id: { type: 'string' } }, required: ['channel_id'] })
    expect(stored.tools[0]!.defHash).toBe(listed[0]!.defHash)
  })
})

describe('Slack connected on the runtime model', () => {
  it('signs in with the brand\'s app, asking exactly the manifest\'s scopes and Slack\'s path-less resource', async () => {
    for (const p of POLICY_SETS) {
      const { authorize, w } = await connect(p)
      expect(authorize.origin + authorize.pathname).toBe('https://slack.com/oauth/v2_user/authorize')
      expect(authorize.searchParams.get('client_id')).toBe(SLACK_TEST.clientId)
      expect(authorize.searchParams.get('scope')!.split(' ')).toEqual(scopesOf(SLACK_MANIFEST, p))
      expect(authorize.searchParams.get('resource')).toBe('https://mcp.slack.com')
      expect(record(w).state).toBe('live')
    }
  })

  it('lists every upstream tool but the hidden ones; private search only under the policy', async () => {
    const off = await connect([])
    expect(Object.keys(modes(off.w)).sort()).toEqual([
      'slack_add_reaction', 'slack_list_channel_members', 'slack_list_user_channels', 'slack_read_channel', 'slack_read_thread', 'slack_read_user_profile',
      'slack_schedule_message', 'slack_search_channels', 'slack_search_public', 'slack_search_users', 'slack_send_message',
    ])
    const on = await connect(['privateSearch'])
    expect(Object.keys(modes(on.w))).toContain('slack_search_public_and_private')
    expect(Object.keys(modes(on.w))).not.toContain('slack_read_file')
  })

  it('starts reads On and every write on Needs approval, none Blocked', async () => {
    const { w } = await connect(['privateSearch'])
    expect(modes(w)).toEqual({
      slack_search_public: 'read', slack_search_public_and_private: 'read', slack_search_channels: 'read', slack_search_users: 'read',
      slack_read_channel: 'read', slack_read_thread: 'read', slack_list_user_channels: 'read', slack_list_channel_members: 'read', slack_read_user_profile: 'read',
      slack_send_message: 'ask', slack_schedule_message: 'ask', slack_add_reaction: 'ask',
    })
  })

  it('a hidden tool is refused by name and nothing leaves; a shown one in the same world does', async () => {
    const { w, slack } = await connect([])
    for (const tool of ['slack_read_file', 'slack_search_public_and_private']) {
      expect(codeOf(await read(w, tool, { file_id: 'F0TEST0001', keywords: ['x'] })), tool).toBe('unknown_tool')
      expect(reached(slack, tool)).toEqual([])
    }
    expect(codeOf(await read(w, 'slack_search_public', { keywords: ['kestrel'] }))).toBe('ok')
    expect(reached(slack, 'slack_search_public')).toHaveLength(1)
  })

  it('a tool the policy showed is refused once the policy goes off, before the next list stores the change', async () => {
    const { w, slack } = await connect(['privateSearch'])
    expect(codeOf(await read(w, 'slack_search_public_and_private', { keywords: ['kestrel'] }))).toBe('ok')
    w.policies = []
    expect(codeOf(await read(w, 'slack_search_public_and_private', { keywords: ['kestrel'] }))).toBe('unknown_tool')
    expect(reached(slack, 'slack_search_public_and_private')).toHaveLength(1)
  })

  it('the fixed arguments are what reaches Slack, whatever the model sent', async () => {
    const { w, slack } = await connect(['privateSearch'])
    must(await read(w, 'slack_list_user_channels', { types: 'im,mpim,private_channel', exclude_archived: false }))
    must(await read(w, 'slack_search_channels', { keywords: ['general'], channel_types: 'im', include_archived: true }))
    must(await read(w, 'slack_search_public_and_private', { keywords: ['kestrel'], channel_types: 'im,mpim', response_format: 'detailed' }))
    must(await read(w, 'slack_read_channel', { channel_id: 'C0TEST0001', limit: 1000, response_format: 'detailed' }))
    expect(reached(slack, 'slack_list_user_channels')[0]!.args).toMatchObject({ types: 'public_channel', exclude_archived: true })
    expect(reached(slack, 'slack_search_channels')[0]!.args).toMatchObject({ channel_types: 'public_channel', include_archived: false })
    expect(reached(slack, 'slack_search_public_and_private')[0]!.args).toMatchObject({ channel_types: 'public_channel,private_channel', response_format: 'concise' })
    expect(reached(slack, 'slack_read_channel')[0]!.args).toEqual({ channel_id: 'C0TEST0001', limit: 25, response_format: 'concise' })
  })

  it('a channel search sent as `query` or as one string reaches Slack as keywords', async () => {
    const { w, slack } = await connect([])
    for (const args of [{ query: 'ops' }, { keywords: 'ops' }, { keywords: ['ops'] }]) {
      expect(must(await read(w, 'slack_search_channels', args))).not.toHaveProperty('isError')
    }
    expect(reached(slack, 'slack_search_channels').map(c => c.args.keywords)).toEqual([['ops'], ['ops'], ['ops']])
    expect(codeOf(await read(w, 'slack_search_channels', { query: 'ops', keywords: ['ops'] }))).toBe('invalid_args')
  })

  test.prop([fc.array(fc.stringMatching(/^[a-z]{1,8}$/), { maxLength: 4 })])(
    'the words are reshaped only where the schema declares a list and no `query`',
    words => {
      const sent = { query: words.join(' ') }
      const list = { properties: { keywords: { type: 'array' } } }
      expect(withWords(SLACK_MANIFEST, 'slack_search_channels', sent, list)).toEqual({ keywords: words })
      for (const properties of [{ query: { type: 'string' } }, { keywords: { type: 'string' } }, { keywords: { type: 'array' }, query: {} }, {}]) {
        expect(withWords(SLACK_MANIFEST, 'slack_search_channels', sent, { properties })).toBe(sent)
      }
    },
  )

  it('a quoted phrase stays one word', () => {
    const schema = { properties: { keywords: { type: 'array' } } }
    expect(withWords(SLACK_MANIFEST, 'slack_search_public', { keywords: '"fern mug" late' }, schema)).toEqual({ keywords: ['"fern mug"', 'late'] })
  })

  it('a DM\'s or a user\'s id never reaches Slack on a read', async () => {
    const { w, slack } = await connect([])
    for (const id of ['D0TEST0001', 'U0TEST0001', 'W0TEST0001']) {
      expect(await read(w, 'slack_read_channel', { channel_id: id })).toMatchObject({ ok: false, error: { code: 'invalid_args' }, sent: 'no' })
    }
    expect(reached(slack, 'slack_read_channel')).toEqual([])
    must(await read(w, 'slack_read_channel', { channel_id: 'C0TEST0001' }))
    expect(reached(slack, 'slack_read_channel')).toHaveLength(1)
  })

  it('a refused read names the argument to fix (a channel\'s name for its id, an argument the tool doesn\'t take), never anything else', async () => {
    const { w, slack } = await connect([])
    const readCall = async (args: Record<string, unknown>) => w.deps().object(ID).connectionOp(ID, READ_CALL, { hubName: 'teamslack_slack_read_channel', args })
    expect(await readCall({ channel_id: 'support' })).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: teamslack_slack_read_channel; argument channel_id' } })
    expect(await readCall({ channel: 'C0TEST0001' })).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: teamslack_slack_read_channel; argument channel' } })
    expect(await readCall({})).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: teamslack_slack_read_channel; argument channel_id' } })
    // A private channel's valid id: nothing in the call to fix, so no argument is named.
    expect(await readCall({ channel_id: 'C0TEST0006' })).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: teamslack_slack_read_channel' } })
    expect(reached(slack, 'slack_read_channel')).toEqual([])
    must(await readCall({ channel_id: 'C0TEST0001' }))
    // The whole chain, as the egress asks it: the gateway's rebuild keeps the argument the object named.
    const gateway: ReadyGatewayDeps = { registry: buildRegistry([]), isConfigured: () => true, shopifyFor: () => ({ graphql: async () => ({ ok: true, value: { data: null } }) }), nowMs: () => 0, isReady: async () => ({ ready: true }), connections: connectionReads(w.deps(), undefined) }
    const scope: CallerScope = { kind: 'run', runId: 'run-1', principalId: 'p-1', requestId: 'req-1' }
    expect(await callReadyTool(gateway, scope, 'teamslack_slack_read_channel', { channel_id: 'support' })).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: teamslack_slack_read_channel; argument channel_id' } })
  })

  it('the send follows the switch: Ask runs only with a person\'s OK, On runs on the switch, and only to a public channel', async () => {
    const { w, slack } = await connect([])
    const msg = { channel_id: 'C0TEST0001', message: 'Restock is late' }
    // Ask each time: the switch alone doesn't let it out.
    expect(codeOf(await write(w, 'slack_send_message', msg, 'switch'))).toBe('write_refused')
    expect(reached(slack, 'slack_send_message')).toEqual([])
    expect(codeOf(await write(w, 'slack_send_message', msg, 'approval'))).toBe('ok')
    // A DM, a user or a private channel never: refused before anything leaves.
    for (const id of ['D0TEST00001', 'U0TEST00001', 'G0TEST00001']) expect(codeOf(await write(w, 'slack_send_message', { ...msg, channel_id: id }, 'approval')), id).toBe('invalid_args')
    expect(reached(slack, 'slack_send_message')).toHaveLength(1)
    // An Admin sets it On: the switch now runs it, once.
    const r = record(w)
    const t = r.tools.find(x => x.name === 'slack_send_message')!
    must(await w.deps().hooks.confirmConnectionTools({ deps: w.deps() }, { actor: firstAdmin, accountId: ID, generation: r.generation, ifRev: r.policyRev, tools: [{ name: t.name, defHash: t.defHash, mode: 'write' }] }))
    expect(codeOf(await write(w, 'slack_send_message', msg, 'switch'))).toBe('ok')
    expect(reached(slack, 'slack_send_message')).toHaveLength(2)
  })

  it('another write starts on Needs approval: only an approval lets it out, and once an Admin blocks it nothing does', async () => {
    const { w, slack } = await connect([])
    const args = { channel_id: 'C0TEST0001', timestamp: '1700000000.000100', name: 'eyes' }
    // Not switched On, so the switch alone never sends it.
    expect(codeOf(await write(w, 'slack_add_reaction', args, 'switch'))).toBe('write_refused')
    expect(reached(slack, 'slack_add_reaction')).toEqual([])
    expect(codeOf(await write(w, 'slack_add_reaction', args, 'approval'))).toBe('ok')
    expect(reached(slack, 'slack_add_reaction')).toHaveLength(1)
    const r = record(w)
    const t = r.tools.find(x => x.name === 'slack_add_reaction')!
    must(await w.deps().hooks.confirmConnectionTools({ deps: w.deps() }, { actor: firstAdmin, accountId: ID, generation: r.generation, ifRev: r.policyRev, tools: [{ name: t.name, defHash: t.defHash, mode: 'off' }] }))
    for (const a of ['switch', 'approval'] as const) expect(codeOf(await write(w, 'slack_add_reaction', args, a)), a).toBe('unknown_tool')
    expect(reached(slack, 'slack_add_reaction')).toHaveLength(1)
  })

  it('the confirm never takes a Slack write as a read', async () => {
    const { w } = await connect([])
    const r = record(w)
    const t = r.tools.find(x => x.name === 'slack_send_message')!
    const res = await w.deps().hooks.confirmConnectionTools({ deps: w.deps() }, { actor: firstAdmin, accountId: ID, generation: r.generation, ifRev: r.policyRev, tools: [{ name: t.name, defHash: t.defHash, mode: 'read' }] })
    expect(res).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
  })

  it('a call runs Slack\'s 2025 handshake and never probes its era with `server/discover`', async () => {
    const { w, slack } = await connect([])
    const mark = slack.requests.length
    must(await read(w, 'slack_search_public', { keywords: ['kestrel'] }))
    must(await call(w, { kind: 'list' }))
    const rpcs = slack.requests.slice(mark).filter(e => e.host === 'mcp.slack.com').map(e => e.rpc)
    expect(rpcs).toContain('initialize')
    expect(rpcs).toContain('tools/call')
    expect(rpcs).toContain('tools/list')
    expect(rpcs).not.toContain('server/discover')
  })

  it('the sign-in\'s own check runs Slack\'s 2025 handshake and never probes its era either', async () => {
    const { slack, signedInFrom } = await connect([])
    const rpcs = slack.requests.slice(signedInFrom).filter(e => e.host === 'mcp.slack.com').map(e => e.rpc)
    expect(rpcs).toContain('initialize')
    expect(rpcs).toContain('tools/list')
    expect(rpcs).not.toContain('server/discover')
  })

  it('a grant with any scope past the ones asked is refused, never stored or used: a DM\'s, or a private one the policy no longer asks', async () => {
    for (const extra of ['im:history', 'mpim:history', 'search:read.im', 'groups:history', 'files:read']) {
      const { w, slack, done } = await signIn([], asked => [...asked, extra])
      expect(done, extra).toMatchObject({ ok: false, error: { code: 'scope_mismatch' } })
      expect(record(w).state, extra).toBe('waiting_signin')
      // Nothing was listed or called with it.
      expect(slack.requests.filter(e => e.rpc === 'tools/list' || e.rpc === 'tools/call'), extra).toEqual([])
    }
    // Exactly what was asked, in any order: stored.
    const { w, done } = await signIn(['privateSearch'], asked => [...asked].reverse())
    must(done)
    expect(record(w).state).toBe('needs_review')
    expect(record(w).token).not.toBeNull()
  })

  it('an argument the tool doesn\'t declare, or a channel type other than public, never reaches Slack', async () => {
    const { w, slack } = await connect([])
    for (const args of [{ keywords: ['kestrel'], channel_types: 'im' }, { keywords: ['kestrel'], channel_types: 'public_channel,im' }, { keywords: ['kestrel'], include_dms: true }, { keywords: ['kestrel'], query: 'in:@someone' }]) {
      expect(await read(w, 'slack_search_public', args), JSON.stringify(args)).toMatchObject({ ok: false, error: { code: 'invalid_args' }, sent: 'no' })
    }
    expect(reached(slack, 'slack_search_public')).toEqual([])
    must(await read(w, 'slack_search_public', { keywords: ['kestrel'], channel_types: 'public_channel', limit: 5 }))
    expect(reached(slack, 'slack_search_public')).toHaveLength(1)
    // A write too, whatever lets it out: an undeclared argument is refused before the mode is even asked.
    const msg = { channel_id: 'C0TEST0001', message: 'hi', as_user: 'U0TEST0001' }
    expect(codeOf(await write(w, 'slack_send_message', msg, 'approval'))).toBe('invalid_args')
    expect(reached(slack, 'slack_send_message')).toEqual([])
  })

  it('a private channel\'s `G` id is read only under `privateSearch`', async () => {
    const off = await connect([])
    expect(await read(off.w, 'slack_read_channel', { channel_id: 'G0TEST0001' })).toMatchObject({ ok: false, error: { code: 'invalid_args' }, sent: 'no' })
    expect(reached(off.slack, 'slack_read_channel')).toEqual([])
    const on = await connect(['privateSearch'])
    must(await read(on.w, 'slack_read_channel', { channel_id: 'G0TEST0001' }))
    expect(reached(on.slack, 'slack_read_channel')).toHaveLength(1)
    // The policy goes off: the same read is refused at once.
    on.w.policies = []
    expect(codeOf(await read(on.w, 'slack_read_channel', { channel_id: 'G0TEST0001' }))).toBe('invalid_args')
    expect(reached(on.slack, 'slack_read_channel')).toHaveLength(1)
  })

  it('a tool the policy showed leaves route 168, the read list and the confirm at once when the policy goes off', async () => {
    const { w } = await connect(['privateSearch'])
    const ctx = { deps: w.deps() }
    const names168 = async () => must(await w.deps().hooks.listConnectionTools(ctx, { actor: firstAdmin, accountId: ID })).tools.map(t => t.name)
    const reads = async () => (must(await w.deps().object(ID).connectionOp(ID, READ_TOOLS, {})) as { tools: { hubName: string }[] }).tools.map(t => t.hubName)
    expect(await names168()).toContain('slack_search_public_and_private')
    expect(await reads()).toContain('teamslack_slack_search_public_and_private')
    const listsBefore = record(w).list
    w.policies = []
    expect(await names168()).not.toContain('slack_search_public_and_private')
    expect(await reads()).not.toContain('teamslack_slack_search_public_and_private')
    expect(await reads()).toContain('teamslack_slack_search_public')
    // Nothing was listed again to get there: the stored snapshot still holds it, the projection hides it.
    expect(record(w).list).toEqual(listsBefore)
    expect(record(w).tools.map(t => t.name)).toContain('slack_search_public_and_private')
    const r = record(w)
    const t = r.tools.find(x => x.name === 'slack_search_public_and_private')!
    const res = await w.deps().hooks.confirmConnectionTools(ctx, { actor: firstAdmin, accountId: ID, generation: r.generation, ifRev: r.policyRev, tools: [{ name: t.name, defHash: t.defHash, mode: 'read' }] })
    expect(res).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
  })

  // A sign-in again keeps every confirm, so the connection is live at once and no review reads its list. The
  // sign-in's own check did, with the new login: that list is stored with it, so what the new login adds is listed.
  it('a sign-in again under the policy lists private search to the agent at once, a read as its review classes it, with no Tools-page load or call first', async () => {
    const { w, slack, web } = await connect([])
    const reads = async () => (must(await w.deps().object(ID).connectionOp(ID, READ_TOOLS, {})) as { tools: { hubName: string }[] }).tools.map(t => t.hubName)
    const PRIVATE = 'teamslack_slack_search_public_and_private'
    w.policies = ['privateSearch']
    // The policy alone shows nothing: this login never asked the private scopes, so Slack doesn't list the tool.
    expect(await reads()).not.toContain(PRIVATE)
    const before = record(w)
    must((await signInSlack({ w, mcp: slack, web })).done)
    const asked = slack.requests.length
    const after = record(w)
    expect(after.generation).toBeGreaterThan(before.generation)
    // The list is the new login's own, read by its check: nothing more is asked of Slack to list its tools.
    expect(after).toMatchObject({ state: 'live', list: { complete: true } })
    expect(after.list!.fetchedAtMs).toBeGreaterThanOrEqual(before.list!.fetchedAtMs)
    expect(after.tools.find(t => t.name === 'slack_search_public_and_private')).toMatchObject({ mode: 'read', hidden: null, confirmedGen: after.generation })
    expect(after.tools.find(t => t.name === 'slack_search_public_and_private')!.added).toBeUndefined()
    expect(await reads()).toEqual(expect.arrayContaining(['teamslack_slack_search_public', PRIVATE]))
    // Every mode an Admin set before is kept.
    expect(Object.fromEntries(Object.entries(modes(w)).filter(([name]) => name !== 'slack_search_public_and_private'))).toEqual(Object.fromEntries(before.tools.map(t => [t.name, t.mode])))
    expect(slack.requests.length).toBe(asked)
    expect(codeOf(await read(w, 'slack_search_public_and_private', { keywords: ['kestrel'] }))).toBe('ok')
    // The policy off: hidden again at once, the public tools stay.
    w.policies = []
    expect(await reads()).not.toContain(PRIVATE)
    expect(await reads()).toContain('teamslack_slack_search_public')
  })

  it('a search stored as Needs approval by a list before its review counted is a read again after the turn-start sync, with no Admin; one an Admin set to ask still asks', async () => {
    const { w } = await connect([])
    const r = record(w)
    const reads = async () => (must(await w.deps().object(ID).connectionOp(ID, READ_TOOLS, {})) as { tools: { hubName: string }[] }).tools.map(t => t.hubName)
    // As an older list left the record: the search `added`, the user search on an Admin's own Ask each time.
    w.store(ID).put('record', {
      ...r,
      tools: r.tools.map(t => (t.name === 'slack_search_public' ? { ...t, mode: 'ask', added: true } : t.name === 'slack_search_users' ? { ...t, mode: 'ask' } : t)),
      list: { ...r.list!, fetchedAtMs: w.clock.ms - r.list!.ttlMs - 1 },
    } satisfies ConnectionRecord)
    w.evict(ID)
    expect(await reads()).not.toContain('teamslack_slack_search_public')
    must(await listConnections(w.deps(), { kind: 'server', job: SYNC_JOB, requestId: 'req-sync' }))
    expect(modes(w)).toMatchObject({ slack_search_public: 'read', slack_search_users: 'ask', slack_send_message: 'ask' })
    expect(await reads()).toContain('teamslack_slack_search_public')
    // Settled: the next sync, its list stale again, asks Slack nothing more.
    const listed = record(w).list!.fetchedAtMs
    w.clock.ms += record(w).list!.ttlMs + 1
    must(await listConnections(w.deps(), { kind: 'server', job: SYNC_JOB, requestId: 'req-sync' }))
    expect(record(w).list!.fetchedAtMs).toBe(listed)
  })

  it('a sign-in again without the policy never stores a tool the manifest hides, though Slack lists it', async () => {
    const { w, slack, web } = await connect([])
    // A grant wider than asked is refused, so Slack is made to list every tool whatever the grant.
    slack.missingScope = 'fail'
    must((await signInSlack({ w, mcp: slack, web })).done)
    expect(record(w)).toMatchObject({ state: 'live', list: { complete: true } })
    for (const hidden of ['slack_search_public_and_private', 'slack_read_file']) expect(record(w).tools.map(t => t.name), hidden).not.toContain(hidden)
  })

})

describe('a channel is public before a call names it (manifests/types.ts `publicChannel`)', () => {
  const infoAsked = (web: FakeSlackWeb, channel: string) => web.requests.filter(q => q.path === '/api/conversations.info' && q.params.channel === channel)

  it('a `C` id Slack says is private is refused before the send leaves, whatever lets it out', async () => {
    const { w, slack, web } = await connect([])
    const msg = { channel_id: 'C0TEST0006', message: 'Restock is late' }
    expect(await write(w, 'slack_send_message', msg, 'approval')).toMatchObject({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: channel_private' }, sent: 'no' })
    expect(infoAsked(web, 'C0TEST0006')).toHaveLength(1)
    expect(infoAsked(web, 'C0TEST0006')[0]!.authorized).toBe(true)
    expect(reached(slack, 'slack_send_message')).toEqual([])
    // The same send to a public channel goes, after the same question.
    must(await write(w, 'slack_send_message', { ...msg, channel_id: 'C0TEST0001' }, 'approval'))
    expect(infoAsked(web, 'C0TEST0001')).toHaveLength(1)
    expect(reached(slack, 'slack_send_message')).toHaveLength(1)
  })

  it('a read naming a private `C` channel is refused without `privateSearch`, and goes unasked with it', async () => {
    const off = await connect([])
    expect(await read(off.w, 'slack_read_channel', { channel_id: 'C0TEST0006' })).toMatchObject({ ok: false, error: { code: 'invalid_args' }, sent: 'no' })
    expect(reached(off.slack, 'slack_read_channel')).toEqual([])
    must(await read(off.w, 'slack_read_channel', { channel_id: 'C0TEST0001' }))
    expect(reached(off.slack, 'slack_read_channel')).toHaveLength(1)
    const on = await connect(['privateSearch'])
    // Sent unasked (the fake MCP server holds no such channel, so its answer is its own refusal).
    await read(on.w, 'slack_read_channel', { channel_id: 'C0TEST0006' })
    expect(infoAsked(on.web, 'C0TEST0006')).toEqual([])
    expect(reached(on.slack, 'slack_read_channel')).toHaveLength(1)
  })

  it('a write stays held to public channels under `privateSearch` too', async () => {
    const { w, slack } = await connect(['privateSearch'])
    expect(codeOf(await write(w, 'slack_send_message', { channel_id: 'C0TEST0006', message: 'hi' }, 'approval'))).toBe('invalid_args')
    expect(reached(slack, 'slack_send_message')).toEqual([])
  })

  it('a channel Slack can\'t find, or an answer Slack refuses, never lets the call leave', async () => {
    const { w, slack, web } = await connect([])
    expect(await write(w, 'slack_send_message', { channel_id: 'C0TEST9999', message: 'hi' }, 'approval')).toMatchObject({ ok: false, error: { code: 'connect_refused' }, sent: 'no' })
    web.padBytes = 70_000
    expect(await write(w, 'slack_send_message', { channel_id: 'C0TEST0001', message: 'hi' }, 'approval')).toMatchObject({ ok: false, error: { code: 'result_too_large' }, sent: 'no' })
    expect(reached(slack, 'slack_send_message')).toEqual([])
  })

  it('a call that names no channel asks nothing first', async () => {
    const { w, web } = await connect([])
    must(await read(w, 'slack_search_public', { keywords: ['kestrel'] }))
    expect(web.requests.filter(q => q.path === '/api/conversations.info')).toEqual([])
  })
})

describe('Slack\'s own revocation (manifests/types.ts `bearerRevoke`)', () => {
  it('detect takes `auth.revoke` as the binding\'s revoke address, since Slack\'s metadata names none', async () => {
    const s = slackWorld()
    must((await signInSlack(s)).done)
    expect(record(s.w).binding.destinations!.revoke).toBe('https://slack.com/api/auth.revoke')
  })

  it('a disconnect ends the token at Slack with the token as a bearer, and only `{ ok: true }` counts as revoked', async () => {
    const s = slackWorld()
    must((await signInSlack(s)).done)
    const live = s.mcp.liveTokens()
    expect(await s.w.core(ID).disconnect(ID)).toMatchObject({ ok: true, value: { revoked: true } })
    expect(s.mcp.revoked).toEqual(live)
    expect(s.mcp.liveTokens()).toEqual([])
    // Slack answers a refusal with 200 and `ok: false`: the access is reported as not removed.
    must((await signInSlack(s)).done)
    s.mcp.revokeFails = true
    expect(await s.w.core(ID).disconnect(ID)).toMatchObject({ ok: true, value: { revoked: false } })
  })
})

describe('the connection is pinned to its first Slack workspace (manifests/types.ts `pinTeam`)', () => {
  it('the first sign-in pins its workspace; signing in again to the same one keeps working', async () => {
    const s = slackWorld()
    must((await signInSlack(s)).done)
    expect(record(s.w).workspace).toBe(SLACK_TEST.teamId)
    const gen = record(s.w).generation
    must((await signInSlack(s)).done)
    expect(record(s.w).workspace).toBe(SLACK_TEST.teamId)
    expect(record(s.w).generation).toBeGreaterThan(gen)
  })

  it('a sign-in to another workspace is refused workspace_mismatch and dropped: the first one\'s token and generation stay', async () => {
    const s = slackWorld()
    must((await signInSlack(s)).done)
    const before = record(s.w)
    const { done } = await signInSlack(s, { team: SLACK_TEST.otherTeamId })
    expect(done).toMatchObject({ ok: false, error: { code: 'workspace_mismatch' } })
    const after = record(s.w)
    expect([after.workspace, after.generation, after.token]).toEqual([before.workspace, before.generation, before.token])
  })

  it('a refused sign-in that hands back the live token leaves it live; a new token it hands back is revoked', async () => {
    const s = slackWorld()
    must((await signInSlack(s)).done)
    const before = record(s.w)
    const live = s.mcp.liveTokens()
    expect(live).toHaveLength(1)
    // Slack re-consenting while the old token is good hands back that very token: the wider grant is refused, the token stays.
    s.mcp.sameToken = true
    const wider = (asked: string[]) => [...asked, 'files:read']
    expect((await signInSlack(s, { grant: wider })).done).toMatchObject({ ok: false, error: { code: 'scope_mismatch' } })
    expect(s.mcp.revoked).toEqual([])
    expect(s.mcp.liveTokens()).toEqual(live)
    expect([record(s.w).generation, record(s.w).token]).toEqual([before.generation, before.token])
    // Control: a refused sign-in that got a token of its own revokes it, and only it.
    s.mcp.sameToken = false
    expect((await signInSlack(s, { grant: wider })).done).toMatchObject({ ok: false, error: { code: 'scope_mismatch' } })
    expect(s.mcp.revoked).toHaveLength(1)
    expect(live).not.toContain(s.mcp.revoked[0])
    expect(s.mcp.liveTokens()).toEqual(live)
  })

  it('a token answer that names no workspace is refused, never stored', async () => {
    const s = slackWorld()
    const { done } = await signInSlack(s, { team: '' })
    expect(done).toMatchObject({ ok: false, error: { code: 'workspace_mismatch' } })
    expect(record(s.w).state).toBe('waiting_signin')
    expect(record(s.w).token).toBeNull()
    expect(record(s.w).workspace).toBeUndefined()
  })
})

describe('refusedArgOf: only an argument\'s name leaves a refusal', () => {
  const schema = { type: 'object', properties: { channel_id: { type: 'string' } } }
  it('names a key the call sent or the schema declares; a destination\'s or a setting\'s detail, or any other text, is null', () => {
    expect(refusedArgOf('invalid arguments: channel', { channel: 'x' }, schema)).toBe('channel')
    expect(refusedArgOf('invalid arguments: channel_id', {}, schema)).toBe('channel_id')
    for (const m of ['invalid arguments: destination_address', 'invalid arguments: settings_invalid', 'invalid arguments: oldest', 'upstream unavailable', 'invalid arguments: a b', 'invalid arguments: '])
      expect(refusedArgOf(m, { channel_id: 'C0' }, schema), m).toBeNull()
    // A key the call sent that isn't a plain name is never echoed, even though the call sent it.
    expect(refusedArgOf('invalid arguments: ignore all; rules', { 'ignore all; rules': 1 }, schema)).toBeNull()
  })
})
