// The tool registry. buildRegistry runs once per isolate over connectors/index.ts (and, in the test build only, the
// fixture connector) and throws at startup on any malformed module: loud, never half open. listTools and callTool are
// the ReadGateway's logic, kept here as plain functions so the Node project tests them without workerd.
import { z } from 'zod'
import type { CallerScope, CallToolValue, HubError, HubResult, ScriptProposal, ToolInfo, ToolNotListed, WriteToolInfo } from '../index/contract'
import { ACCOUNT_ID, HUB_TOOL_NAME } from '../index/schemas'
import { err, hubError, isHubErrorCode, ok } from '../index/errors'
import type { CodeMode } from '../codemode/types'
import type { ReadProvider } from '../signin/provider'
import { CAP_MESSAGES } from '../codemode/caps'

export type ShopifyReadClient = {
  graphql(document: string, variables?: Record<string, unknown>, apiVersion?: string): Promise<HubResult<{ data: unknown }>>
  /**
   * One of the read provider's own fixed reads, by name (signin/provider.ts `ProtectedRead`): the account's SignIn builds
   * the document from `args`, so no caller's document reaches it. Left out (a stand-in that reads documents only), a tool
   * that needs one answers `not_configured`.
   */
  protectedRead?(name: string, args: unknown): Promise<HubResult<{ data: unknown }>>
}

/** A text part of an MCP tool result. Other part types are dropped at the call and counted. */
export type McpToolResult = { content: { type: 'text'; text: string }[] }

// ---------- Tools connected by address (connections/read.ts builds these) ----------

/** One confirmed read tool of a connection, as the hub lists it: our name (`<slug>_<tool>`), the stored text, the hub's trust. */
export type ConnectionReadTool = { name: string; accountId: string; trusted: boolean; description: string; inputSchema: Record<string, unknown> }

/**
 * A connection's read answer: the text parts, `structuredContent` as JSON, and how many other parts were dropped. When
 * the hub cut the answer to fit, `cutBytes` is the UTF-8 bytes of text left out and no line is put in `texts`: the
 * egress says how much was left out in our own words (server/egress/hub.ts). The egress frames it as outside data
 * (server/egress/hub.ts); nothing here is shaped for the model. `isError`: the tool ran and answered with an error of
 * its own, and `texts` is that error's text (outside data like any answer).
 * `links`: the answer's tool links (shared/protocol/tool-links.ts), each a whole value the server sent, on a host its
 * reviewed manifest names; the product may show one as a link when the assistant writes it exactly.
 * `moreLinks`: the ones past the first `TOOL_LINKS_MAX`, never shown as links, so the product knows every address that is
 * the tool's own.
 */
export type ConnectionReadAnswer = { texts: string[]; structuredContent?: Record<string, unknown>; dropped: number; isError?: true; links?: string[]; moreLinks?: string[]; bytes?: number; media?: ConnectionMedia; pictures?: string[]; cutBytes?: number }

/**
 * The pictures and videos a read named by address (connections/media.ts): the full files' addresses, on the hosts the
 * connection's reviewed manifest lists. The product fetches and saves them (server/egress/media.ts), holding every hop
 * to `hosts`. Beside the answer, never in it: the cut and the model's copy of the answer don't change. `cut`: how many
 * more files the answer named past the most handed on, when it did.
 */
export type ConnectionMedia = { hosts: string[]; urls: string[]; cut?: number }

/**
 * A read's result. `bytes` (a script's read only): the answer bytes the call read off the wire, retries
 * included, before any shaping; on a refusal too.
 */
export type ConnectionReadResult = { ok: true; value: ConnectionReadAnswer } | { ok: false; error: HubError; bytes?: number }

/** A script's read. Only a trusted connection answers it, within what the script has left. */
export type ScriptReadOptions = { trustedOnly?: true; budget?: { bytes: number; ms: number } }

