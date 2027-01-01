// Known-server manifests. A manifest names one exact MCP endpoint (scheme, host, port, path), never an origin, and
// carries its review's word on that server: settings, tool classes, the tools it hides, the arguments the hub sets on
// every call, the rules an argument must keep, the scopes a sign-in asks and the policies that widen them. It never
// adds a credential or a tool, nor a destination but two: a revocation address the server's metadata leaves out
// (`bearerRevoke`), which only ever receives the connection's own token to end it, and the hosts a tool's pictures and
// videos are fetched from (`mediaHosts`), which never receive a token at all. Everything else it says only narrows: a class only narrows a tool's mode
// (one it doesn't class `read` can't be confirmed a read, connections/snapshot.ts `confirmed`), a hidden tool is never
// stored, listed, confirmed or called, a fixed argument replaces whatever a caller sent, and a rule refuses a call
// before it leaves. Its settings hold across detect, the connection check, the list and every call. Settings use the
// binding's own bounds (index/schemas.ts): at most 20, each a lower-case name and a value of 200 at most.
import type { ToolClass } from '../../../index/contract'
import type { NamedCalls, ToolSpend } from '../../../../shared/spend.ts'

/** A value the hub sets on a call, over the caller's: a JSON scalar or a list of strings. */
export type FixedValue = string | number | boolean | readonly string[]

/** By the server's tool name: each argument the hub sets on every call of that tool. */
export type FixedArgs = Readonly<Record<string, Readonly<Record<string, FixedValue>>>>

/**
 * One argument's rule: a pattern its string must match whole. A bare pattern also requires the argument; an `optional`
 * rule holds only when the caller sends it (an argument the tool may leave out, like a file shared to no channel).
 */
export type ArgRule = string | { pattern: string; optional: true }

/** By the server's tool name: each argument's rule, or the call is refused. */
export type ArgRules = Readonly<Record<string, Readonly<Record<string, ArgRule>>>>

/**
 * What a deployment policy turns on (connectors/mcp/manifests/index.ts `enabledPolicies`): more scopes, tools the
 * manifest hides without it, and rules that replace the manifest's own for the same tool and argument.
 */
export type ManifestPolicy = { scopes: readonly string[]; shows: readonly string[]; rules?: ArgRules }

