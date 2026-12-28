// The demo's tools connected by address: what the Admin's page reads for them (routes 162 and 168) on the
// invented data in sample-data/connections.json, and the connect flow an Admin walks in the demo (routes 160, 161, 164, 165 and 169).
// The flow is the product's, with the one step a demo can't make: nothing is asked of the address and no sign-in page opens. Detect
// usually finds a sign-in, a catalog tool's own sign-in details when it is one, and GitHub's needs the team's own app (the
// first app given is turned away, so the demo shows that state too); the sign-in step is skipped (starting it finishes it), and a
// key given instead is taken unread; the tools that come back are the sample list (`newConnectionTools`); a first connect takes the safe defaults as the
// product's hub does. A connection made here shows in the Tools list across a reload, until Reset demo (the host keeps its row and saves every connection made here). Live samples can change levels and trust right away.
// From the tool's page an Admin can check a tool's list, edit its name and what it's for, and replace its registered app (the demo
// keeps the app's ID, never a secret, and the login it replaces ends: Sign in again, which the dialog's demo sign-in finishes). A sample
// connection changed that way is kept as one made here from then on, as Ledgerline is after its sign-in.
// It loads with the first read of a connection (its module and sample data), outside Today's first load (check-bundle). The list the
// person sees (tools.json details) says the same state; mock.connections.test.ts holds the two equal.
import raw from '@sample/connections.json'
import type {
  ConfirmToolsInput, ConfirmToolsResult, ConnectionCheckResult, ConnectionCredentialInput, ConnectionDetail, ConnectionSignInStart, ConnectionTool, ConnectionToolsAnswer, ConnectionToolsView, DetectAnswer, Instant, PrepareConnectionInput, ToolDetail,
  UpdateConnectionInput,
} from './types'
import type { ConnectionTrustedInput, ConnectionTrustedResult } from '../../shared/contract/connections'
import { AgentError } from './types'
import { NOT_FOUND } from '../../shared/contract/error-codes'
import { catalogEntryFor } from '../../shared/catalog'
import { knownLogoForEndpoint } from '../../shared/known-logo'
import { demoAt } from './demo-clock'
import { rememberReturnRefusal } from '../screens/tools/connect/pending'

type RawDetail = Omit<ConnectionDetail, 'list' | 'signedInAt'> & { list: { fetchedAt: string; ttlMs: number; complete: boolean } | null; signedInAt?: string }
type RawTool = ConnectionToolsAnswer['tools'][number]
const connections = raw.connections as unknown as Record<string, { detail: RawDetail; tools: RawTool[] }>
/** The demo's draft of a connection's about line (route 178): every connection made here has the same sample tools. */
const DRAFT_ABOUT: string = raw.draftAbout
/** What a check finds new on a sample connection. */
const ADDED_BY_CHECK = raw.addedByCheck as unknown as Record<string, RawTool[]>
/** The sample tools every connection made in the demo gets. */
const NEW_TOOLS = raw.newConnectionTools as unknown as (Pick<RawTool, 'name' | 'title' | 'description' | 'inputSchema' | 'defHash' | 'readOnlyHint' | 'class'>)[]
// Reuse the six record definitions per collection so the sample stays small. One definition is too large to use.
const quillbay = raw.connections['mcp:quillbay']
function warehouseTools(): RawTool[] {
  return quillbay.collections.flatMap((collection, i) => NEW_TOOLS.map((t): RawTool => {
    const name = `${collection.toLowerCase()}_${t.name}`
    const defHash = i.toString(16).padStart(2, '0') + t.defHash.slice(2)
    const rejected = name === quillbay.rejected.name
    const mode = t.class === 'read' ? 'read' : t.class === 'destructive' ? 'off' : 'ask'
    return {
      ...t, name, hubName: `quillbay_${name}`, title: `${collection}: ${t.title}`, defHash, mode,
      confirmedHash: rejected ? null : defHash, hidden: rejected ? 'rejected' : null,
      start: rejected ? null : mode, ...(rejected ? { rejectedWhy: quillbay.rejected.reason as RawTool['rejectedWhy'] } : {}),
    }
  }))
}
const LIST_TTL_MS = 3_600_000
/** The one address whose sign-in the demo turns away, and the code its return carries (the dialog says why, as for a real one). */
const REFUSED = raw.refusedSignIn
// The states a connection made here goes through. Named by their keys: check-icons reads a quoted word with an underscore as an icon.
const STATE_KEYS = { waiting_signin: 0, waiting_key: 0, needs_review: 0, live: 0, sign_in_again: 0 }
const STATE = Object.fromEntries(Object.keys(STATE_KEYS).map(k => [k, k])) as { [K in keyof typeof STATE_KEYS]: K }
// Detect's answer for GitHub, and the sign-in return's code for an app the login server turned away.
const OUTCOME_KEYS = { signin_needs_app: 0, client_fault: 0 }
const OUTCOME = Object.fromEntries(Object.keys(OUTCOME_KEYS).map(k => [k, k])) as { [K in keyof typeof OUTCOME_KEYS]: K }