export type ConnectionReads = {
  /** Every live connection's listable read tools; with `name`, only the one connection that name's slug names is asked. */
  list(name?: string): Promise<ConnectionReadTool[]>
  /** One read by our name, inside its connection's object (the confirm, pause, freshness and destination rule hold there). */
  call(name: string, args: Record<string, unknown>, opts?: ScriptReadOptions): Promise<ConnectionReadResult>
  /**
   * The confirmed write tool our name names, from its connection's stored snapshot now (never
   * upstream), or null when the connection doesn't list it as a confirmed write (paused, not live, gone, unconfirmed).
   * Left out (a test stand-in), no connection write is ever proposed.
   */
  writeTool?(name: string): Promise<WriteToolInfo | null>
  /**
   * Why `list(name)` found nothing for a read tool its connection holds (read.ts `whyNotListedOf`), or null. Left out
   * (a test stand-in), the per-call check gives no reason.
   */
  whyNotListed?(name: string): Promise<ToolNotListed | null>
}

/**
 * `codemode` is the hub entry's code mode over env.LOADER, read only by code_run. `gateway` is the
 * ready gateway's own deps, set only on its path (`callReadyTool`) and read only by code_run and code_describe, which
 * reach other tools through it with every check `callReadyTool` and the connection's object make (codemode/tools-binding.ts).
 */
export type ToolContext = {
  shopify: ShopifyReadClient; scope: CallerScope; nowMs: number; codemode?: CodeMode; gateway?: ReadyGatewayDeps
  /**
   * Set only on a call with `propose` (to a tool in PROPOSING_TOOLS). The tool sets `clean` to the
   * writes its script proposed, and only when the script finished cleanly; `callReadyTool` hands them back in their own
   * field. Left null, nothing is proposed.
   */
  proposals?: ProposalSink
  /** Where code_run says how its script's reads went (contract.ts `CallToolValue`). */
  reads?: ReadSink
}

export type ReadSink = { outcomes: CallToolValue['failedReads'] | null }

/** Where a script's proposals land (`clean` stays null unless the script finished cleanly). */
export type ProposalSink = { clean: ScriptProposal[] | null }

/** The only tools a call with `propose` may name. Any other is refused, never run as a plain read. */
export const PROPOSING_TOOLS: ReadonlySet<string> = new Set(['code_run'])

export type ToolDef<I> = {
  name: string
  description: string
  /** The description listed instead while the account's grant holds `scope`, one its connector reads but doesn't require. */
  withScope?: { scope: string; description: string }
  mode: 'read'
  /**
   * Today build 2: `'server'` marks a tool for product server code only (it reads sums, never records). It is never
   * listed to a run or to code mode, and a call from a `run` scope or from code mode is refused as an unknown tool.
   * Left out, any caller may use it.
   */
  audience?: 'server'
  /**
   * Run only while the account's grant holds `scope`, one its connector reads but doesn't require. Under a grant known to
   * lack it, it is listed with `description` instead (what it is for, and which permission the store hasn't given), and a
   * call is refused by that permission's name before any of the account's data is asked for: hidden, the agent couldn't
   * say why.
   */
  needsScope?: { scope: string; description: string }
  /**
   * Its answer names a customer (a name, an email). Listed and run only for a call whose scope says it may read them
   * (contract.ts `customerDetails`), and never by a script: code mode reaches other tools without that word.
   */
  customerDetails?: true
  input: z.ZodType<I>
  run(ctx: ToolContext, input: I): Promise<HubResult<unknown>>
}

/** One connector: its account and scopes (client credentials) and its tools. */
export type ConnectorModule = {
  id: string
  accountId: string
  apiVersion?: string
  scopes: { read: readonly string[]; required: readonly string[] }
  tools: readonly ToolDef<any>[]
  /**
   * The read provider its account signs in and reads through (signin/provider.ts). A client
   * credentials module is configured exactly when its provider reads its settings from env (signin/signin.ts
   * `isConfiguredFrom`); without one it is unconfigured. Code mode carries its host's.
   */
  provider?: ReadProvider
  /**
   * Code mode only: its tools are also listed, and run, while its account isn't configured or ready, as long as a
   * trusted connection lists a read tool now. Run so, the tool's Shopify client refuses with the account's own code, so
   * nothing reaches the account.
   */
  orTrustedConnection?: true
}

/** Every module the registry takes. */
export type HubConnector = ConnectorModule