export type McpManifest = {
  /** The exact endpoint, as a WHATWG URL's `href`. A second endpoint on the same origin is another server. */
  endpoint: string
  /** For example `{ plain_tools: 'yes' }` for a server with its own code mode. */
  settings: Readonly<Record<string, string>>
  /**
   * Each tool the review classed, by the server's own name. A tool it doesn't name is a `write`: Needs approval on
   * connect, and never a read (connections/defaults.ts). Empty: no review yet, so each tool's own hint holds.
   */
  tools: Readonly<Record<string, ToolClass>>
  /**
   * By the server's tool name: a tool that spends the account's balance at the service, and what it makes. `quotedBy`:
   * the server's own read whose answer prices the call. `money` (the `money` helper below): it moves real money instead.
   * A tool named here always asks: it is never a read whatever its hint says, it can't be set to Always allow, and one set so earlier asks again (index.ts `spendOf`).
   */
  spends?: Readonly<Record<string, ToolSpend>>
  /**
   * The server's tools that create, change or delete many records in one call. One yes covers them all, so each always
   * asks, exactly as a tool in `spends` does, and its card says how many records the call holds.
   */
  bulk?: readonly string[]
  /** Of `bulk`: a tool whose list doesn't say how many records change (one entry can be a folder), so its card says no number. */
  uncounted?: readonly string[]
  /**
   * By the server's tool name: a tool that takes many kinds of call, what each one does and which of its inputs is money in
   * the currency's smallest unit (shared/spend.ts). Only how the approval card reads, never what goes out.
   */
  calls?: Readonly<Record<string, NamedCalls>>
  /** Tools the hub drops from every list and refuses by name, unless an enabled policy `shows` one. */
  hidden?: readonly string[]
  /** Arguments the hub sets on every call, over the caller's. A list leaves them out of the schema the model reads. */
  fixed?: FixedArgs
  /**
   * By the server's tool name: the argument that takes a list of search words. A model often calls it `query` or sends
   * one string; where the tool's stored schema declares that argument a list and no `query`, the call is put in that
   * shape before it is checked (index.ts `withWords`). Any other schema is left alone.
   */
  words?: Readonly<Record<string, string>>
  /** Arguments a call must carry as a matching string (index.ts `ruleRefusal`). */
  rules?: ArgRules
  /**
   * By the server's tool name: fields a call may never ask the server to expand into its answer, matched as an expand
   * target's last segment (`number` refuses `number` and `data.number`), wherever the call names one: an `expand`
   * argument at any depth, or an `expand` query parameter in any string (index.ts `expandRefusal`). For a read that
   * returns a secret only when asked by name (Stripe's Issuing card number and CVC).
   */
  refusedExpands?: Readonly<Record<string, readonly string[]>>
  /**
   * A call to any tool of this server may send only the arguments its stored input schema declares (plus its fixed
   * ones); any other is refused before it leaves (index.ts `argRefusal`), so an argument the review never saw can't
   * widen a call.
   */
  declaredArgsOnly?: true
  /**
   * The resource the server's protected-resource metadata names, pinned for a reviewed server. Detect and the sign-in
   * take this exact one besides the endpoint or a same-origin path prefix of it (destinations.ts `resourceCovers`).
   */
  resource?: string
  /**
   * The hosts a link this server's tools return may lead to and still be shown as a link in the chat
   * (shared/protocol/tool-links.ts): the vendor's own signed-in app, per its docs (the page and the date in the
   * manifest's comment). Each an exact lower-case host, or `*.` and a host for a tenant's own subdomain. At most
   * `TOOL_LINK_HOSTS_MAX`. Never this endpoint's host or a sign-in host (they serve consent pages to anyone's app), a
   * site builder's or a payment link's. Absent: none of its links is shown as one.
   */
  linkHosts?: readonly string[]
  /** The scopes a sign-in asks: exactly these, never the server's `scopes_supported`. Absent: the server's word. */
  scopes?: readonly string[]
  /** By policy name: what it adds while this deployment turns it on. */
  policies?: Readonly<Record<string, ManifestPolicy>>
  /** The server speaks only the 2025 protocol: its era is pinned, never probed with `server/discover`. */
  era?: 'legacy'
  /**
   * Slack: the argument a call names a channel by. A call that sends it leaves only once Slack's `conversations.info`,
   * asked with the connection's own token, says that channel is public (a newer private channel can carry a `C` id, so
   * a rule's pattern can't tell): every write, and every read unless `readsPrivateUnder`'s policy is on
   * (connections/call.ts).
   */
  publicChannel?: { arg: string; readsPrivateUnder?: string }
  /**
   * Slack: a sign-in names its workspace (the token answer's `team.id`), and the connection is held to the first one it
   * signed in to: a sign-in to another workspace is refused `workspace_mismatch` and dropped (oauth/flow.ts).
   */
  pinTeam?: true
  /**
   * Slack: its sign-in metadata names no revocation endpoint, so the review names Slack's own (`auth.revoke`): the
   * token sent as a bearer, a JSON `{ ok }` answer, no client authentication. Detect takes it as the binding's `revoke`
   * destination only when the metadata names none (connections/detect.ts), and the hub sends it nothing but the
   * connection's own tokens, to end them: a refused sign-in's, a disconnect's, a remove's (oauth/flow.ts).
   */
  bearerRevoke?: string
  /**
   * The exact hosts this server's results name its pictures and videos on (a vendor's own storage bucket, never a
   * wildcard), each read from a real result and dated in the manifest. The product fetches a file a read named there,
   * with no credential, and saves it to the chat (connections/media.ts, server/egress/media.ts): a presigned address
   * stops working within hours, so the file is kept, never linked. A host not listed is never fetched. On a listed host the same origin and path must
   * be the same file, whatever the query (a poll signs one file anew each time): a host that names files in the query
   * (`/download?id=2`) would have every file after the first taken for it and not saved, so it can't be listed.
   */
  mediaHosts?: readonly string[]
  /**
   * By the server's tool name: where the address of a full file sits, as the last keys on the way to it, dotted
   * (`full_url`, or `results.rawUrl` for a `rawUrl` inside a `results` object; a list adds no key; at most 4). The item
   * a path belongs to is the object holding its first key (here, the one holding `results`). A server gives one picture
   * several ways (a thumbnail, a preview, the full file, an input it echoes back), and the review names the full one, so
   * only it is saved. A read the review doesn't name saves nothing, as does an address on any other path.
   */
  mediaFields?: Readonly<Record<string, readonly string[]>>
  /**
   * By the server's tool name (one `mediaFields` names): the `status` a finished job carries. On such a read an address
   * counts only when the item its path belongs to (the job or the generation) has a `status` of its own with exactly
   * this value. One queued, in progress or failed, or with no status of its own, saves nothing and is never fetched,
   * whatever the objects around it say. A read not named here ignores status.
   */
  mediaDone?: Readonly<Record<string, string>>
}

/** Tools that move real money (a payment, a refund, a transfer, an order that is charged), for `spends`. */
export const money = (...names: string[]): Record<string, ToolSpend> => Object.fromEntries(names.map(n => [n, { makes: 'other', money: true }]))

/**
 * A review's classes written as one list per class, the way a vendor's docs group them. A name in two lists throws when
 * the manifest loads, so a slip can never quietly leave a write classed a read.
 */
export function classes(groups: Readonly<Partial<Record<ToolClass, readonly string[]>>>): Readonly<Record<string, ToolClass>> {
  const out: Record<string, ToolClass> = {}
  for (const [cls, names] of Object.entries(groups) as [ToolClass, readonly string[]][]) {
    for (const name of names) {
      if (Object.hasOwn(out, name)) throw new Error(`manifest: ${name} is classed twice`)
      out[name] = cls
    }
  }
  return out
}
