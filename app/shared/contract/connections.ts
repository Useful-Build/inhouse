// Connecting a tool by address. What the browser and the product Worker exchange on
// routes 160 to 171. Written out, as the client bundle imports
// nothing from the hub; the type checks at the end keep the closed lists equal to the hub's contract.ts.
// Nothing here carries a credential back: a key or a client secret goes in (route 166) and never comes out.
import { z } from 'zod'
import { InstantSchema } from './common.ts'
import { CONNECTION_NAME } from '../catalog.ts'
import { CONNECTION_TOOLS_MAX, DETECT_SCOPES_MAX, SCOPE_TOKEN } from './connection-limits.ts'
import { RowIfRevSchema } from './permissions.ts'
import type {
  ClientSource, ConnectionEra, ConnectionPath, ConnectionState, ConnectionToolHidden, ConnectionToolMode, ConnectionTransport, DetectOutcome, ToolClass, ToolStart,
} from '../../hub/index/contract.ts'

/** A connection's account id, `mcp:<slug>` (the hub's `CONNECTION_ACCOUNT_ID`): the `:id` of routes 162 to 171. */
export const ConnectionIdSchema = z.string().regex(/^mcp:[a-z][a-z0-9]{1,23}$/)

/**
 * A tool's hub account id, as a send's `connectionsOff` names it: a connection's (`mcp:<slug>`) or a built-in tool's
 * (`shopify:store`, any kind but `mcp`). The hub holds the same rule (its `CallerScopeSchema`).
 */
export const ToolAccountIdSchema = z.string().regex(/^(?:mcp:[a-z][a-z0-9]{1,23}|(?!mcp:)[a-z]+:[a-z0-9-]{1,40})$/)
/** The most accounts one send can switch off: a brand's 20 connections and its built-in tools (the hub's `OFF_MAX`). */
export const TOOLS_OFF_MAX = 24

/** Slugs no connection may take, as the hub's `RESERVED_CONNECTION_SLUGS`. The hub also refuses its connectors' ids. */
export const RESERVED_CONNECTION_SLUGS = ['shopify', 'slack', 'code', 'inhouse', 'member', 'index'] as const
/** Lower case letters and digits, a letter first, 2 to 24: it starts each tool's name. Never reused after a remove. */
export const ConnectionSlugSchema = z.string().regex(/^[a-z][a-z0-9]{1,23}$/)
  .refine(s => !(RESERVED_CONNECTION_SLUGS as readonly string[]).includes(s), 'That name is taken by Inhouse')

/**
 * The connection's name and about line: the only text a browser types here, kept in D1 and shown to the model as
 * our words. The name's characters are `CONNECTION_NAME` (catalog.ts, free of zod so the connect page can use it).
 */