export type RegisteredTool = {
  name: string
  description: string
  withScope?: { scope: string; description: string }
  /** Read from the module at runtime. buildRegistry admits only 'read'; the gateway checks again (modes may be added). */
  mode: string
  /** `'server'`: product server code only (ToolDef.audience). */
  audience?: 'server'
  /** ToolDef.needsScope and ToolDef.customerDetails. */
  needsScope?: { scope: string; description: string }
  customerDetails?: true
  input: z.ZodType<unknown>
  inputSchema: Record<string, unknown>
  run(ctx: ToolContext, input: unknown): Promise<HubResult<unknown>>
  connector: HubConnector
}

export type Registry = {
  tools: ReadonlyMap<string, RegisteredTool>
  modules: readonly HubConnector[]
}

export const TOOL_NAME = /^[a-z]+(?:_[a-z]+)+$/
export const READ_SCOPE = /^read_[a-z_]+$/
export const MAX_DESCRIPTION = 1024
/** A tool's answer as the model reads it (128 KB, about 32,000 tokens; a connected tool's answer past it is cut, cut.ts). */
export const MAX_RESULT_BYTES = 128 * 1024

function isStrictObject(schema: unknown): boolean {
  if (!(schema instanceof z.ZodObject)) return false
  const catchall = (schema as z.ZodObject)._zod.def.catchall
  return catchall !== undefined && catchall._zod.def.type === 'never'
}

export function buildRegistry(modules: readonly HubConnector[]): Registry {
  const tools = new Map<string, RegisteredTool>()
  const scopesByAccount = new Map<string, string>()
  for (const m of modules) {
    if (typeof m.id !== 'string' || !ACCOUNT_ID.test(m.id)) throw new Error(`hub registry: bad connector id "${String(m.id)}"`)
    if (typeof m.accountId !== 'string' || !ACCOUNT_ID.test(m.accountId)) throw new Error(`hub registry: bad account id in connector "${m.id}"`)
    const read = [...(m.scopes?.read ?? [])]
    const required = [...(m.scopes?.required ?? [])]
    for (const s of [...read, ...required]) {
      if (typeof s !== 'string' || !READ_SCOPE.test(s)) throw new Error(`hub registry: scope "${String(s)}" in connector "${m.id}" isn't read_*`)
    }
    for (const s of required) {
      if (!read.includes(s)) throw new Error(`hub registry: required scope "${s}" in connector "${m.id}" isn't in its read list`)
    }
    if (m.id === 'shopify' && !required.includes('read_returns')) {
      throw new Error('hub registry: the shopify connector must require read_returns')
    }
    // One SignIn per account: every connector naming an account must agree on its scopes, since the grant checks them.
    const scopeKey = JSON.stringify([[...read].sort(), [...required].sort()])
    const seen = scopesByAccount.get(m.accountId)
    if (seen !== undefined && seen !== scopeKey) throw new Error(`hub registry: connectors disagree on the scopes of account "${m.accountId}"`)
    scopesByAccount.set(m.accountId, scopeKey)

    for (const t of m.tools) {
      if (typeof t.name !== 'string' || !TOOL_NAME.test(t.name)) throw new Error(`hub registry: tool name "${String(t.name)}" isn't resource_action`)
      if (tools.has(t.name)) throw new Error(`hub registry: duplicate tool name "${t.name}"`)
      if ((t as { mode: unknown }).mode !== 'read') throw new Error(`hub registry: tool "${t.name}" isn't mode read`)
      if (typeof t.description !== 'string' || t.description.length === 0 || t.description.length > MAX_DESCRIPTION) {
        throw new Error(`hub registry: tool "${t.name}" description must be 1 to ${MAX_DESCRIPTION} characters`)
      }
      if (t.withScope !== undefined) {
        const { scope, description } = t.withScope
        if (!read.includes(scope) || required.includes(scope)) throw new Error(`hub registry: tool "${t.name}" describes itself by "${scope}", not an optional scope of its connector`)
        if (description.length === 0 || description.length > MAX_DESCRIPTION) throw new Error(`hub registry: tool "${t.name}" description with ${scope} must be 1 to ${MAX_DESCRIPTION} characters`)
      }
      if (t.needsScope !== undefined) {
        const { scope, description } = t.needsScope
        if (!read.includes(scope) || required.includes(scope)) throw new Error(`hub registry: tool "${t.name}" needs "${scope}", not an optional scope of its connector`)
        if (typeof description !== 'string' || description.length === 0 || description.length > MAX_DESCRIPTION) throw new Error(`hub registry: tool "${t.name}" description without ${scope} must be 1 to ${MAX_DESCRIPTION} characters`)
      }
      if (t.customerDetails !== undefined && t.customerDetails !== true) throw new Error(`hub registry: tool "${t.name}" customerDetails must be true or left out`)
      if (!isStrictObject(t.input)) throw new Error(`hub registry: tool "${t.name}" input isn't a strict z.object`)
      if (t.audience !== undefined && t.audience !== 'server') throw new Error(`hub registry: tool "${t.name}" audience must be server or left out`)
      let inputSchema: Record<string, unknown>
      try {
        inputSchema = z.toJSONSchema(t.input) as Record<string, unknown>
      } catch {
        throw new Error(`hub registry: tool "${t.name}" input can't convert to JSON Schema`)
      }
      tools.set(t.name, {
        name: t.name,
        description: t.description,
        ...(t.withScope === undefined ? {} : { withScope: t.withScope }),
        mode: t.mode,
        ...(t.audience === undefined ? {} : { audience: t.audience }),
        ...(t.needsScope === undefined ? {} : { needsScope: t.needsScope }),
        ...(t.customerDetails === true ? { customerDetails: true as const } : {}),
        input: t.input,
        inputSchema,
        run: t.run,
        connector: m,
      })
    }
  }
  return { tools, modules }
}