export interface MockConnectionsHost {
  /** Whether the brand's list holds this connection now (the scenario hides them where nothing is connected, or the hub couldn't answer). */
  listed(id: string): boolean
  /** The Tools list's row for it now, if it has one: a sample one's words the connection doesn't hold (its last read, a scope asked). */
  row(id: string): ToolDetail | undefined
  /** Now on the demo clock. */
  now(): Instant
  /** The connections an earlier visit made here (read once, when this loads). */
  restored(): Record<string, Made>
  /** The Tools list's row for a connection made here, and every connection made here as it now stands: the host keeps both until Reset demo. */
  publish(id: string, row: ToolDetail, made: Record<string, Made>): void
  /** A connection removed here (one made here or a sample one), and every connection made here that's left. */
  drop(id: string, made: Record<string, Made>): void
}

/** A connection made in the demo: what route 162 and 168 answer for it. */
export interface Made { detail: ConnectionDetail; tools: RawTool[] }

/**
 * GitHub's own MCP server, whose login server takes only the team's own app: the demo shows the two app steps for it. The
 * return address is an example one (the product's is the brand's own), and the scopes are the ones its sign-in asks.
 */
const NEEDS_APP_HOST = 'api.githubcopilot.com'
const NEEDS_APP = {
  signIn: { issuer: 'https://github.com/login/oauth', authorize: 'https://github.com/login/oauth/authorize', token: 'https://github.com/login/oauth/access_token', registration: null, revoke: null, metadata: [] as string[] },
  redirectUri: 'https://brand.inhouse.example/api/connect/callback',
  scopes: ['repo', 'workflow', 'read:org', 'project', 'gist', 'notifications', 'read:discussion', 'read:packages', 'read:user', 'user:email'],
}

/**
 * Invented addresses exercise each step without a network call. Other addresses use the catalog or their origin.
 */
function detected(url: string): DetectAnswer {
  const { host, origin } = new URL(url)
  if (host === 'keyhaven.example' || host === 'openmere.example' || host === 'offline.quillbay.example') {
    const outcome = host === 'keyhaven.example' ? 'key' : host === 'openmere.example' ? 'open' : 'blocked'
    return {
      outcome, reason: outcome === 'blocked' ? 'unreachable' : null, era: null, connector: null,
      destinations: { mcp: url, issuer: null, authorize: null, token: null, registration: null, revoke: null, metadata: [] },
    }
  }
  if (host === NEEDS_APP_HOST) {
    return { outcome: OUTCOME.signin_needs_app, reason: null, era: 'modern', destinations: { mcp: url, ...NEEDS_APP.signIn }, connector: null, redirectUri: NEEDS_APP.redirectUri, scopes: [...NEEDS_APP.scopes] }
  }
  const entry = catalogEntryFor(url)
  const signIn = entry !== null
    ? { ...entry.signIn, metadata: [] as string[], revoke: null }
    : { issuer: origin, authorize: `${origin}/authorize`, token: `${origin}/token`, registration: null, revoke: null, metadata: [`${origin}/.well-known/oauth-protected-resource`] }
  if (host === 'appvale.example') {
    return { outcome: OUTCOME.signin_needs_app, reason: null, era: 'modern', destinations: { mcp: url, ...signIn }, connector: null, redirectUri: NEEDS_APP.redirectUri, scopes: ['records:read'] }
  }
  return { outcome: 'signin', reason: null, era: 'modern', destinations: { mcp: url, ...signIn }, connector: null }
}

