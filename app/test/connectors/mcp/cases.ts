// The nightly Slack checks, run only by the nightly (a trusted workflow on `main`'s code against the house
// deployment) and the orchestrator's live check through a secret card. Never in CI: no tool token is in CI.
//
// Slack has no separate test mode. The official route is a dedicated workspace and an internal app in it (the test workspace),
// which is what this runs against: https://docs.slack.dev/ai/slack-mcp-server/ (the hosted MCP server, user-token flow),
// https://docs.slack.dev/reference/methods/conversations.history (the read-back) and
// https://docs.slack.dev/reference/methods/auth.revoke. The case list below has eight items.
//
// Every case returns null when it holds, else a short reason with no workspace data in it (the runner prints it). Real ids
// come from the environment, never from the repo.
//
// Since open-tools T3b Slack is a connection by address (hub/connectors/mcp/manifests/slack.ts): the cases read the
// brand's Slack connection, which the hub names (`slackAccount`), and its tools by the names a run calls them
// (`<slug>_<tool>`). The reviewed tool list is the manifest's; the scopes and the pinned endpoints are written out here.
import { SLACK_MANIFEST } from '../../../hub/connectors/mcp/manifests/slack'
import type { Discovery, NightlyHub } from './client'

/** The scopes the house config asks (private search off), written out: never read back from the manifest, which is the code under test. */
export const EXPECTED_SCOPES = [
  'canvases:write', 'channels:history', 'channels:read', 'channels:write', 'chat:write', 'files:write', 'lists:write', 'reactions:write',
  'search:read.public', 'search:read.users', 'users:read',
] as const
/** Slack's sign-in endpoints and resource, written out (the docs the manifest cites, read 2026-12-08). */
export const PINNED = {
  resource: 'https://mcp.slack.com',
  authorization: 'https://slack.com/oauth/v2_user/authorize',
  token: 'https://slack.com/api/oauth.v2.user.access',
  revoke: 'https://slack.com/api/auth.revoke',
} as const
/** The seeded message the supplier-delay case finds (its text is fixed). One distinctive word is in it. */
export const SUPPLIER_WORD = 'supplier'
export const SUPPLIER_PHRASE = 'supplier delay'
/** The hub's display cap (hub/registry/registry.ts MAX_RESULT_BYTES: past it an answer is cut to fit). Written out, as the scopes are. */
export const RESULT_CAP_BYTES = 128 * 1024

export type NightlyCase = {
  name: string
  run: () => Promise<string | null>
  /** Needs the house deployment's Act stage and the notices channel. */
  houseOnly?: boolean
  /** Why the case doesn't apply in this run (printed as SKIP, never counted as ok). */
  skip?: string
}
export type NightlyEnv = { channelId: string; noticesChannelId: string; rotation: boolean }

const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length
const sorted = (a: readonly string[]) => [...a].sort()
const same = (a: readonly string[], b: readonly string[]) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b))

/** The read tools and a fixed, harmless argument each, against the seeded public channel. A tool without a row here fails loud (a new allowlisted tool needs its argument). */
export function readArguments(channelId: string): Record<string, unknown> {
  return {
    slack_search_public: { keywords: [SUPPLIER_WORD], limit: 5 },
    slack_search_channels: { keywords: ['general'], limit: 5 },
    slack_read_channel: { channel_id: channelId },
    slack_list_user_channels: { limit: 10 },
    slack_list_channel_members: { channel_id: channelId, limit: 10 },
    slack_read_user_profile: {},
  }
}

/** The manifest's reviewed tools by class, and the ones a run sees with private search off (not hidden, not a policy's). */
const reviewed = Object.entries(SLACK_MANIFEST.tools)
const READS = reviewed.filter(([, c]) => c === 'read').map(([n]) => n)
const WRITES = reviewed.filter(([, c]) => c !== 'read').map(([n]) => n)
const hiddenOff = new Set(SLACK_MANIFEST.hidden ?? [])
/** The reads the nightly calls once: those a run sees with private search off, less the one that needs a thread id. */
const needsThread = new Set(['slack_read_thread'])