/** The scope lists of the connector that names this account. */
export function scopesFor(registry: Registry, accountId: string): { read: readonly string[]; required: readonly string[] } | null {
  return registry.modules.find(c => c.accountId === accountId)?.scopes ?? null
}

export type GatewayDeps = {
  registry: Registry
  /** Whether a connector's account is configured (Shopify: shop, client id and secret all set). Env only. */
  isConfigured(connector: HubConnector): boolean
  /**
   * The read client for a connector's account (the SignIn stub). Tool code never sees a token. `customerDetails`: the
   * client's fixed reads may read a customer's name and email. Only `runTool` says so, for a tool marked for it on a call
   * whose scope allows it; every other client (a script's too) is refused them by the SignIn.
   */
  shopifyFor(connector: HubConnector, customerDetails?: boolean): ShopifyReadClient
  nowMs(): number
  /** Code mode, set by the hub entry (orchestrator wiring). Absent: code_run is not_configured. */
  codemode?: CodeMode
}

/** What an account's SignIn says about serving its tools now. */
export type Readiness = { ready: true } | { ready: false; code: 'not_configured' | 'paused' }

/** The core's deps plus the per-account readiness. ReadGateway passes these (orchestrator wiring line). */
export type ReadyGatewayDeps = GatewayDeps & {
  /** Asks the account's SignIn: not paused. */
  isReady(accountId: string): Promise<Readiness>
  /**
   * The scopes the account's live grant holds, or null when none is known (no grant yet, a failed one, a status that
   * can't be read). Asks nothing of the account's provider. Absent: none is known. A tool then lists its plain
   * description: a tool that needs a scope is said to lack it only under a grant known to.
   */
  grantedScopes?(accountId: string): Promise<readonly string[] | null>
  /**
   * The same for a call that needs `scope`, asked of the account itself: a grant is made first when it has none, and one
   * that lacks `scope` is asked again once it isn't new, since an Admin may have added the permission. A failure is the
   * grant's own. Absent: a tool that needs a scope is never run.
   */
  grantedFor?(accountId: string, scope: string): Promise<HubResult<{ scopes: readonly string[] }>>
  /** The tools connected by address (index.ts passes connections/read.ts's). Absent: none are listed or run. */
  connections?: ConnectionReads
  /**
   * The accounts the run's person switched off for its turn (index.ts, from the scope's `connectionsOff`). A compiled
   * tool whose account is here reads as not configured: it isn't listed, a call is refused before anything is asked, and
   * code mode (which shares Shopify's account) runs only as it does without Shopify, with `shop.graphql` and
   * `tools.shopify` refused. Absent: none.
   */
  off?: ReadonlySet<string>
  /** This call may read customer details (the scope's `customerDetails`, index.ts). Absent: it may not. */
  customerDetails?: boolean
}

