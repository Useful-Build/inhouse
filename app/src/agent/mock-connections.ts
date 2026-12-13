// The demo's tools connected by address: what the Admin's page reads for them (routes 162 and 168) on the
// invented data in sample-data/connections.json, and the connect flow an Admin walks in the demo (routes 160, 161, 164, 165 and 169).
// The flow is the product's, with the one step a demo can't make: nothing is asked of the address and no sign-in page opens. Detect
// finds a sign-in for any address, a catalog tool's own sign-in details when it is one; the sign-in step is skipped (starting it
// finishes it); the tools that come back are the sample list (`newConnectionTools`); a first connect takes the safe defaults as the
// product's hub does. A connection made here shows in the Tools list across a reload, until Reset demo (the host keeps its row and saves every connection made here). The demo shows only what a
// brand's people see for the sample ones, so the Admin's own step (a sign-in, a key) is still a refusing stub for those, and for a key.
// From the tool's page an Admin can check a tool's list, edit its name and what it's for, and replace its registered app (the demo
// keeps the app's ID, never a secret, and the login it replaces ends: Sign in again, which the dialog's demo sign-in finishes). A sample
// connection changed that way is kept as one made here from then on, as Ledgerline is after its sign-in.
// It loads with the first read of a connection (its module and sample data), outside Today's first load (check-bundle). The list the
// person sees (tools.json details) says the same state; mock.connections.test.ts holds the two equal.
import raw from '@sample/connections.json'
import type {
  ConfirmToolsInput, ConfirmToolsResult, ConnectionCheckResult, ConnectionDetail, ConnectionSignInStart, ConnectionTool, ConnectionToolsAnswer, ConnectionToolsView, DetectAnswer, Instant, PrepareConnectionInput, ToolDetail,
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
/** The sample tools every connection made in the demo gets. */
const NEW_TOOLS = raw.newConnectionTools as unknown as (Pick<RawTool, 'name' | 'title' | 'description' | 'inputSchema' | 'defHash' | 'readOnlyHint' | 'class'>)[]
const LIST_TTL_MS = 3_600_000
/** The one address whose sign-in the demo turns away, and the code its return carries (the dialog says why, as for a real one). */
const REFUSED = raw.refusedSignIn
// The states a connection made here goes through. Named by their keys: check-icons reads a quoted word with an underscore as an icon.
const STATE_KEYS = { waiting_signin: 0, needs_review: 0, live: 0, sign_in_again: 0 }
const STATE = Object.fromEntries(Object.keys(STATE_KEYS).map(k => [k, k])) as { [K in keyof typeof STATE_KEYS]: K }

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
}

/** A connection made in the demo: what route 162 and 168 answer for it. */
export interface Made { detail: ConnectionDetail; tools: RawTool[] }

/** What detect says of an address in the demo: a sign-in. A catalog tool's own addresses, any other from its origin (nothing is asked of it). */
function detected(url: string): DetectAnswer {
  const entry = catalogEntryFor(url)
  const { origin } = new URL(url)
  const signIn = entry !== null
    ? { ...entry.signIn, metadata: [] as string[], revoke: null }
    : { issuer: origin, authorize: `${origin}/authorize`, token: `${origin}/token`, registration: null, revoke: null, metadata: [`${origin}/.well-known/oauth-protected-resource`] }
  return { outcome: 'signin', reason: null, era: 'modern', destinations: { mcp: url, ...signIn }, connector: null }
}

export class MockConnections {
  private h: MockConnectionsHost
  private made: Map<string, Made>
  constructor(h: MockConnectionsHost) { this.h = h; this.made = new Map(Object.entries(h.restored())) }