export const ConnectionNameSchema = z.string().regex(CONNECTION_NAME)
export const ConnectionAboutSchema = z.string().regex(/^[\p{L}\p{N} .,&'():;!?/-]{0,160}$/u)

export const ConnectionStateSchema = z.enum(['waiting_signin', 'waiting_key', 'needs_review', 'live', 'sign_in_again', 'needs_key', 'unavailable'])
export const ConnectionTransportSchema = z.enum(['https', 'connector'])
export const ConnectionPathSchema = z.enum(['none', 'signin', 'key'])
export const ConnectionEraSchema = z.enum(['modern', 'legacy'])
export const DetectOutcomeSchema = z.enum(['open', 'signin', 'signin_needs_app', 'key', 'blocked', 'not_mcp'])
export const ConnectionToolModeSchema = z.enum(['new', 'read', 'write', 'ask', 'off'])
export const ConnectionToolHiddenSchema = z.enum(['changed', 'gone', 'rejected'])
/** Why a `rejected` tool can't be used as its server wrote it: the hub's `ToolRefusal` (hub/index/contract.ts). */
export const ToolRefusalSchema = z.enum(['schema_too_large', 'schema_too_deep', 'schema_too_wide', 'schema_ref', 'schema_shape', 'text_too_long', 'header_rule', 'name'])
export type ToolRefusal = z.infer<typeof ToolRefusalSchema>
/** What a tool does: a reviewed manifest's class, else the server's own hint (`read` or `write`). */
export const ToolClassSchema = z.enum(['read', 'write', 'send', 'destructive'])
/** What the defaults set it to on connect: `read` Always allow, `ask` Needs approval, `off` Blocked. */
export const ToolStartSchema = z.enum(['read', 'ask', 'off'])

/** An exact https address: no user part, query or fragment. Whether it's public is the hub's check. */
const AddressSchema = z.string().max(2048).regex(/^https:\/\/[A-Za-z0-9.-]{1,253}(?::[0-9]{1,5})?(?:\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*)?$/)
/** The MCP endpoint's address: as above, and it may carry a query (a server's own options), part of the exact address. */
const McpAddressSchema = z.string().max(2048).regex(/^https:\/\/[A-Za-z0-9.-]{1,253}(?::[0-9]{1,5})?(?:\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*)?(?:\?[A-Za-z0-9._~!$&'()*+,;=:@%/?-]*)?$/)
/** A resource-metadata address: as above, and it may carry a query (RFC 9728 allows one); the hub refuses a secret query. */
const ResourceMetadataAddressSchema = z.string().max(2048).regex(/^https:\/\/[A-Za-z0-9.-]{1,253}(?::[0-9]{1,5})?(?:\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*)?(?:\?[A-Za-z0-9._~!$&'()*+,;=:@%/?-]*)?$/)
/** A tool definition's hash: SHA-256, lower-case hex. */
export const DefHashSchema = z.string().regex(/^[0-9a-f]{64}$/)
/** The server's own tool name, as the wire carries it. */
export const ServerToolNameSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9_.-]+$/)
/** Ours: `<slug>_<tool>`, at most 50. */
const HubToolNameSchema = z.string().regex(/^[a-z][a-z0-9_]{0,49}$/)
const SettingsSchema = z.record(z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), z.string().max(200)).refine(r => Object.keys(r).length <= 20, 'At most 20 settings')

/** Every address a connection may reach, by purpose. The screen names them for the person connecting to confirm. */
export const ConnectionDestinationsSchema = z.object({
  mcp: McpAddressSchema,
  metadata: z.array(ResourceMetadataAddressSchema).max(4),
  issuer: AddressSchema.nullable(),
  authorize: AddressSchema.nullable(),
  token: AddressSchema.nullable(),
  registration: AddressSchema.nullable(),
  revoke: AddressSchema.nullable(),
}).strict()
export type ConnectionDestinations = z.infer<typeof ConnectionDestinationsSchema>

// ---- Route 160: `POST /api/tools/connections/detect` ----
export const DetectInputSchema = z.object({ url: McpAddressSchema }).strict()
/** The most scopes detect names, and one scope's longest spelling (the hub's `MAX_SCOPES` and `SCOPE_TOKEN`). */
export { DETECT_SCOPES_MAX }
/** A scope as the login server spells it (connection-limits.ts, which the connect page reads without zod). */
export const ScopeTokenSchema = z.string().regex(SCOPE_TOKEN)
/**
 * `reason`: one of the fixed codes (`app/shared/connect-reasons.ts` says each in words) when it refuses.
 * `connector`: only on `not_mcp`, the id of the built connector the hub carries for that host: the id route 161 takes, never made from a name.
 * Only on `signin_needs_app` (absent from an older hub): `redirectUri`, the return address the team's app is registered
 * with, and `scopes`, what the sign-in will ask for. The scopes are the server's own words: shown as plain text, never
 * as markup or a link.
 */
export const DetectAnswerSchema = z.object({
  outcome: DetectOutcomeSchema,
  reason: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/).nullable(),
  era: ConnectionEraSchema.nullable(),
  destinations: ConnectionDestinationsSchema,
  connector: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/).nullable(),
  redirectUri: AddressSchema.optional(),
  scopes: z.array(ScopeTokenSchema).max(DETECT_SCOPES_MAX).optional(),
})
export type DetectAnswer = z.infer<typeof DetectAnswerSchema>

// ---- Route 161: `POST /api/tools/connections`: an address, or a built connector ----
/** Where a key goes. The hub checks the header rules again; this is the screen's first check. */
export const ConnectionKeyPlaceSchema = z.object({ header: z.string().regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/), prefix: z.string().max(32).regex(/^[\x20-\x7e]*$/) }).strict()
export const ConnectionBindingSchema = z.discriminatedUnion('transport', [
  z.object({ transport: z.literal('https'), path: ConnectionPathSchema, destinations: ConnectionDestinationsSchema, key: ConnectionKeyPlaceSchema.optional(), settings: SettingsSchema }).strict(),
  z.object({ transport: z.literal('connector'), connector: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/), settings: SettingsSchema }).strict(),
])
export type ConnectionBinding = z.infer<typeof ConnectionBindingSchema>
export const PrepareConnectionInputSchema = z.object({
  slug: ConnectionSlugSchema,
  name: ConnectionNameSchema,
  about: ConnectionAboutSchema,
  binding: ConnectionBindingSchema,
  /**
   * "Only me": the connection is the Admin's own. Only their own runs (their chats, the routines they wrote) list or
   * call it, and only they manage it; any Admin can remove it. Absent or false: "Everyone".
   */
  personal: z.boolean().optional(),
  /**
   * New sign-in details for a connection that exists at this generation (its login server's metadata changed): an Admin
   * reviewed what detect read again and confirms it. Same slug and endpoint, a new generation, every credential dropped.
   */
  rebind: z.object({ generation: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) }).strict().optional(),
}).strict()
export type PrepareConnectionInput = z.infer<typeof PrepareConnectionInputSchema>

