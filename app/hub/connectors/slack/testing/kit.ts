// Test kit for Slack on the runtime connection (tests only; never imported by hub code): the fake Slack MCP server and
// login (test/upstreams/mcp/server.ts) and the fake Slack Web API (test/upstreams/slack/server.ts) behind one upstream,
// a connection world over them, and Slack connected by its address as an Admin would: detect, prepare, the brand's own
// app, the sign-in and (`connectSlack`) the defaults.
import { expect } from 'vitest'
import type { HubResult } from '../../../index/contract'
import type { Upstream } from '../../../oauth/http'
import { prepareConnection } from '../../../connections/gateway'
import { connectionHooks, objectOps } from '../../../connections/hooks'
import type { ConnectionRecord } from '../../../connections/record'
import { ConnWorld, firstAdmin, server } from '../../../connections/testing/kit'
import { createMcpUpstream, mintTestCode, SLACK_TEST, type FakeMcpServer } from '../../../../test/upstreams/mcp/server'
import { createSlackWebUpstream, SLACK_WEB_PATHS, type FakeSlackWeb } from '../../../../test/upstreams/slack/server'
import { SLACK_MANIFEST } from '../../mcp/manifests/slack'
import { connectors } from '../../index'
import { buildRegistry, type HubConnector } from '../../../registry/registry'
import type * as G from '../../../oauth/gateway'
import type { DeliveryDeps, DeliveryStub } from '../gateway'

export const SLACK_SLUG = 'teamslack'
export const SLACK = `mcp:${SLACK_SLUG}`
export const ORIGIN = 'https://app.example.com'

export const must = <T>(r: HubResult<T>): T => {
  if (!r.ok) throw new Error(JSON.stringify(r.error))
  return r.value
}

export type SlackWorld = {
  w: ConnWorld
  /** The fake MCP server and login (`mcp.slack.com`, slack.com's OAuth paths). */
  mcp: FakeMcpServer
  /** The fake Web API (slack.com's `conversations.*` and `chat.postMessage`). */
  web: FakeSlackWeb
}

/** Both fakes behind one upstream: slack.com's Web API paths go to `web`, the rest of Slack's hosts to `mcp`. */
export function slackWorld(opts: { policies?: readonly string[] } = {}): SlackWorld {
  const mcp = createMcpUpstream('slack')
  // Every tool listed whatever the token holds, so the hub's own filter is what's tested.
  mcp.missingScope = 'fail'
  const web = createSlackWebUpstream()
  const upstream: Upstream = async req => {
    const url = new URL(req.url)
    if (url.host === 'slack.com' && (SLACK_WEB_PATHS as readonly string[]).includes(url.pathname)) return web.fetch(req)
    if (mcp.hosts.includes(url.host)) return mcp.fetch(req)
    return new Response('no fake for host', { status: 599 })
  }
  const w = new ConnWorld(upstream)
  w.ops = objectOps
  w.hooks = { ...connectionHooks }
  w.policies = opts.policies ?? []
  return { w, mcp, web }
}

/** `signedInFrom`: the fake MCP server's request log once the connection is detected and holds the brand's app. */
export type SignedIn = { authorizeUrl: string; done: HubResult<{ accountId: string }>; signedInFrom: number }

/**
 * Slack added by its address under `slug` and signed in once. `team`: the workspace the person picks (default the fake's
 * own); `grant`: the scopes Slack grants from the ones asked (default exactly those). A second call on the same slug
 * signs in again (giving the app again when a disconnect dropped it). Answers the sign-in's own result.
 */