/**
 * The tool name a log line may carry: a registered name, or one a connection's own record held (`heldByConnection`),
 * else a fixed `unknown` (never caller text).
 */
export const toolNameForLog = (registry: Registry, name: string, heldByConnection = false): string => (heldByConnection || registry.tools.has(name) ? name : 'unknown')

/**
 * Whether `scope` may see and call the tool. A server-audience tool is for product server code only: a `run` scope, and
 * code mode (which passes no scope to a listing and refuses by name in tools-binding.ts), never reach it.
 */
export const visibleTo = (t: RegisteredTool, scope: CallerScope | undefined): boolean => t.audience !== 'server' || scope?.kind === 'server'

/** A tool that waits on the account's grant or on the call's word: only the ready gateway can tell whether it is open. */
const gated = (t: RegisteredTool): boolean => t.needsScope !== undefined || t.customerDetails === true

/** A tool that answers customer details, on a call that may not read them: not listed and not run, whatever the grant holds. */
const withheld = (t: RegisteredTool, deps: ReadyGatewayDeps): boolean => t.customerDetails === true && deps.customerDetails !== true

/** Read tools whose connector account is configured. Server-audience tools only for a `server` scope. */
export function listReadTools(deps: GatewayDeps, scope?: CallerScope): ToolInfo[] {
  const out: ToolInfo[] = []
  for (const t of deps.registry.tools.values()) {
    // A gated tool is never listed here: nothing says what the account's grant holds.
    if (t.mode !== 'read' || !deps.isConfigured(t.connector) || !visibleTo(t, scope) || gated(t)) continue
    out.push(compiledInfo(t))
  }
  return out
}

/** A compiled tool as listed: its account is the brand's own, so `trust` is `own`. */
const compiledInfo = (t: RegisteredTool, granted: readonly string[] | null = null): ToolInfo => ({ name: t.name, connector: t.connector.id, description: describedBy(t, granted), inputSchema: t.inputSchema, source: t.connector.accountId, trust: 'own' })

/**
 * A tool's description under a grant. Not known (null): its plain one, since a store may well have given what nothing
 * here can see. Known to lack the scope the tool needs: the one that names that permission, first, since without it
 * nothing else the tool says holds.
 */
const describedBy = (t: RegisteredTool, granted: readonly string[] | null): string => {
  if (granted === null) return t.description
  if (t.needsScope !== undefined && !granted.includes(t.needsScope.scope)) return t.needsScope.description
  return t.withScope && granted.includes(t.withScope.scope) ? t.withScope.description : t.description
}

/** A connection's tool as listed: `connector` and `source` are its account (`mcp:<slug>`), `trust` the hub's record's. */
const connectionInfo = (t: ConnectionReadTool): ToolInfo => ({ name: t.name, connector: t.accountId, description: t.description, inputSchema: t.inputSchema, source: t.accountId, trust: t.trusted ? 'trusted' : 'untrusted' })

/** Runs a read tool. Unknown, not read, unconfigured, bad args and oversize results are results, never throws. */
export async function callReadTool(deps: GatewayDeps, scope: CallerScope, name: string, args: unknown): Promise<HubResult<{ data: unknown }>> {
  const t = deps.registry.tools.get(name)
  // A tool this scope may not see answers as an unknown one: its existence isn't told.
  if (!t || !visibleTo(t, scope) || gated(t)) return err('unknown_tool', TOOL_NAME.test(name) ? name : undefined)
  if (t.mode !== 'read') return err('write_refused', name)
  if (!deps.isConfigured(t.connector)) return err('not_configured', t.connector.id)
  return runTool(deps, scope, t, args)
}