export class MockConnections {
  private h: MockConnectionsHost
  private made: Map<string, Made>
  /** The connections whose app was given here, and how many times: the login server turns the first one away, so the demo shows that state. */
  private apps = new Map<string, number>()
  constructor(h: MockConnectionsHost) { this.h = h; this.made = new Map(Object.entries(h.restored())) }

  private find(id: string): Made {
    const m = this.made.get(id)
    if (m !== undefined) return m
    const c = Object.hasOwn(connections, id) ? connections[id] : undefined
    if (!c || !this.h.listed(id)) throw new AgentError(NOT_FOUND, "That isn't there any more.")
    const { list, signedInAt, ...rest } = c.detail
    return {
      detail: { ...rest, list: list === null ? null : { fetchedAt: demoAt(list.fetchedAt), ttlMs: list.ttlMs, complete: list.complete }, ...(signedInAt !== undefined ? { signedInAt: demoAt(signedInAt) } : {}) },
      tools: id === quillbay.detail.id ? warehouseTools() : c.tools,
    }
  }
  /** A connection made here, for the steps that change one. A sample one is refused in the demo's way, an unknown one isn't there. */
  private madeFor(id: string): Made {
    const m = this.made.get(id)
    if (m !== undefined) return m
    if (Object.hasOwn(connections, id)) throw new AgentError('unavailable', "Connecting a tool by address isn't available in this demo.")
    throw new AgentError(NOT_FOUND, "That isn't there any more.")
  }
  /**
   * The row the Tools list shows for a connection made here, as its state stands. A sample one keeps what its row said that
   * the connection doesn't hold (when it was last read), and the scope a refused call asked for while its login lasts.
   */
  private publish(m: Made): void {
    const { detail } = m
    this.made.set(detail.id, m)
    const row = this.h.row(detail.id)
    const was = row?.connection
    // As the product's server files one: by the catalog entry at its exact address. A sample one keeps what its row said.
    const known = detail.destinations === null ? null : catalogEntryFor(detail.destinations.mcp)
    const category = row?.category ?? known?.category
    const logo = detail.destinations === null ? null : knownLogoForEndpoint(detail.destinations.mcp)
    const lastRead = was?.lastRead ?? detail.list?.fetchedAt
    this.h.publish(detail.id, {
      accountId: detail.id, name: detail.name, desc: detail.about, ...(category !== undefined ? { category } : {}), ex: row !== undefined && row.ex.length > 0 ? row.ex : [...known?.questions ?? []], read: '', draft: '', run: '', conn: '', site: '', paused: false,
      connection: {
        id: detail.id, state: detail.state, path: detail.path, trusted: detail.trusted, changed: m.tools.filter(t => t.hidden === 'changed').length,
        ...(logo !== null ? { logo } : {}), ...(lastRead !== undefined ? { lastRead } : {}), ...(was?.stepUp === true && detail.state === STATE.live ? { stepUp: true as const } : {}), ...(was?.leftOut === true ? { leftOut: true as const } : {}),
      },
    }, Object.fromEntries(this.made))
  }

  /** Route 171: one made here or a sample one, gone in any state. Nothing is held at a tool in the demo, so nothing is left to revoke. */
  remove(id: string): { revoked: boolean } {
    this.find(id)
    this.made.delete(id)
    this.apps.delete(id)
    this.h.drop(id, Object.fromEntries(this.made))
    return { revoked: true }
  }