// ---- Route 162: `GET /api/tools/connections/:id` (the answer of 161 and 163 too) ----
export const ListFreshnessSchema = z.object({ fetchedAt: InstantSchema, ttlMs: z.number().int().min(0).max(3_600_000), complete: z.boolean() })
export const ClientSourceSchema = z.enum(['saved', 'cimd', 'registered', 'app'])

/**
 * One connection: the hub's word (state, trust, pause, revisions) beside the D1 copy's name and about line. `rev` is the
 * hub's `policyRev`, the `ifRev` of 163, 164 and 169. No credential, ever.
 */
export const ConnectionDetailSchema = z.object({
  id: ConnectionIdSchema,
  slug: ConnectionSlugSchema,
  name: ConnectionNameSchema,
  about: ConnectionAboutSchema,
  generation: z.number().int().min(1),
  rev: z.number().int().min(1),
  transport: ConnectionTransportSchema,
  path: ConnectionPathSchema,
  connector: z.string().nullable(),
  destinations: ConnectionDestinationsSchema.nullable(),
  era: ConnectionEraSchema.nullable(),
  settings: SettingsSchema,
  trusted: z.boolean(),
  paused: z.boolean(),
  state: ConnectionStateSchema,
  list: ListFreshnessSchema.nullable(),
  /** The reader's own personal connection ("Only you"). Absent: everyone's. */
  personal: z.literal(true).optional(),
  /** When its current login began (a sign-in again over a live login keeps it). Absent: never signed in, or an older hub. */
  signedInAt: InstantSchema.optional(),
  /** The hand-registered app's client ID (route 166's `client`), never its secret. Absent: no app registered by hand. */
  clientId: z.string().min(1).max(512).regex(/^[\x21-\x7e]+$/).optional(),
  /** Which client the last saved sign-in used. Absent: not recorded, or an older hub. */
  clientSource: ClientSourceSchema.optional(),
})
export type ConnectionDetail = z.infer<typeof ConnectionDetailSchema>

// ---- Route 163: `PUT /api/tools/connections/:id`. Each field left out stays as it is. ----
export const UpdateConnectionInputSchema = z.object({
  ifRev: RowIfRevSchema,
  name: ConnectionNameSchema.optional(),
  about: ConnectionAboutSchema.optional(),
  settings: SettingsSchema.optional(),
}).strict()
export type UpdateConnectionInput = z.infer<typeof UpdateConnectionInputSchema>

// ---- Route 178: `POST /api/tools/connections/:id/about/draft`: a drafted about line, never saved by this route ----
/**
 * A small model's draft from the connection's tools (server/api/tool-connections/draft-about.ts). Its server wrote the
 * text it came from, so the screen shows it and saves it through route 163 only when the Admin confirms.
 */
export const ConnectionAboutDraftSchema = z.object({ about: ConnectionAboutSchema.min(1) })
export type ConnectionAboutDraft = z.infer<typeof ConnectionAboutDraftSchema>