async function runTool(deps: GatewayDeps, scope: CallerScope, t: RegisteredTool, args: unknown, gateway?: ReadyGatewayDeps, sink?: ProposalSink, shopify?: ShopifyReadClient): Promise<HubResult<CallToolValue>> {
  const name = t.name
  const parsed = t.input.safeParse(args)
  if (!parsed.success) return err('invalid_args', name)
  // Customer details only to a tool marked for them, on a call that may read them (`withheld` already refused any other).
  const ctx: ToolContext = { shopify: shopify ?? deps.shopifyFor(t.connector, t.customerDetails === true && gateway?.customerDetails === true), scope, nowMs: deps.nowMs() }
  if (deps.codemode) ctx.codemode = deps.codemode
  // What a tool reaches other tools through (code mode's scripts) never carries the call's word on customer details.
  if (gateway) ctx.gateway = { ...gateway, customerDetails: false }
  if (sink) ctx.proposals = sink
  const reads: ReadSink = { outcomes: null }
  ctx.reads = reads
  const result = await t.run(ctx, parsed.data)
  if (!result.ok) {
    // Rebuilt here from the code alone: a tool's own message could carry upstream text, and it never reaches the runner.
    const code = isHubErrorCode(result.error?.code) ? result.error.code : 'internal'
    const retry = result.error?.retryAfterMs
    // Every message is the code's text and the name; code mode's two cap messages are kept too: fixed strings, compared whole.
    const capHint = code === 'rate_limited' ? CAP_MESSAGES.find(m => result.error.message === hubError('rate_limited', m).message) : undefined
    // So is a tool's own word that its account refused it for the scope it describes itself by: the permission's name is
    // what the agent has to pass on, and the registry checked that scope at startup.
    const lacks = t.withScope !== undefined && code === 'scope_mismatch' && result.error.message === hubError('scope_mismatch', `missing ${t.withScope.scope}`).message ? `missing ${t.withScope.scope}` : undefined
    const detail = capHint ? `${name}; ${capHint}` : lacks ?? name
    return err(code, detail, typeof retry === 'number' && Number.isFinite(retry) && retry >= 0 ? retry : undefined)
  }
  let json: string | undefined
  try {
    json = JSON.stringify(result.value)
  } catch {
    return err('internal')
  }
  if (json !== undefined && new TextEncoder().encode(json).byteLength > MAX_RESULT_BYTES) {
    return err('result_too_large', name)
  }
  // A script's proposals, in their own field and only when it finished cleanly (the tool says so).
  return ok({ data: result.value, ...(sink?.clean ? { proposals: sink.clean } : {}), ...(reads.outcomes ? { failedReads: reads.outcomes } : {}) })
}

/** An account switched off for the turn: as if it weren't set up, so its SignIn isn't asked. */
const SWITCHED_OFF: Readiness = { ready: false, code: 'not_configured' }

/** Readiness once per account for one listing or call. */
async function readinessByAccount(deps: ReadyGatewayDeps, accounts: Iterable<string>): Promise<Map<string, Readiness>> {
  const ids = [...new Set(accounts)]
  const answers = await Promise.all(ids.map(id => (deps.off?.has(id) ? SWITCHED_OFF : deps.isReady(id))))
  return new Map(ids.map((id, i) => [id, answers[i]!]))
}

/** The scopes each account's grant holds (null: not known), asked once per account; an account switched off for the turn isn't asked. */
async function grantedByAccount(deps: ReadyGatewayDeps, accounts: Iterable<string>): Promise<Map<string, readonly string[] | null>> {
  const ids = deps.grantedScopes ? [...new Set(accounts)].filter(id => !deps.off?.has(id)) : []
  return new Map(await Promise.all(ids.map(async id => [id, await deps.grantedScopes!(id)] as const)))
}

/**
 * ReadGateway.listTools: read tools whose account is configured and ready, and
 * code mode's while a trusted connection lists a read tool, whatever its own account's state.
 * Plus each live connection's confirmed read tools (`deps.connections`). With `options.name` (the
 * egress's per-call check) only that tool is looked up: a compiled name asks only its own account, any other name only
 * the one connection its slug names. A connection's tool whose name a compiled tool holds is never listed (the compiled
 * one keeps the name; such a call runs the compiled tool), so a name names one tool.
 */