  /** Route 162: the connection as the hub says it stands. No credential, ever. */
  read(id: string): ConnectionDetail { return this.find(id).detail }
  /** Route 168: the stored tool snapshot, as the model reads it. A connection never listed has none. */
  tools(id: string, view: ConnectionToolsView = {}): ConnectionToolsAnswer {
    const { detail, tools } = this.find(id)
    // As the route answers it: a brief read carries no input schema, and the demo's stored list is never stale.
    const shown = view.brief ? tools.map(({ inputSchema: _schema, ...t }) => t) : tools
    return { generation: detail.generation, rev: detail.rev, list: detail.list, manifest: false, tools: shown, ...(view.stored ? { stale: false } : {}) }
  }
  /** Route 168 for one tool, whole. */
  tool(id: string, name: string): ConnectionTool | null { return this.find(id).tools.find(t => t.name === name) ?? null }

  /** Route 160: the demo answers locally, without contacting the address. */
  detect(url: string): DetectAnswer { return detected(url) }

  /** Route 161: an open connection goes straight to its tools. A name already taken (the sample's, or one made here and connected) is refused as the hub does. */
  prepare(input: PrepareConnectionInput): ConnectionDetail {
    const id = `mcp:${input.slug}`
    const earlier = this.made.get(id)
    if (input.rebind !== undefined) return this.rebind(id, input)
    if (earlier !== undefined && earlier.detail.state !== STATE.live) return this.read(id)
    // A sample one's name is taken while it's listed; once removed here, it can be added again.
    if (earlier !== undefined || (Object.hasOwn(connections, id) && this.h.listed(id))) throw new AgentError('invalid', 'That name is taken.')
    if (input.binding.transport !== 'https') throw new AgentError('unavailable', "Only tools connected by address are available in this demo.")
    const { path } = input.binding
    if (path === 'none' && detected(input.binding.destinations.mcp).outcome !== 'open') {
      throw new AgentError('unavailable', 'This tool needs a sign-in or a key.')
    }
    const detail: ConnectionDetail = {
      id, slug: input.slug, name: input.name, about: input.about, generation: 1, rev: 1, transport: 'https', path, connector: null,
      destinations: input.binding.destinations, era: 'modern', settings: input.binding.settings, trusted: false, paused: false, state: path === 'key' ? STATE.waiting_key : STATE.waiting_signin, list: null,
      ...(input.personal === true ? { personal: true as const } : {}),
    }
    const m: Made = { detail, tools: [] }
    if (path === 'none') this.signedIn(m)
    else this.publish(m)
    return this.read(id)
  }

  /**
   * Route 161's rebind, as the hub takes it for one made here: a sign-in waiting for its login moves to an API key at the
   * same address (Use an API key instead), and one still waiting for its key goes back to the sign-in, at the generation
   * read; anything else is refused.
   */
  private rebind(id: string, input: PrepareConnectionInput): ConnectionDetail {
    const m = this.madeFor(id)
    if (input.rebind?.generation !== m.detail.generation) throw new AgentError('conflict', 'Someone changed this first.')
    const b = input.binding
    if (b.transport === 'https' && b.path === 'signin' && m.detail.path === 'key' && m.detail.state === STATE.waiting_key && b.destinations.mcp === m.detail.destinations?.mcp) {
      m.detail = { ...m.detail, path: 'signin', generation: m.detail.generation + 1, rev: m.detail.rev + 1, state: STATE.waiting_signin }
      this.publish(m)
      return this.read(id)
    }
    if (b.transport !== 'https' || b.path !== 'key' || m.detail.path !== 'signin' || m.detail.state !== STATE.waiting_signin || b.destinations.mcp !== m.detail.destinations?.mcp) {
      throw new AgentError('invalid', "That isn't allowed. Check it and try again.")
    }
    this.apps.delete(id)
    m.detail = { ...m.detail, path: 'key', generation: m.detail.generation + 1, rev: m.detail.rev + 1, state: STATE.waiting_key }
    this.publish(m)
    return this.read(id)
  }