// ---- Route 164: `PUT /api/tools/connections/:id/trusted` ----
export const ConnectionTrustedInputSchema = z.object({ trusted: z.boolean(), ifRev: RowIfRevSchema }).strict()
export const ConnectionTrustedResultSchema = z.object({ trusted: z.boolean(), rev: z.number().int().min(1) })
export type ConnectionTrustedInput = z.infer<typeof ConnectionTrustedInputSchema>
export type ConnectionTrustedResult = z.infer<typeof ConnectionTrustedResultSchema>

// ---- Route 165: `POST /api/tools/connections/:id/signin/start` ----
/** `host`: the login page's host, which the screen names before the person leaves. */
export const ConnectionSignInStartSchema = z.object({ authorizeUrl: z.string().min(1), host: z.string().min(1).max(253), expiresAt: InstantSchema })
export type ConnectionSignInStart = z.infer<typeof ConnectionSignInStartSchema>

// ---- Route 166: `PUT /api/tools/connections/:id/credential`: write-only, answered 204 ----
/** The body is never logged, audited or echoed. `client`: a hand-registered app. */
export const ConnectionCredentialInputSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('key'), key: z.string().min(1).max(4096).regex(/^[\x21-\x7e]+$/) }).strict(),
  z.object({ kind: z.literal('client'), clientId: z.string().min(1).max(512).regex(/^[\x21-\x7e]+$/), clientSecret: z.string().min(1).max(4096).regex(/^[\x21-\x7e]+$/).nullable() }).strict(),
])
export type ConnectionCredentialInput = z.infer<typeof ConnectionCredentialInputSchema>

// ---- Route 167: `POST /api/tools/connections/:id/check` ----
/** What the check's list changed, as counts only: the hub's `ConnectionCheckChanges` (hub/index/contract.ts). */
export const ConnectionCheckChangesSchema = z.object({
  added: z.number().int().min(0), addedAsk: z.number().int().min(0),
  updated: z.number().int().min(0), updatedAsk: z.number().int().min(0),
  removed: z.number().int().min(0),
})
export type ConnectionCheckChanges = z.infer<typeof ConnectionCheckChangesSchema>
/** `changes`: absent from an older hub, and for a connection that isn't live or that Inhouse builds. */
export const ConnectionCheckResultSchema = z.object({ listed: z.number().int().min(0), changes: ConnectionCheckChangesSchema.optional() })
export type ConnectionCheckResult = z.infer<typeof ConnectionCheckResultSchema>

// ---- Route 168: `GET /api/tools/connections/:id/tools`: the stored snapshot, exactly as the model would read it ----
/** The most tools one connection stores (connection-limits.ts, which the connect page reads without zod). */
export { CONNECTION_TOOLS_MAX }
/**
 * The longest description and title a stored tool keeps, in characters: the hub's `TOOL_TEXT_MAX` (hub/index/schemas.ts),
 * written out (tool-text.test.ts pins them equal): a lower cap here would refuse a whole hub answer (route 168, the write list).
 */
export const TOOL_TEXT_MAX = { description: 8192, title: 512 } as const
export const ConnectionToolSchema = z.object({
  name: ServerToolNameSchema,
  hubName: HubToolNameSchema,
  title: z.string().max(TOOL_TEXT_MAX.title).nullable(),
  description: z.string().max(TOOL_TEXT_MAX.description),
  /** Absent in a brief answer (`?brief=1`): the tool's own read (`?tool=`) carries it. */
  inputSchema: z.record(z.string(), z.unknown()).optional(),
  defHash: DefHashSchema,
  mode: ConnectionToolModeSchema,
  confirmedHash: DefHashSchema.nullable(),
  hidden: ConnectionToolHiddenSchema.nullable(),
  /** The server's own read-only label: a hint, never the authority. */
  readOnlyHint: z.boolean().nullable(),
  class: ToolClassSchema,
  /** Null for a tool that can't be confirmed now (`changed`, `gone`, `rejected`). */
  start: ToolStartSchema.nullable(),
  /** Why a `rejected` tool is; null when it isn't, or when it was rejected before reasons were kept. Absent from an older hub. */
  rejectedWhy: ToolRefusalSchema.nullable().optional(),
  /** The server added it after connect and the hub set it to Needs approval: no admin has set its level yet. Absent from an older hub. */
  added: z.boolean().optional(),
  /** It spends the brand's balance at the service, so it always asks: Always allow is refused. Absent: the review doesn't say so. */
  spends: z.literal(true).optional(),
  /** It changes many records in one call, so it always asks: Always allow is refused. Absent: the review doesn't say so. */
  bulk: z.literal(true).optional(),
})
export type ConnectionTool = z.infer<typeof ConnectionToolSchema>
export const ConnectionToolsAnswerSchema = z.object({
  generation: z.number().int().min(1),
  rev: z.number().int().min(1),
  list: ListFreshnessSchema.nullable(),
  /** The classes are a reviewed manifest's; false: each tool describes itself. */
  manifest: z.boolean(),
  tools: z.array(ConnectionToolSchema).max(CONNECTION_TOOLS_MAX),
  /** How many tools the server listed past what one connection stores (they aren't shown or usable). Absent from an older hub. */
  notStored: z.number().int().min(0).optional(),
  /** Only on a stored read (`?stored=1`): the list is old enough that a read without it lists the server again. */
  stale: z.boolean().optional(),
})
/**
 * Route 168's query. `stored`: the snapshot as it is stored, at once, with `stale`. `brief`: no tool carries its
 * `inputSchema`. `tool`: that one tool only (none when the connection doesn't hold it).
 */