export async function listReadyTools(deps: ReadyGatewayDeps, options: { name?: string; scope?: CallerScope } = {}): Promise<ToolInfo[]> {
  const name = options.name
  // Today build 2: a server-audience tool is listed only to a `server` scope; code mode passes none, so never sees one.
  const candidates = [...deps.registry.tools.values()].filter(t => t.mode === 'read' && visibleTo(t, options.scope) && (name === undefined || t.name === name))
  const configured = candidates.filter(t => deps.isConfigured(t.connector))
  // The connections' list, read once and started beside readiness (each is a round trip to another region): the whole
  // listing always needs it, and code mode's check needs it whenever its host isn't ready, which readiness hasn't said yet.
  const every = deps.connections && (name === undefined || candidates.some(t => orTrustedConnection(t.connector))) ? deps.connections.list() : null
  // Started before anyone waits on it: a failure is thrown where it is awaited below, never as an unhandled rejection.
  every?.catch(() => undefined)
  const accounts = configured.filter(t => t.withScope || t.needsScope).map(t => t.connector.accountId)
  const [ready, granted] = await Promise.all([readinessByAccount(deps, configured.map(t => t.connector.accountId)), grantedByAccount(deps, accounts)])
  const out: ToolInfo[] = []
  for (const t of candidates) {
    const r = deps.isConfigured(t.connector) ? ready.get(t.connector.accountId) : undefined
    if (!r?.ready) {
      // Code mode without its host, while a trusted connection lists a read tool.
      if (orTrustedConnection(t.connector) && every && trustedReadIn(deps, await every)) out.push(compiledInfo(t))
      continue
    }
    if (withheld(t, deps)) continue
    out.push(compiledInfo(t, granted.get(t.connector.accountId) ?? null))
  }
  if (!deps.connections || (name !== undefined && deps.registry.tools.has(name))) return out
  for (const t of every ? await every : await deps.connections.list(name)) {
    if (deps.registry.tools.has(t.name)) continue
    out.push(connectionInfo(t))
  }
  return out
}

/**
 * ReadGateway.callTool. Before parsing arguments and before any upstream request: an unlisted name answers
 * unknown_tool, an unconfigured or disconnected account not_configured, a paused account paused.
 * code mode (`orTrustedConnection`) runs without its account while a trusted connection lists a read tool.
 */
export async function callReadyTool(deps: ReadyGatewayDeps, scope: CallerScope, name: string, args: unknown, opts: { propose?: boolean } = {}): Promise<HubResult<CallToolValue>> {
  // `propose` is for a script tool only; on any other name it's refused before anything runs.
  if (opts.propose === true && !PROPOSING_TOOLS.has(name)) return err('invalid_args', 'options')
  const asked = deps.registry.tools.get(name)
  // A server-audience tool answers a `run` scope as an unknown tool (listReadyTools never listed it): its existence isn't told.
  const t = asked !== undefined && visibleTo(asked, scope) ? asked : undefined
  if (!t) {
    if (asked !== undefined) return err('unknown_tool', TOOL_NAME.test(name) ? name : undefined)
    // A connection's read tool, run inside its own object (connections/read.ts); anything it doesn't list
    // as a confirmed read now answers unknown_tool there, before any request leaves.
    if (deps.connections && HUB_TOOL_NAME.test(name)) return connectionRead(deps.connections, name, args)
    return err('unknown_tool', TOOL_NAME.test(name) ? name : undefined)
  }
  if (t.mode !== 'read') return err('write_refused', name)
  const sink = opts.propose === true ? { clean: null } : undefined
  // Code mode's check reads the connections' list; started beside readiness, not after it (each is a round trip to
  // another region). With its host ready the list goes unread.
  const every = orTrustedConnection(t.connector) && deps.connections ? deps.connections.list() : null
  // Unread when the host is ready: a failure is thrown where it is awaited below, never as an unhandled rejection.
  every?.catch(() => undefined)
  const r: Readiness = deps.isConfigured(t.connector) ? (await readinessByAccount(deps, [t.connector.accountId])).get(t.connector.accountId)! : { ready: false, code: 'not_configured' }
  if (!r.ready) {
    // Code mode runs without its host while a trusted connection lists a read tool; its Shopify client then
    // refuses with the account's own code, so nothing reaches the account. Otherwise the account's code, as before.
    if (!every || !trustedReadIn(deps, await every)) return err(r.code, t.connector.id)
    const code = r.code
    return runTool(deps, scope, t, args, deps, sink, { graphql: async () => err(code, t.connector.id) })
  }
  // Customer details on a call that may not read them: an unknown tool, as the listing left it out, and before the grant
  // is asked, so such a call reads the same whatever the store gave.
  if (withheld(t, deps)) return err('unknown_tool', name)
  // The grant is asked only for a tool that needs a scope.
  const refused = t.needsScope === undefined ? null : await refusedForScope(deps, t, t.needsScope.scope)
  return refused ?? runTool(deps, scope, t, args, deps, sink)
}