export async function signInSlack(s: SlackWorld, opts: { slug?: string; team?: string; grant?: (asked: string[]) => string[]; personal?: boolean } = {}): Promise<SignedIn> {
  const { w } = s
  const slug = opts.slug ?? SLACK_SLUG
  const id = `mcp:${slug}`
  const ctx = { deps: w.deps() }
  if (w.raw(id) === undefined) {
    const found = must(await w.deps().hooks.detectConnection(ctx, { actor: firstAdmin, url: SLACK_MANIFEST.endpoint }))
    // No Dynamic Client Registration: the brand's own registered app.
    expect(found.outcome).toBe('signin_needs_app')
    must(await prepareConnection(w.deps(), server, { actor: firstAdmin, slug, binding: { transport: 'https', path: 'signin', destinations: found.destinations, settings: {} }, ...(opts.personal ? { personal: true } : {}) }))
  }
  // The brand's own app: given once, and again after a disconnect (which drops every credential).
  if ((w.raw(id) as ConnectionRecord).client === null) {
    must(await w.deps().hooks.setConnectionCredential(ctx, { actor: firstAdmin, accountId: id, credential: { kind: 'client', clientId: SLACK_TEST.clientId, clientSecret: SLACK_TEST.clientSecret } }))
  }
  const signedInFrom = s.mcp.requests.length
  const started = must(await w.deps().hooks.startConnectionSignIn(ctx, { actor: firstAdmin, accountId: id }))
  const asked = new URL(started.authorizeUrl).searchParams.get('scope')!.split(' ')
  const minted = new URL((await mintTestCode(started.authorizeUrl, { ...(opts.grant ? { scope: opts.grant(asked) } : {}), ...(opts.team !== undefined ? { team: opts.team } : {}) })).callbackUrl)
  const done = await w.core(id).completeConnect({ state: minted.searchParams.get('state')!, code: minted.searchParams.get('code')!, memberId: firstAdmin.memberId, iss: null })
  return { authorizeUrl: started.authorizeUrl, done, signedInFrom }
}

/** Signed in, then the defaults (reads On, the send Ask, other writes Off): Slack connected as an Admin would. */
export async function connectSlack(s: SlackWorld, slug = SLACK_SLUG, opts: { personal?: boolean } = {}): Promise<SignedIn> {
  const signedIn = await signInSlack(s, { slug, ...opts })
  must(signedIn.done)
  const { w } = s
  const id = `mcp:${slug}`
  const ctx = { deps: w.deps() }
  const tools = must(await w.deps().hooks.listConnectionTools(ctx, { actor: firstAdmin, accountId: id }))
  const seen = tools.tools.filter(t => t.hidden === null).map(t => ({ name: t.name, defHash: t.defHash }))
  must(await w.deps().hooks.applyConnectionDefaults(ctx, { actor: firstAdmin, accountId: id, generation: tools.generation, ifRev: tools.policyRev, tools: seen }))
  return signedIn
}

/** A connection's SignIn as DeliveryGateway's stub. */
export function deliveryStub(w: ConnWorld, accountId: string): DeliveryStub {
  const core = () => w.core(accountId)
  return {
    slackPost: (a, r, e) => core().slackPost(a, r, e),
    slackChannelInfo: (a, c) => core().slackChannelInfo(a, c),
    slackChannelList: (a, c) => core().slackChannelList(a, c),
    slackStatus: a => core().slackStatus(a),
  }
}

/** DeliveryGateway's deps over the world: each connection's object and the index's list. */
export function deliveryDeps(w: ConnWorld): DeliveryDeps {
  return { signIn: id => deliveryStub(w, id), listed: () => w.index().indexList() }
}

export type DeliveryWorld = SlackWorld & { origin: { value: unknown }; stub: DeliveryStub; deps: DeliveryDeps }

/** A Slack world whose notices link back to `origin`, with the brand's Slack connection's stub and the gateway's deps. */
export function deliveryWorld(): DeliveryWorld {
  const s = slackWorld()
  const origin: { value: unknown } = { value: ORIGIN }
  s.w.appOrigin = () => origin.value
  return { ...s, origin, stub: deliveryStub(s.w, SLACK), deps: deliveryDeps(s.w) }
}

/** ConnectGateway's deps over a Slack world: each object's SignIn, and the index for what is listed. */
export function connectDeps(s: SlackWorld, extra: Partial<G.ConnectDeps> = {}): G.ConnectDeps {
  const { w } = s
  return {
    registry: buildRegistry(connectors as readonly HubConnector[]),
    isConfigured: () => true,
    signIn: id => {
      const core = w.core(id)
      return {
        completeConnect: r => core.completeConnect(r),
        failConnect: r => core.failConnect(r),
        disconnect: a => core.disconnect(a),
        setPaused: (a, p) => core.setPaused(a, p),
        status: a => core.accountStatus(a),
        slackStatus: a => core.slackStatus(a),
      } satisfies G.ConnectStub
    },
    connectionListed: async id => must(await w.index().indexList()).some(e => e.accountId === id),
    listedConnections: () => w.index().indexList(),
    ...extra,
  }
}