export function slackCases(hub: NightlyHub, env: NightlyEnv): NightlyCase[] {
  /** The brand's Slack connection, as the hub names it; the cases fail on a missing one. */
  const slack = async () => {
    const id = await hub.slackAccount()
    if (!id.ok) return id
    return { ok: true as const, value: { accountId: id.value, prefix: `${id.value.slice('mcp:'.length)}_` } }
  }
  const account = async () => {
    const s = await slack()
    return s.ok ? hub.account(s.value.accountId) : s
  }
  return [
    {
      name: '1. the connection is active and its scopes equal the house set exactly',
      run: async () => {
        const a = await account()
        if (!a.ok) return `status: ${a.code}`
        if (a.value.state !== 'active') return `state is ${a.value.state}`
        return same(a.value.scopes, EXPECTED_SCOPES) ? null : `scopes: ${a.value.scopes.length} granted, not the expected set`
      },
    },
    {
      name: '2. drift: the live tools/list still holds every reviewed read, every reviewed write is still a write, new tools are reported',
      run: async () => {
        const s = await slack()
        if (!s.ok) return `slackAccount: ${s.code}`
        const live = await hub.liveTools(s.value.accountId)
        if (!live.ok) return `liveTools: ${live.code}`
        const byName = new Map(live.value.map(t => [t.name, t]))
        const problems: string[] = []
        for (const name of READS) {
          const u = byName.get(name)
          if (!u) { problems.push(`${name} is gone upstream`); continue }
          const relied = Object.keys(SLACK_MANIFEST.fixed?.[name] ?? {})
          const missing = relied.filter(p => !u.properties.includes(p))
          if (missing.length > 0) problems.push(`${name} lost input properties: ${missing.join(', ')}`)
          if (u.readOnly === false) problems.push(`${name} is no longer read only`)
        }
        for (const w of WRITES) {
          const u = byName.get(w)
          if (u && u.readOnly === true) problems.push(`${w} is now marked read only upstream: a person reviews it`)
        }
        // A new upstream tool is reported, never a failure: the hub classes it a write (Off) until a reviewed PR lists it.
        const known = new Set<string>([...READS, ...WRITES, ...hiddenOff])
        const fresh = live.value.filter(t => !known.has(t.name)).map(t => t.name).sort()
        if (fresh.length > 0) console.log(`nightly: new upstream Slack tools for a person to review (hidden, not a failure): ${fresh.join(', ')}`)
        return problems.length === 0 ? null : problems.join('; ')
      },
    },
    {
      name: '3. each reviewed read tool answers once with a fixed argument, under 128 KiB',
      run: async () => {
        const s = await slack()
        if (!s.ok) return `slackAccount: ${s.code}`
        const args = readArguments(env.channelId)
        const listed = await hub.listTools()
        if (!listed.ok) return `listTools: ${listed.code}`
        const prefix = s.value.prefix
        const offered = listed.value.map(t => t.name).filter(n => n.startsWith(prefix)).map(n => n.slice(prefix.length))
        const problems: string[] = []
        // The listing and the review agree: every reviewed read a run sees with private search off is listed, and no hidden one is.
        const expected = READS.filter(n => !hiddenOff.has(n))
        const missing = expected.filter(n => !offered.includes(n))
        const exposed = offered.filter(n => hiddenOff.has(n))
        if (missing.length > 0) problems.push(`reviewed reads missing from the hub's listing: ${missing.join(', ')}`)
        if (exposed.length > 0) problems.push(`hidden tools in the hub's listing: ${exposed.join(', ')}`)
        if (expected.some(n => needsThread.has(n))) console.log(`nightly: case 3 does not call (needs a thread id): ${[...needsThread].join(', ')}`)
        for (const name of expected) {
          if (needsThread.has(name) || !offered.includes(name)) continue
          if (!(name in args)) { problems.push(`${name} has no fixed argument in readArguments`); continue }
          const r = await hub.callTool(`${prefix}${name}`, args[name])
          if (!r.ok) { problems.push(`${name}: ${r.code}`); continue }
          if (bytes(r.value.data) > RESULT_CAP_BYTES) problems.push(`${name}: answer over 128 KiB`)
        }
        return problems.length === 0 ? null : problems.join('; ')
      },
    },
    {
      name: '4. the supplier-delay search, tool alone: "supplier" finds the seeded message, "supplier delay" does not (the AND)',
      run: async () => {
        const s = await slack()
        if (!s.ok) return `slackAccount: ${s.code}`
        const search = `${s.value.prefix}slack_search_public`
        const one = await hub.callTool(search, { keywords: [SUPPLIER_WORD] })
        if (!one.ok) return `search for the one word: ${one.code}`
        const both = await hub.callTool(search, { keywords: SUPPLIER_PHRASE.split(' ') })
        if (!both.ok) return `search for the phrase: ${both.code}`
        // The seeded message's own words ("Kestrel"), not the query's: an answer that merely echoes "supplier" proves nothing.
        if (!JSON.stringify(one.value.data).toLowerCase().includes('kestrel')) return 'the one-word search did not find the seeded message'
        return JSON.stringify(both.value.data).toLowerCase().includes('kestrel') ? 'the two-word search found the message: the AND is gone' : null
      },
    },
    {
      name: '5. a notice posts through the server and the read-back shows no attachment or unfurl',
      houseOnly: true,
      run: async () => {
        const text = `Nightly check ${new Date().toISOString().slice(0, 10)}`
        const posted = await hub.postNotice(env.noticesChannelId, 'Nightly check', text)
        if (!posted.ok) return `post: ${posted.code}`
        const back = await hub.readBack(env.noticesChannelId, posted.value.ts)
        if (!back.ok) return `read-back: ${back.code}`
        if (back.value.attachments > 0) return 'the message carries an attachment'
        return back.value.unfurled ? 'the message was unfurled' : null
      },
    },
    {
      name: '6. with rotation on, a renewal succeeds and the old refresh token is refused afterwards',
      ...(env.rotation ? {} : { skip: 'rotation is off (NIGHTLY_ROTATION is not 1)' }),
      run: async () => {
        const s = await slack()
        if (!s.ok) return `slackAccount: ${s.code}`
        const r = await hub.rotate(s.value.accountId)
        if (!r.ok) return `rotate: ${r.code}`
        if (!r.value.refreshed) return 'the refresh did not succeed'
        return r.value.oldTokenRefused ? null : 'the old refresh token was still accepted after a refresh'
      },
    },
    {
      name: '7. discovery pin: the live PRM and AS metadata still name the pinned endpoints, resource equals the manifest\'s, S256 listed',
      run: async () => {
        const s = await slack()
        if (!s.ok) return `slackAccount: ${s.code}`
        const d = await hub.discovery(s.value.accountId)
        if (!d.ok) return `discovery: ${d.code}`
        return discoveryProblems(d.value)
      },
    },
    {
      name: '8. scopes exact: the granted scopes equal the requested set for the house config, no reconnect needed',
      run: async () => {
        const a = await account()
        if (!a.ok) return `status: ${a.code}`
        if (a.value.needsReconnect) return 'the account needs a reconnect'
        return same(a.value.scopes, EXPECTED_SCOPES) ? null : 'the granted scopes differ from the requested set'
      },
    },
  ]
}

/** The pin check on its own, so a hand-made Discovery can show it fails. Null when it holds. */
export function discoveryProblems(d: Discovery): string | null {
  const out: string[] = []
  if (d.prmResource !== PINNED.resource || d.prmResource !== SLACK_MANIFEST.resource) out.push('PRM resource differs from the manifest\'s resource')
  if (d.authorization !== PINNED.authorization) out.push('the authorization endpoint moved')
  if (d.token !== PINNED.token) out.push('the token endpoint moved')
  if (d.revoke !== PINNED.revoke) out.push('the revoke endpoint moved')
  if (!d.codeChallengeMethods.includes('S256')) out.push('S256 is not listed')
  return out.length === 0 ? null : out.join('; ')
}