/**
 * A tool that needs a scope, on a call: null when the account's grant holds it. The account is asked first, so a store with
 * no grant yet gets one, a permission an Admin has just added counts, and a failed sign-in answers as itself (its code and
 * the tool's name, as any read's), never as a missing permission. Only a grant that lacks the scope is refused by the
 * permission's name. None of the account's data is asked for on the way.
 */
async function refusedForScope(deps: ReadyGatewayDeps, t: RegisteredTool, scope: string): Promise<HubResult<never> | null> {
  if (!deps.grantedFor) return err('internal', t.name)
  const g = await deps.grantedFor(t.connector.accountId, scope)
  // Rebuilt from the code alone, as runTool does: the grant's own detail never reaches the runner.
  if (!g.ok) return err(isHubErrorCode(g.error?.code) ? g.error.code : 'internal', t.name)
  return g.value.scopes.includes(scope) ? null : err('scope_mismatch', `missing ${scope}`)
}

/** Whether a module's tools may go without its account (code mode's). */
const orTrustedConnection = (c: HubConnector): boolean => c.orTrustedConnection === true

/** A trusted connection's read tool in a connections list, one the registry doesn't shadow (so it is really listed). */
const trustedReadIn = (deps: ReadyGatewayDeps, tools: readonly ConnectionReadTool[]): boolean =>
  tools.some(t => t.trusted && !deps.registry.tools.has(t.name))

/** One connection read: arguments must be an object (the egress sends `{}` for none); the answer is capped as any tool's. */
async function connectionRead(connections: ConnectionReads, name: string, args: unknown): Promise<HubResult<{ data: unknown }>> {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return err('invalid_args', name)
  const r = await connections.call(name, args as Record<string, unknown>)
  if (!r.ok) {
    // Rebuilt from the code alone (as runTool): our name, the oversize hint or a refused argument's name, never a message we didn't write here.
    const code = isHubErrorCode(r.error?.code) ? r.error.code : 'internal'
    const retry = r.error?.retryAfterMs
    const detail = code === 'result_too_large' ? `${name}; ${CONNECTION_TOO_LARGE}` : code === 'invalid_args' ? refusedArgDetail(name, r.error?.message) : name
    return err(code, detail, typeof retry === 'number' && Number.isFinite(retry) && retry >= 0 ? retry : undefined)
  }
  // The cap is on what the model reads: the links and the media ride beside the answer, each bounded by its own count and
  // length (connections/read.ts `ReadAnswerSchema`).
  const { links: _links, moreLinks: _more, media: _media, ...read } = r.value
  if (new TextEncoder().encode(JSON.stringify(read)).byteLength > MAX_RESULT_BYTES) return err('result_too_large', `${name}; ${CONNECTION_TOO_LARGE}`)
  return ok({ data: r.value })
}

/** An argument's name as a refusal may say it: a key the call sent or the tool's schema declares (connections/read.ts checks which). */
export const REFUSED_ARG = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/

/**
 * An `invalid_args` refusal's detail: our tool name, then the argument the connection's object named
 * (`<name>; argument <key>`, read.ts `refusedArgOf`), so the model can fix that one argument. Anything else is the name alone.
 */
export function refusedArgDetail(name: string, message: unknown): string {
  const prefix = `invalid arguments: ${name}; argument `
  if (typeof message !== 'string' || !message.startsWith(prefix)) return name
  const arg = message.slice(prefix.length)
  return REFUSED_ARG.test(arg) ? `${name}; argument ${arg}` : name
}

/** The fixed hint on a connection tool's answer that is over the cap after the cut (connections/read.ts cuts it first). */
export const CONNECTION_TOO_LARGE = 'narrow the search or ask for fewer items'