  /**
   * Route 165: the demo skips the sign-in: starting it finishes it, and the tools are read. What comes back is never an address to go to.
   * Ledgerline can finish its sign-in and Quillbay can renew one. Other samples have live logins. The sample's refused address stays waiting for its sign-in, its return refused.
   */
  startSignIn(id: string): ConnectionSignInStart | null {
    let m = this.made.get(id)
    if (m === undefined) {
      const sample = Object.hasOwn(connections, id) && this.h.listed(id) ? this.find(id) : null
      if (sample === null || (sample.detail.state !== STATE.waiting_signin && sample.detail.state !== STATE.sign_in_again)) return null
      m = sample
    }
    if (m.detail.state === STATE.waiting_signin && m.detail.destinations?.mcp === REFUSED.address) {
      rememberReturnRefusal({ slug: m.detail.slug, code: REFUSED.code, reason: null })
    } else if (m.detail.state === STATE.waiting_signin && this.apps.get(id) === 1) {
      // The first app given here is turned away at its sign-in, as a login server turns away a wrong ID or secret.
      rememberReturnRefusal({ slug: m.detail.slug, code: OUTCOME.client_fault, reason: null })
    } else if (m.detail.state === STATE.sign_in_again) {
      // A sign-in again (after its app was replaced): a new login, its tools and levels as they were.
      const at = this.h.now()
      m.detail = { ...m.detail, generation: m.detail.generation + 1, state: STATE.live, signedInAt: at, list: { fetchedAt: at, ttlMs: LIST_TTL_MS, complete: true } }
      this.publish(m)
    } else if (m.detail.state === STATE.waiting_signin) this.signedIn(m)
    return { authorizeUrl: '', host: new URL(m.detail.destinations?.mcp ?? 'https://demo.invalid').host, expiresAt: this.h.now() }
  }

  /** Open, signed in or a key saved: the sample tools are read, for their review. */
  private signedIn(m: Made): void {
    const at = this.h.now()
    m.tools = NEW_TOOLS.map(t => ({
      ...t, hubName: `${m.detail.slug}_${t.name}`, mode: 'new', confirmedHash: null, hidden: null,
      start: t.class === 'read' ? 'read' : 'ask',
    }))
    m.detail = {
      ...m.detail, rev: m.detail.rev + 1, state: STATE.needs_review, list: { fetchedAt: at, ttlMs: LIST_TTL_MS, complete: true },
      ...(m.detail.path === 'signin' ? { signedInAt: at } : {}),
    }
    this.publish(m)
  }

  /** Route 163: its name and what it's for, at the revision read. */
  update(id: string, input: UpdateConnectionInput): ConnectionDetail {
    const m = this.find(id)
    if (input.ifRev !== m.detail.rev) throw new AgentError('conflict', 'Someone changed this first.')
    m.detail = { ...m.detail, ...(input.name !== undefined ? { name: input.name } : {}), ...(input.about !== undefined ? { about: input.about } : {}) }
    this.publish(m)
    return m.detail
  }

  /** Route 178: the sample draft for a connection made here; a sample one has its line, and nothing is drafted for it. */
  draftAbout(id: string): string {
    const m = this.madeFor(id)
    if (!m.tools.some(t => t.hidden === null)) throw new AgentError('unavailable', 'No tools to draft from.')
    return DRAFT_ABOUT
  }

  /**
   * Route 167: the demo's servers list again. A tool waiting because it changed comes back at the level it had, a tool with
   * something new to offer (`addedByCheck`) has it once, and the rest list what they did.
   */
  check(id: string): ConnectionCheckResult {
    const m = this.find(id)
    if (m.detail.state !== STATE.live) throw new AgentError('unavailable', "Its tools can't be checked until it's connected.")
    const held = new Set(m.tools.map(t => t.name))
    const added = (Object.hasOwn(ADDED_BY_CHECK, id) ? ADDED_BY_CHECK[id]! : []).filter(t => !held.has(t.name))
    const updated = m.tools.filter(t => t.hidden === 'changed').length
    m.tools = [...m.tools.map(t => (t.hidden === 'changed' ? { ...t, hidden: null, confirmedHash: t.defHash } : t)), ...added]
    m.detail = { ...m.detail, list: { fetchedAt: this.h.now(), ttlMs: LIST_TTL_MS, complete: true }, rev: m.detail.rev + (added.length > 0 ? 1 : 0) }
    this.publish(m)
    return { listed: m.tools.length, changes: { added: added.length, addedAsk: added.filter(t => t.mode !== 'read').length, updated, updatedAsk: 0, removed: 0 } }
  }