export const ConnectionToolsQuerySchema = z.object({ stored: z.literal('1').optional(), brief: z.literal('1').optional(), tool: ServerToolNameSchema.optional() }).strict()
export type ConnectionToolsAnswer = z.infer<typeof ConnectionToolsAnswerSchema>

// ---- Route 169: `PUT /api/tools/connections/:id/tools` ----
/**
 * Each tool by name and mode, or `defaults`: on connect, every tool the page showed (by name and the hash it saw) takes
 * the start the hub showed with it (route 168's `start`). The hub decides either way.
 */
export const ConfirmToolsInputSchema = z.union([
  z.object({
    generation: z.number().int().min(1),
    ifRev: RowIfRevSchema,
    tools: z.array(z.object({ name: ServerToolNameSchema, defHash: DefHashSchema, mode: z.enum(['read', 'write', 'ask', 'off']) }).strict())
      .min(1).max(CONNECTION_TOOLS_MAX).refine(t => new Set(t.map(x => x.name)).size === t.length, 'Each tool once'),
  }).strict(),
  z.object({
    generation: z.number().int().min(1),
    ifRev: RowIfRevSchema,
    defaults: z.array(z.object({ name: ServerToolNameSchema, defHash: DefHashSchema }).strict())
      .min(1).max(CONNECTION_TOOLS_MAX).refine(t => new Set(t.map(x => x.name)).size === t.length, 'Each tool once'),
  }).strict(),
])
export type ConfirmToolsInput = z.infer<typeof ConfirmToolsInputSchema>
export const ConfirmToolsResultSchema = z.object({ rev: z.number().int().min(1) })
export type ConfirmToolsResult = z.infer<typeof ConfirmToolsResultSchema>

// ---- Route 171: `DELETE /api/tools/connections/:id` ----
/** `revoked: false`: the login couldn't be revoked at its source (an Admin removes the app there too). */
export const RemoveConnectionResultSchema = z.object({ revoked: z.boolean() })

// ---- The closed lists equal the hub's, both ways (a typecheck failure otherwise) ----
type Same<A, B> = [A, B] extends [B, A] ? true : never
const sameLists: [
  Same<z.infer<typeof ConnectionStateSchema>, ConnectionState>,
  Same<z.infer<typeof ConnectionTransportSchema>, ConnectionTransport>,
  Same<z.infer<typeof ConnectionPathSchema>, ConnectionPath>,
  Same<z.infer<typeof ConnectionEraSchema>, ConnectionEra>,
  Same<z.infer<typeof DetectOutcomeSchema>, DetectOutcome>,
  Same<z.infer<typeof ConnectionToolModeSchema>, ConnectionToolMode>,
  Same<z.infer<typeof ConnectionToolHiddenSchema>, ConnectionToolHidden>,
  Same<z.infer<typeof ToolClassSchema>, ToolClass>,
  Same<z.infer<typeof ToolStartSchema>, ToolStart>,
  Same<z.infer<typeof ClientSourceSchema>, ClientSource>,
] = [true, true, true, true, true, true, true, true, true, true]
void sameLists
