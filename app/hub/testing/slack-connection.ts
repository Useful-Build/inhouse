// Slack connected by its address through ConnectGateway, as an Admin does it from the product (detect, prepare, the
// brand's own app, the sign-in, the defaults), against the test build's fake Slack MCP server and login
// (test/upstreams/mcp/server.ts, routed by ./index.ts). Tests only; never imported by hub code. Since open-tools T3b this
// connection is the brand's Slack: the notices, the channel list and `slack.channel.post` run on it.
import type { CallerScope, ConnectGateway, HubResult } from '../index/contract'
import { SLACK_MANIFEST } from '../connectors/mcp/manifests/slack'
import { mintTestCode, SLACK_TEST } from '../../test/upstreams/mcp/server'

export const SLACK_SLUG = 'teamslack'
export const SLACK_CONNECTION = `mcp:${SLACK_SLUG}`

const must = <T>(what: string, r: HubResult<T>): T => {
  if (!r.ok) throw new Error(`${what}: ${r.error.code} ${r.error.message}`)
  return r.value
}

/**
 * Adds Slack under `slug` (once) and signs in as `memberId`; with `defaults` (the default on the first connect), applies the hub's defaults
 * too (reads On, the send Ask, other writes Off). Answers the connection's account id.
 */
export async function connectSlackByAddress(
  gw: Required<ConnectGateway>,
  scope: CallerScope,
  opts: { slug?: string; memberId?: string; defaults?: boolean; team?: string } = {},
): Promise<string> {
  const slug = opts.slug ?? SLACK_SLUG
  const accountId = `mcp:${slug}`
  const actor = { memberId: opts.memberId ?? 'mem_test_0001' }
  const existing = await gw.getConnection(scope, { actor, accountId })
  if (!existing.ok) {
    const found = must('detect', await gw.detectConnection(scope, { actor, url: SLACK_MANIFEST.endpoint }))
    if (found.outcome !== 'signin_needs_app') throw new Error(`detect: ${found.outcome}`)
    must('prepare', await gw.prepareConnection(scope, { actor, slug, binding: { transport: 'https', path: 'signin', destinations: found.destinations, settings: {} } }))
  }
  if (!existing.ok || existing.value.state === 'waiting_signin') {
    // The brand's own app: given once, and again after a disconnect (which drops every credential).
    must('app', await gw.setConnectionCredential(scope, { actor, accountId, credential: { kind: 'client', clientId: SLACK_TEST.clientId, clientSecret: SLACK_TEST.clientSecret } }))
  }
  const started = must('sign-in start', await gw.startConnectionSignIn(scope, { actor, accountId }))
  const { code, state } = await mintTestCode(started.authorizeUrl, opts.team !== undefined ? { team: opts.team } : {})
  must('sign-in return', await gw.completeConnect(scope, { state, code, memberId: actor.memberId, iss: null }))
  if (opts.defaults ?? !existing.ok) {
    const tools = must('tools', await gw.listConnectionTools(scope, { actor, accountId }))
    const seen = tools.tools.filter(t => t.hidden === null).map(t => ({ name: t.name, defHash: t.defHash }))
    must('defaults', await gw.applyConnectionDefaults(scope, { actor, accountId, generation: tools.generation, ifRev: tools.policyRev, tools: seen }))
  }
  return accountId
}