  /**
   * Route 166: a key or the team's app. For a registered app on a sign-in connection, the demo keeps its ID (never a secret);
   * a first app while waiting counts toward the demo's turned-away refusal, and replacing a live login moves it to Sign in again
   * (or back to waiting_signin if no tool was confirmed yet) while keeping its tools and levels. A key on a key connection made
   * here is taken unread as if the tool accepted it.
   */
  giveCredential(id: string, input: ConnectionCredentialInput): void {
    if (input.kind === 'client') {
      const m = this.find(id)
      if (m.detail.path !== 'signin') throw new AgentError('invalid', 'Only a tool with a sign-in has an app.')
      if (m.detail.state === STATE.waiting_signin) this.apps.set(id, (this.apps.get(id) ?? 0) + 1)
      const held = m.detail.state !== STATE.waiting_signin && m.detail.state !== STATE.sign_in_again
      const state = !held ? m.detail.state : m.tools.some(t => t.confirmedHash !== null) ? STATE.sign_in_again : STATE.waiting_signin
      m.detail = { ...m.detail, generation: m.detail.generation + 1, state, clientId: input.clientId }
      this.publish(m)
      return
    }
    if (!this.made.has(id) && Object.hasOwn(connections, id)) throw new AgentError('unavailable', "Saving a key isn't available in this demo.")
    const m = this.madeFor(id)
    if (input.kind === 'key' && m.detail.path === 'key') { this.signedIn(m); return }
    throw new AgentError('invalid', "That isn't allowed. Check it and try again.")
  }

  private editable(id: string, change: 'trust' | 'levels'): Made {
    const m = this.find(id)
    if (change === 'trust' && m.detail.state === STATE.sign_in_again) return m
    if (m.detail.state !== STATE.live && m.detail.state !== STATE.needs_review) {
      throw new AgentError('unavailable', "Connecting a tool by address isn't available in this demo.")
    }
    return m
  }

  /** Route 164: the trust is the connection's, at the revision read. */
  setTrusted(id: string, input: ConnectionTrustedInput): ConnectionTrustedResult {
    const m = this.editable(id, 'trust')
    if (input.ifRev !== m.detail.rev) throw new AgentError('conflict', 'Someone changed this first.')
    m.detail = { ...m.detail, rev: m.detail.rev + 1, trusted: input.trusted }
    this.publish(m)
    return { trusted: input.trusted, rev: m.detail.rev }
  }

  /** Route 169: each tool at the level sent, or, for `defaults`, at its start; the connection is live once its tools are confirmed. */
  confirmTools(id: string, input: ConfirmToolsInput): ConfirmToolsResult {
    const m = this.editable(id, 'levels')
    if (input.generation !== m.detail.generation || input.ifRev !== m.detail.rev) throw new AgentError('conflict', 'Someone changed this first.')
    const levels = new Map<string, RawTool['mode']>()
    if ('defaults' in input) { for (const d of input.defaults) { const t = m.tools.find(x => x.name === d.name && x.defHash === d.defHash); if (t?.start != null) levels.set(t.name, t.start) } }
    else for (const t of input.tools) levels.set(t.name, t.mode)
    // As the hub: a tool an Admin confirmed is no longer held back for a change, nor new.
    m.tools = m.tools.map(({ added, ...t }) => (levels.has(t.name) ? { ...t, mode: levels.get(t.name)!, confirmedHash: t.defHash, hidden: t.hidden === 'changed' ? null : t.hidden } : { ...t, ...(added !== undefined ? { added } : {}) }))
    m.detail = { ...m.detail, rev: m.detail.rev + 1, state: STATE.live }
    this.publish(m)
    return { rev: m.detail.rev }
  }
}