  private find(id: string): Made {
    const m = this.made.get(id)
    if (m !== undefined) return m
    const c = Object.hasOwn(connections, id) ? connections[id] : undefined
    if (!c || !this.h.listed(id)) throw new AgentError(NOT_FOUND, "That isn't there any more.")
    const { list, signedInAt, ...rest } = c.detail
    return {
      detail: { ...rest, list: list === null ? null : { fetchedAt: demoAt(list.fetchedAt), ttlMs: list.ttlMs, complete: list.complete }, ...(signedInAt !== undefined ? { signedInAt: demoAt(signedInAt) } : {}) },
      tools: c.tools,
    }
  }
  /** A connection the tool's page changes (a check, its words, its app): one made here, or a sample one, kept as made here from now on. */
  private adopted(id: string): Made {
    const m = this.made.get(id) ?? this.find(id)
    this.made.set(id, m)
    return m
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
    const was = this.h.row(detail.id)?.connection
    const logo = detail.destinations === null ? null : knownLogoForEndpoint(detail.destinations.mcp)
    const lastRead = was?.lastRead ?? detail.list?.fetchedAt
    this.h.publish(detail.id, {
      accountId: detail.id, name: detail.name, desc: detail.about, ex: [], read: '', draft: '', run: '', conn: '', site: '', paused: false,
      connection: {
        id: detail.id, state: detail.state, path: detail.path, trusted: detail.trusted, changed: m.tools.filter(t => t.hidden === 'changed').length,
        ...(logo !== null ? { logo } : {}), ...(lastRead !== undefined ? { lastRead } : {}), ...(was?.stepUp === true && detail.state === STATE.live ? { stepUp: true as const } : {}),
      },
    }, Object.fromEntries(this.made))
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

  /** Route 160: no address is asked in the demo; every address has a sign-in. */
  detect(url: string): DetectAnswer { return detected(url) }

  /** Route 161: the connection waits for its sign-in. A name already taken (the sample's, or one made here and connected) is refused as the hub does. */
  prepare(input: PrepareConnectionInput): ConnectionDetail {
    const id = `mcp:${input.slug}`
    const earlier = this.made.get(id)
    if (earlier !== undefined && earlier.detail.state !== STATE.live) return this.read(id)
    if (earlier !== undefined || Object.hasOwn(connections, id)) throw new AgentError('invalid', 'That name is taken.')
    if (input.binding.transport !== 'https' || input.binding.path !== 'signin') throw new AgentError('unavailable', "Only a tool with a sign-in can be connected in this demo.")
    const detail: ConnectionDetail = {
      id, slug: input.slug, name: input.name, about: input.about, generation: 1, rev: 1, transport: 'https', path: 'signin', connector: null,
      destinations: input.binding.destinations, era: 'modern', settings: input.binding.settings, trusted: false, paused: false, state: STATE.waiting_signin, list: null,
      ...(input.personal === true ? { personal: true as const } : {}),
    }
    const m: Made = { detail, tools: [] }
    this.made.set(id, m)
    this.publish(m)
    return this.read(id)
  }

  /**
   * Route 165: the demo skips the sign-in: starting it finishes it, and the tools are read. What comes back is never an address to go to.
   * The sample's own unfinished connection (Ledgerline) takes the same step and is made here from then on; null for any other sample one,
   * whose sign-in the demo refuses. The sample's refused address stays waiting for its sign-in, its return refused.
   */
  startSignIn(id: string): ConnectionSignInStart | null {
    let m = this.made.get(id)
    if (m === undefined) {
      const sample = Object.hasOwn(connections, id) && this.h.listed(id) ? this.find(id) : null
      if (sample === null || sample.detail.state !== STATE.waiting_signin) return null
      m = sample
      this.made.set(id, m)
    }
    if (m.detail.state === STATE.waiting_signin && m.detail.destinations?.mcp === REFUSED.address) {
      rememberReturnRefusal({ slug: m.detail.slug, code: REFUSED.code, reason: null })
    } else if (m.detail.state === STATE.sign_in_again) {
      // A sign-in again (after its app was replaced): a new login, its tools and levels as they were.
      const at = this.h.now()
      m.detail = { ...m.detail, generation: m.detail.generation + 1, state: STATE.live, signedInAt: at, list: { fetchedAt: at, ttlMs: LIST_TTL_MS, complete: true } }
      this.publish(m)
    } else if (m.detail.state === STATE.waiting_signin) {
      const at = this.h.now()
      m.tools = NEW_TOOLS.map(t => ({
        ...t, hubName: `${m.detail.slug}_${t.name}`, mode: 'new', confirmedHash: null, hidden: null,
        start: t.class === 'read' ? 'read' : 'ask',
      }))
      m.detail = { ...m.detail, rev: m.detail.rev + 1, state: STATE.needs_review, signedInAt: at, list: { fetchedAt: at, ttlMs: LIST_TTL_MS, complete: true } }
      this.publish(m)
    }
    return { authorizeUrl: '', host: new URL(m.detail.destinations?.mcp ?? 'https://demo.invalid').host, expiresAt: this.h.now() }
  }

  /** Route 163: its name and what it's for, at the revision read. */
  update(id: string, input: UpdateConnectionInput): ConnectionDetail {
    const m = this.adopted(id)
    if (input.ifRev !== m.detail.rev) throw new AgentError('conflict', 'Someone changed this first.')
    m.detail = { ...m.detail, ...(input.name !== undefined ? { name: input.name } : {}), ...(input.about !== undefined ? { about: input.about } : {}) }
    this.publish(m)
    return m.detail
  }

  /** Route 167: the demo's server lists the same tools again, so nothing changes but when they were checked. */
  check(id: string): ConnectionCheckResult {
    const m = this.adopted(id)
    if (m.detail.state !== STATE.live) throw new AgentError('unavailable', "Its tools can't be checked until it's connected.")
    m.detail = { ...m.detail, list: { fetchedAt: this.h.now(), ttlMs: LIST_TTL_MS, complete: true } }
    this.publish(m)
    return { listed: m.tools.length }
  }

  /**
   * Route 166's registered app, on a sign-in connection: the demo keeps its ID (never a secret). A login it held was the old
   * app's, so it ends: Sign in again once a tool was confirmed, its tools and levels kept, else its first sign-in.
   */
  giveApp(id: string, clientId: string): void {
    const m = this.adopted(id)
    if (m.detail.path !== 'signin') throw new AgentError('invalid', 'Only a tool with a sign-in has an app.')
    const held = m.detail.state !== STATE.waiting_signin && m.detail.state !== STATE.sign_in_again
    const state = !held ? m.detail.state : m.tools.some(t => t.confirmedHash !== null) ? STATE.sign_in_again : STATE.waiting_signin
    m.detail = { ...m.detail, generation: m.detail.generation + 1, state, clientId }
    this.publish(m)
  }

  /** Route 164: the trust is the connection's, at the revision read. */
  setTrusted(id: string, input: ConnectionTrustedInput): ConnectionTrustedResult {
    const m = this.madeFor(id)
    if (input.ifRev !== m.detail.rev) throw new AgentError('conflict', 'Someone changed this first.')
    m.detail = { ...m.detail, rev: m.detail.rev + 1, trusted: input.trusted }
    this.publish(m)
    return { trusted: input.trusted, rev: m.detail.rev }
  }

  /** Route 169: each tool at the level sent, or, for `defaults`, at its start; the connection is live once its tools are confirmed. */
  confirmTools(id: string, input: ConfirmToolsInput): ConfirmToolsResult {
    const m = this.madeFor(id)
    if (input.generation !== m.detail.generation || input.ifRev !== m.detail.rev) throw new AgentError('conflict', 'Someone changed this first.')
    const levels = new Map<string, RawTool['mode']>()
    if ('defaults' in input) { for (const d of input.defaults) { const t = m.tools.find(x => x.name === d.name && x.defHash === d.defHash); if (t?.start != null) levels.set(t.name, t.start) } }
    else for (const t of input.tools) levels.set(t.name, t.mode)
    m.tools = m.tools.map(t => (levels.has(t.name) ? { ...t, mode: levels.get(t.name)!, confirmedHash: t.defHash } : t))
    m.detail = { ...m.detail, rev: m.detail.rev + 1, state: STATE.live }
    this.publish(m)
    return { rev: m.detail.rev }
  }
}
