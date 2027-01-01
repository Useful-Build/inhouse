// zod mirrors of contract.ts. Every gateway argument is parsed with these at the entrypoint; bad input is
// `invalid_args`. schemas.test.ts asserts each schema's inferred type equals its plain contract type.
import { z } from 'zod'
import { MAX_CALLS } from '../codemode/caps.ts'
import { INLINE_PICTURE_MAX_BYTES, INLINE_PICTURES_MAX } from '../connectors/mcp/inline-pictures.ts'
import { HUB_OPERATIONS } from '../../shared/packs/installed.ts'
import { currencyDigits } from '../../shared/currency-digits.ts'
import { SPEND_MAKES } from '../../shared/spend.ts'
import { TOOL_LINK_MAX_CHARS, TOOL_LINKS_MAX } from '../../shared/protocol/tool-links.ts'
import { CARD_FACTS_CAPS, CLIENT_SOURCES, CONNECTION_CAPS, LOOKUP_STEP, MISSING_SCOPE, SCRIPT_PROPOSALS_MAX, WRITE_RESULT_MAX_BYTES } from './contract.ts'

const id = z.string().min(1).max(200)
/** A caller's request id, as `CallerScope.requestId` takes it: carried on into a connection's own call, for its span. */
export const RequestIdSchema = id

export const InstantSchema = z.strictObject({ iso: z.string(), ms: z.number() })

/** The most accounts a turn can switch off: every connection a brand may have, and its built-in tools (the send's cap, shared `TOOLS_OFF_MAX`). */
export const OFF_MAX = 24

export const CallerScopeSchema = z.discriminatedUnion('kind', [
  // `actingMemberId`: a member id (MemberIdSchema's bound, written out: it's declared below).
  // `connectionsOff`: the account ids switched off for the turn, a connection's (`mcp:<slug>`) or a built-in tool's
  // (`shopify:store`): CONNECTION_ACCOUNT_ID's rule, or ACCOUNT_ID's with its kind and name both present and a kind other
  // than `mcp`, written out since they're declared below.
  z.strictObject({
    kind: z.literal('run'), runId: id, principalId: id, requestId: id, actingMemberId: id.optional(),
    connectionsOff: z.array(z.string().regex(/^(?:mcp:[a-z][a-z0-9]{1,23}|(?!mcp:)[a-z]+:[a-z0-9-]{1,40})$/)).min(1).max(OFF_MAX).optional(),
    // Only `true` says yes: any other value is a refused scope, never read as a no.
    customerDetails: z.literal(true).optional(),
  }),
  z.strictObject({ kind: z.literal('server'), job: id, requestId: id, actingMemberId: id.optional() }),
])

/** Whether `scope` parses as the product server's own: what a server-only gateway method asks first. */
export function serverScope(scope: unknown): boolean {
  const parsed = CallerScopeSchema.safeParse(scope)
  return parsed.success && parsed.data.kind === 'server'
}

export const HubErrorCodeSchema = z.enum([
  'invalid_args',
  'unknown_tool',
  'write_refused',
  'not_configured',
  'credentials_rejected',
  'scope_mismatch',
  'key_unavailable',
  'upstream_unavailable',
  'upstream_rejected',
  'upstream_malformed',
  'upstream_version_mismatch',
  'rate_limited',
  'result_too_large',
  'internal',
  'state_invalid',
  'workspace_mismatch',
  'connect_stale',
  'connect_refused',
  'paused',
  'needs_key',
  'definition_changed',
  'needs_input',
  'leak',
  'client_fault',
  'not_built',
])

export const HubErrorSchema = z.strictObject({
  code: HubErrorCodeSchema,
  message: z.string(),
  retryAfterMs: z.number().optional(),
  step: z.string().regex(LOOKUP_STEP).optional(),
  missingScope: z.string().regex(MISSING_SCOPE).optional(),
})

export const hubResultSchema = <T extends z.ZodType>(value: T) =>
  z.discriminatedUnion('ok', [
    z.strictObject({ ok: z.literal(true), value }),
    z.strictObject({ ok: z.literal(false), error: HubErrorSchema }),
  ])

export const ToolTrustSchema = z.enum(['own', 'trusted', 'untrusted'])

export const ToolInfoSchema = z.strictObject({
  name: z.string(),
  connector: z.string(),
  description: z.string(),
  inputSchema: z.record(z.string(), z.unknown()),
  // The hub account it reads and the hub's word on it.
  source: z.string().optional(),
  trust: ToolTrustSchema.optional(),
})

export const SignInStateSchema = z.enum(['empty', 'active', 'failed', 'disconnected'])

export const AccountStatusSchema = z.strictObject({
  accountId: z.string(),
  state: SignInStateSchema,
  kid: z.string().nullable(),
  expiresAt: InstantSchema.nullable(),
  scopes: z.array(z.string()),
  lastError: z.strictObject({ code: HubErrorCodeSchema, at: InstantSchema }).nullable(),
  paused: z.boolean(),
  kind: z.enum(['client_credentials', 'mcp_runtime']),
  connectedBy: z.string().nullable(),
  connectedAt: InstantSchema.nullable(),
  revokeFailedAt: InstantSchema.nullable(),
  needsReconnect: z.boolean(),
})

/** A Shopify store's handle (`<handle>.myshopify.com` without the domain), as the hub's config parsers take it. */
export const SHOP_HANDLE = /^[a-z0-9][a-z0-9-]{0,59}$/

export const AccountSummarySchema = z.strictObject({
  accountId: z.string(),
  connector: z.string(),
  configured: z.boolean(),
  status: AccountStatusSchema,
  shop: z.string().regex(SHOP_HANDLE).optional(),
  // The write store's currency, ISO 4217.
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  // The permissions the store gave the write app.
  writeScopes: z.array(z.string().regex(/^(read|write)_[a-z_]{1,60}$/)).max(50).optional(),
})

/** A connector id or account id: `shopify`, `shopify:store`. */
export const ACCOUNT_ID = /^[a-z]+(:[a-z0-9-]{1,40})?$/
export const AccountIdSchema = z.string().regex(ACCOUNT_ID)
export const ToolNameSchema = z.string().min(1).max(200)

// ConnectGateway arguments.
export const MemberIdSchema = z.string().min(1).max(200)
/** A state is base64url(accountId) + '.' + base64url(32 bytes); the bound keeps odd input out of the hash. */
export const ConnectStateSchema = z.string().min(3).max(512)
export const AuthCodeSchema = z.string().min(1).max(4096)
export const ConnectErrorSchema = z.string().max(512)

/** A Shopify shop host: `<handle>.myshopify.com`, the handle as parseShopifyConfig takes it (packs/ecommerce-shopify/signin/provider.ts). */
export const SHOP_HOST = /^[a-z0-9][a-z0-9-]{0,59}\.myshopify\.com$/
export const CallToolOptionsSchema = z.strictObject({
  testShopHost: z.string().regex(SHOP_HOST).optional(),
  // A script's proposals and one tool's lookup.
  propose: z.boolean().optional(),
  name: ToolNameSchema.optional(),
})

/** `listTools`'s one option, a tool's name (the egress's per-call check). */
export const ListToolsOptionsSchema = z.strictObject({ name: ToolNameSchema.optional() })

// A script's proposals, in their own field of a call's answer (contract.ts CallToolValue).
export const ScriptProposalSchema = z.strictObject({ tool: ToolNameSchema, args: z.unknown() })
/**
 * The most read names each list of a script's `failedReads` carries. Every name in `worked` must fit, or a failure a
 * rerun cleared is left standing: one per call a script may make, and `graphql`.
 */
export const FAILED_READS_MAX = MAX_CALLS + 1
/** A read's name: a hub tool name, `graphql`, or `graphql:` and a query's short hash. */
export const READ_NAME = /^[a-z][a-z0-9_:]{0,49}$/
const readNames = z.array(z.string().regex(READ_NAME)).max(FAILED_READS_MAX)
export const CallToolValueSchema = z.strictObject({ data: z.unknown(), proposals: z.array(ScriptProposalSchema).max(SCRIPT_PROPOSALS_MAX.proposals).optional(), failedReads: z.strictObject({ failed: readNames, worked: readNames }).optional() })

// The write entrypoint's request and result (contract.ts WriteRequest, WriteResult).
// Built from WRITE_OPERATIONS' one source, shared/packs/installed.ts; schemas.test.ts checks it equals WRITE_OPERATIONS.
export const WriteOperationKeySchema = z.enum(HUB_OPERATIONS)

/** The write operations whose request carries an MCP write's pins. */
export const PINNED_OPERATIONS: readonly string[] = ['mcp.tool.call']

/** A tool definition's hash, SHA-256 in lower-case hex. */
export const DEF_HASH = /^[0-9a-f]{64}$/

export const WriteRequestSchema = z.strictObject({
  actionId: id,
  attempt: z.int().min(1),
  requestId: id,
  accountId: AccountIdSchema,
  // An MCP write's pins, all three or none.
  expect: z.strictObject({
    connectedAtMs: z.int().nonnegative(),
    shop: z.string().regex(SHOP_HANDLE).optional(),
    generation: z.int().min(1).optional(),
    defHash: z.string().regex(DEF_HASH).optional(),
    policyRev: z.int().min(1).optional(),
    authority: z.enum(['switch', 'approval']).optional(),
  }).refine(e => [e.generation, e.defHash, e.policyRev, e.authority].every(v => v === undefined) || [e.generation, e.defHash, e.policyRev, e.authority].every(v => v !== undefined), 'An MCP write pins generation, defHash, policyRev and authority together'),
  operation: WriteOperationKeySchema,
  args: z.unknown(),
  // A batch item, `n` of `of`, at most the ceiling's largest batch (500); the upstream
  // idempotency key (`<actionId>:<n>`).
  item: z.strictObject({ n: z.int().min(1).max(500), of: z.int().min(1).max(500) }).refine(i => i.n <= i.of, 'An item is at most the last one').optional(),
  idempotencyKey: z.string().regex(/^[A-Za-z0-9_:-]{1,200}$/).optional(),
  actingMemberId: MemberIdSchema.optional(),
}).superRefine((r, ctx) => {
  // An MCP write's pins only on an operation that reads them (PINNED_OPERATIONS: `mcp.tool.call`), and always there; on any other operation a request carrying them is refused, `sent: 'no'`.
  const pinned = r.expect.generation !== undefined
  if (pinned !== (PINNED_OPERATIONS as readonly string[]).includes(r.operation)) ctx.addIssue({ code: 'custom', path: ['expect', 'generation'], message: 'Pins only on an operation that reads them' })
})

const utf8Bytes = (t: string): number => new TextEncoder().encode(t).byteLength

/** The most addresses one answer hands on. A poll repeats every file a run has made so far; the product saves the new ones. The files past it are counted (`cut`), so the agent is told. */
export const MEDIA_MAX_URLS = 32
/** The longest address handed on (a presigned one carries a signature and a session token: a few thousand characters). */
export const MEDIA_MAX_URL_CHARS = 4096
/** The media beside an answer, as each hop checks it (the object's answer to the gateway, a write's result). */
export const MediaSchema = z.strictObject({ hosts: z.array(z.string().max(253)).min(1).max(16), urls: z.array(z.string().max(MEDIA_MAX_URL_CHARS)).min(1).max(MEDIA_MAX_URLS), cut: z.int().min(1).optional() })
/** The inline pictures beside an answer, base64, within connectors/mcp/inline-pictures.ts's bounds. A field of their own: `media` needs an address, and an older product skips a field it doesn't know. */
export const PicturesSchema = z.array(z.string().max(Math.ceil(INLINE_PICTURE_MAX_BYTES / 3) * 4)).min(1).max(INLINE_PICTURES_MAX)

export const WriteResultSchema = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), value: z.strictObject({ ref: z.string().max(500), result: z.string().refine(t => utf8Bytes(t) <= WRITE_RESULT_MAX_BYTES, 'result too large').optional(), isError: z.literal(true).optional(), links: z.array(z.string().max(TOOL_LINK_MAX_CHARS)).max(TOOL_LINKS_MAX).optional(), post: z.strictObject({ ts: z.string().max(40), bot: z.boolean() }).optional(), media: MediaSchema.optional(), pictures: PicturesSchema.optional() }) }),
  // A write's `retryAfterMs` is a whole number of milliseconds up to a day (the batch clamps it).
  z.strictObject({ ok: z.literal(false), error: HubErrorSchema.extend({ retryAfterMs: z.int().min(0).max(86_400_000).optional() }), sent: z.enum(['no', 'unknown']) }),
])

// `ConnectGateway.cardFacts` (contract.ts CardFactsRequest, CardFacts). The ids are the
// write operations' own id shapes; the answer's strings are capped (CARD_FACTS_CAPS).
const ORDER_GID = /^gid:\/\/shopify\/Order\/[1-9][0-9]{0,19}$/
/** A variant, or a product or a collection as a whole. */
const VARIANT_GID = /^gid:\/\/shopify\/(?:Product(?:Variant)?|Collection)\/[1-9][0-9]{0,19}$/
/** The most minor units in one refund (the operation's own bound). */
const REFUND_MINOR_MAX = 1_000_000_000
const LINE_GID = /^gid:\/\/shopify\/LineItem\/[1-9][0-9]{0,19}$/
const ITEM_GID = /^gid:\/\/shopify\/InventoryItem\/[1-9][0-9]{0,19}$/
const LOCATION_GID = /^gid:\/\/shopify\/Location\/[1-9][0-9]{0,19}$/
/** Any code a store may hold, on one line (write/ops/discount.ts). */
const DISCOUNT_CODE = /^[^\p{C}\p{Zl}\p{Zp}]{1,100}$/u
const distinct = (ids: string[]) => new Set(ids).size === ids.length

export const CardFactsRequestSchema = z.strictObject({
  accountId: z.literal('shopify:store'),
  expect: z.strictObject({ connectedAtMs: z.int().nonnegative(), shop: z.string().regex(SHOP_HANDLE) }),
  orderIds: z.array(z.string().regex(ORDER_GID)).max(100).refine(distinct, 'Each order once'),
  variantIds: z.array(z.string().regex(VARIANT_GID)).max(100).refine(distinct, 'Each variant once'),
  refund: z.strictObject({
    orderId: z.string().regex(ORDER_GID),
    lines: z.array(z.strictObject({ lineItemId: z.string().regex(LINE_GID), quantity: z.int().min(1).max(1000), restockAs: z.enum(['cancel', 'return']).optional() })).max(50),
    shippingMinor: z.int().min(0).max(REFUND_MINOR_MAX).optional(),
    amount: z.strictObject({ minor: z.int().min(1).max(REFUND_MINOR_MAX), currency: z.string().regex(/^[A-Z]{3}$/).refine(c => currencyDigits(c) !== undefined) }),
    restock: z.boolean(),
  }).optional(),
  discountCode: z.string().regex(DISCOUNT_CODE).optional(),
})

/** `ConnectGateway.cardStock` (contract.ts CardStockRequest). */
export const CardStockRequestSchema = z.strictObject({
  accountId: z.literal('shopify:store'),
  shop: z.string().regex(SHOP_HANDLE),
  inventoryItemId: z.string().regex(ITEM_GID).optional(),
  locationId: z.string().regex(LOCATION_GID),
})

const capped = (bytes: number) => z.string().max(bytes)
export const CardFactsSchema = z.strictObject({
  orders: z.array(z.discriminatedUnion('found', [
    z.strictObject({
      id: z.string().regex(ORDER_GID), found: z.literal(true), name: capped(CARD_FACTS_CAPS.orderName), customer: capped(CARD_FACTS_CAPS.customer).nullable(),
      total: z.strictObject({ amount: z.string().regex(/^-?\d{1,15}(?:\.\d{1,6})?$/), currencyCode: z.string().regex(/^[A-Z]{3}$/) }).nullable(),
    }),
    z.strictObject({ id: z.string().regex(ORDER_GID), found: z.literal(false), outOfReach: z.literal(true).optional() }),
  ])).max(100).nullable(),
  variants: z.array(z.discriminatedUnion('found', [
    z.strictObject({ id: z.string().regex(VARIANT_GID), found: z.literal(true), product: capped(CARD_FACTS_CAPS.product), variant: capped(CARD_FACTS_CAPS.variant), sku: capped(CARD_FACTS_CAPS.sku).nullable() }),
    z.strictObject({ id: z.string().regex(VARIANT_GID), found: z.literal(false) }),
  ])).max(100).nullable(),
  refund: z.strictObject({
    problem: z.enum(['order', 'currency', 'quantity', 'amount_changed', 'transactions', 'restock_part_fulfilled', 'shipping_changed', 'restocked_by_return', 'returns_uncounted', 'return_processed', 'refund_refused']).nullable(),
    suggestedMinor: z.int().min(0).nullable(),
    lines: z.array(z.discriminatedUnion('found', [
      z.strictObject({ id: z.string().regex(LINE_GID), found: z.literal(true), product: capped(CARD_FACTS_CAPS.product), variant: capped(CARD_FACTS_CAPS.variant), sku: capped(CARD_FACTS_CAPS.sku).nullable(), left: z.int().min(0) }),
      z.strictObject({ id: z.string().regex(LINE_GID), found: z.literal(false) }),
    ])).max(50),
    payments: z.array(z.strictObject({ name: capped(CARD_FACTS_CAPS.payment), minor: z.int().min(1).max(REFUND_MINOR_MAX), manual: z.boolean() })).max(10),
  }).optional(),
  discount: z.discriminatedUnion('state', [
    z.strictObject({ state: z.enum(['no_permission', 'missing']) }),
    z.strictObject({
      state: z.enum(['active', 'scheduled', 'ended']), percent: z.number().min(0).max(100).nullable(), endsAtMs: z.int().nullable(),
      uses: z.int().min(0), usageLimit: z.int().min(0).nullable(), shared: z.boolean(),
    }),
  ]).optional(),
})

// ---- Connections by address (contract.ts). Each request is parsed with these at the
// entrypoint; bad input is `invalid_args`. ----

/** A connection's slug: lower case letters and digits, a letter first, 2 to 24 (it starts each tool's `hubName`). */
export const CONNECTION_SLUG = /^[a-z][a-z0-9]{1,23}$/
/** A connection's account id: `mcp:<slug>` (a hub `ACCOUNT_ID`). */
export const CONNECTION_ACCOUNT_ID = /^mcp:[a-z][a-z0-9]{1,23}$/
/**
 * Slugs no connection may take: the compiled connectors' and the hub's own names. The hub also refuses every
 * compiled connector id its registry holds.
 */
export const RESERVED_CONNECTION_SLUGS = ['shopify', 'slack', 'code', 'inhouse', 'member', 'index'] as const
/**
 * An exact https address: no user part, no query, no fragment; a port and a path allowed. Whether it's public is
 * the hub's address check's, not this pattern's.
 */
export const HTTPS_ADDRESS = /^https:\/\/[A-Za-z0-9.-]{1,253}(?::[0-9]{1,5})?(?:\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*)?$/
/**
 * The MCP endpoint's address: an exact https address that may also carry a query (a server's own options, such as
 * `?project_ref=abc&read_only=true`). The query is part of the exact address the destination rule matches; a query
 * naming a secret is refused by the address check (destinations.ts `secretQuery`), never stored.
 */
export const MCP_ADDRESS = /^https:\/\/[A-Za-z0-9.-]{1,253}(?::[0-9]{1,5})?(?:\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*)?(?:\?[A-Za-z0-9._~!$&'()*+,;=:@%/?-]*)?$/
/**
 * A resource-metadata address: an exact https address that may carry a query (RFC 9728 allows one, such as
 * `?tenant=acme`). No other destination but the MCP endpoint takes a query. A query naming a secret is refused by the
 * address check (destinations.ts `secretQuery`), never stored.
 */
export const METADATA_ADDRESS = /^https:\/\/[A-Za-z0-9.-]{1,253}(?::[0-9]{1,5})?(?:\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*)?(?:\?[A-Za-z0-9._~!$&'()*+,;=:@%/?-]*)?$/
const address = z.string().max(2048).regex(HTTPS_ADDRESS)
const mcpAddress = z.string().max(2048).regex(MCP_ADDRESS)
const metadataAddress = z.string().max(2048).regex(METADATA_ADDRESS)
/** Our tool name for a connection's tool: `<slug>_<tool>`, lower case, at most 50. */
export const HUB_TOOL_NAME = /^[a-z][a-z0-9_]{0,49}$/
/**
 * The longest text a listed tool may keep, in characters: its description and its title (snapshot.ts `TOOL_BOUNDS`,
 * record.ts, and the product's mirror in shared/contract/connections.ts, pinned equal by tool-text.test.ts there). Sized for
 * real servers: Slack's own tools explain search syntax and message formats at length.
 */
export const TOOL_TEXT_MAX = { description: 8192, title: 512 } as const
/** A server's own tool name, as the wire carries it (MCP's tool name rule, bounded). */
export const ServerToolNameSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9_.-]+$/)
const ifRev = z.int().min(1).max(999_999_999)
const settings = z.record(z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), z.string().max(200)).refine(r => Object.keys(r).length <= 20, 'At most 20 settings')

export const ConnectionAccountIdSchema = z.string().regex(CONNECTION_ACCOUNT_ID)
export const ConnectionActorSchema = z.strictObject({ memberId: MemberIdSchema })
export const ConnectionStateSchema = z.enum(['waiting_signin', 'waiting_key', 'needs_review', 'live', 'sign_in_again', 'needs_key', 'unavailable'])
export const ConnectionTransportSchema = z.enum(['https', 'connector'])
export const ConnectionPathSchema = z.enum(['none', 'signin', 'key'])
export const ConnectionEraSchema = z.enum(['modern', 'legacy'])
export const ConnectionDestinationsSchema = z.strictObject({
  mcp: mcpAddress,
  metadata: z.array(metadataAddress).max(4),
  issuer: address.nullable(),
  authorize: address.nullable(),
  token: address.nullable(),
  registration: address.nullable(),
  revoke: address.nullable(),
})
export const DetectOutcomeSchema = z.enum(['open', 'signin', 'signin_needs_app', 'key', 'blocked', 'not_mcp'])
export const DetectResultSchema = z.strictObject({
  outcome: DetectOutcomeSchema,
  reason: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/).nullable(),
  era: ConnectionEraSchema.nullable(),
  destinations: ConnectionDestinationsSchema,
  connector: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/).nullable(),
  redirectUri: address.optional(),
  scopes: z.array(z.string().regex(/^[\x21\x23-\x5b\x5d-\x7e]{1,200}$/)).max(40).optional(),
})
export const DetectRequestSchema = z.strictObject({ actor: ConnectionActorSchema, url: mcpAddress })

// ---- The one list of headers a key may never take and a request to a connection may never carry. Here, beside the key place's schema, because the product reads this file too;
// oauth/http.ts `validCredential` and the senders (connections/send.ts) import it from here. ----

/** Set by the transport itself: a key in one would break or forge the request's framing or the MCP headers. */
export const TRANSPORT_HEADERS: readonly string[] = ['accept', 'connection', 'content-length', 'content-type', 'expect', 'host', 'keep-alive', 'last-event-id', 'te', 'transfer-encoding', 'upgrade']
/** Never sent to a connection at all: a cookie, proxy credentials, and anything that claims where a request came from. */
export const NEVER_SENT_HEADERS: readonly string[] = ['cookie', 'forwarded', 'proxy-authorization', 'x-real-ip']
const TRANSPORT_PREFIXES = ['mcp-']
const NEVER_SENT_PREFIXES = ['x-forwarded-']

/** A header no request to a connection carries. */
export function neverSentHeader(name: string): boolean {
  const n = name.toLowerCase()
  return NEVER_SENT_HEADERS.includes(n) || NEVER_SENT_PREFIXES.some(p => n.startsWith(p))
}

/** A header a key may never take (`Authorization` is allowed, with a scheme prefix: schemas.ts checks the prefix). */
export function forbiddenKeyHeader(name: string): boolean {
  const n = name.toLowerCase()
  return TRANSPORT_HEADERS.includes(n) || TRANSPORT_PREFIXES.some(p => n.startsWith(p)) || neverSentHeader(n)
}

/** The first never-sent header a request carries, or null. */
export function firstNeverSent(headers: Headers): string | null {
  for (const [name] of headers) if (neverSentHeader(name)) return name
  return null
}

/**
 * A key's header: a header token, never one on the shared denylist (above: the transport's own
 * headers, any `Mcp-*`, cookies, proxy and forwarding headers); `Authorization` only with a scheme prefix. The
 * prefix has no CR, LF or other control character.
 */
export const ConnectionKeyPlaceSchema = z.strictObject({
  header: z.string().regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/).refine(h => !forbiddenKeyHeader(h), 'Not a header a key may use'),
  prefix: z.string().max(32).regex(/^[\x20-\x7e]*$/),
}).refine(k => k.header.toLowerCase() !== 'authorization' || /^[A-Za-z][A-Za-z0-9-]* $/.test(k.prefix), 'Authorization takes a scheme prefix')
export const ConnectionBindingInputSchema = z.discriminatedUnion('transport', [
  z.strictObject({ transport: z.literal('https'), path: ConnectionPathSchema, destinations: ConnectionDestinationsSchema, key: ConnectionKeyPlaceSchema.optional(), settings }),
  z.strictObject({ transport: z.literal('connector'), connector: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/), settings }),
])
export const PrepareConnectionRequestSchema = z.strictObject({
  actor: ConnectionActorSchema,
  slug: z.string().regex(CONNECTION_SLUG).refine(s => !(RESERVED_CONNECTION_SLUGS as readonly string[]).includes(s), 'A reserved slug'),
  binding: ConnectionBindingInputSchema,
  personal: z.boolean().optional(),
  rebind: z.strictObject({ generation: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) }).optional(),
})
export const ConnectionRefRequestSchema = z.strictObject({ actor: ConnectionActorSchema, accountId: ConnectionAccountIdSchema })
export const ConnectionIconRequestSchema = z.strictObject({ actor: ConnectionActorSchema, accountId: ConnectionAccountIdSchema, hash: z.string().regex(/^[0-9a-f]{16}$/) })
/** `listConnectionTools`: `stored`, the snapshot as it is stored now (no list first); `tool`, that one tool only. */
export const ListToolsRequestSchema = z.strictObject({ actor: ConnectionActorSchema, accountId: ConnectionAccountIdSchema, stored: z.literal(true).optional(), tool: ServerToolNameSchema.optional() })
/** `listConnections`' options: `only` narrows the read to that one connection. */
export const ListConnectionsOptionsSchema = z.strictObject({ only: ConnectionAccountIdSchema.optional() })
export const UpdateConnectionRequestSchema = z.strictObject({
  actor: ConnectionActorSchema,
  accountId: ConnectionAccountIdSchema,
  ifRev,
  settings: settings.optional(),
})
export const SetTrustedRequestSchema = z.strictObject({ actor: ConnectionActorSchema, accountId: ConnectionAccountIdSchema, trusted: z.boolean(), ifRev })
export const ConnectionCredentialSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('key'), key: z.string().min(1).max(4096).regex(/^[\x21-\x7e]+$/) }),
  z.strictObject({ kind: z.literal('client'), clientId: z.string().min(1).max(512).regex(/^[\x21-\x7e]+$/), clientSecret: z.string().min(1).max(4096).regex(/^[\x21-\x7e]+$/).nullable() }),
])
export const SetCredentialRequestSchema = z.strictObject({ actor: ConnectionActorSchema, accountId: ConnectionAccountIdSchema, credential: ConnectionCredentialSchema })
export const ConnectionListFreshnessSchema = z.strictObject({ fetchedAtMs: z.int().nonnegative(), ttlMs: z.int().min(0).max(3_600_000), complete: z.boolean() })
export const ConnectionViewSchema = z.strictObject({
  accountId: ConnectionAccountIdSchema,
  slug: z.string().regex(CONNECTION_SLUG),
  generation: z.int().min(1),
  policyRev: z.int().min(1),
  transport: ConnectionTransportSchema,
  path: ConnectionPathSchema,
  connector: z.string().nullable(),
  destinations: ConnectionDestinationsSchema.nullable(),
  era: ConnectionEraSchema.nullable(),
  settings,
  trusted: z.boolean(),
  paused: z.boolean(),
  state: ConnectionStateSchema,
  list: ConnectionListFreshnessSchema.nullable(),
  owner: MemberIdSchema.nullable(),
  lastError: z.strictObject({ code: HubErrorCodeSchema, atMs: z.int().nonnegative() }).nullable().optional(),
  stepUp: z.array(z.string().min(1).max(200)).max(40).optional(),
  lastReadAtMs: z.int().nonnegative().nullable().optional(),
  signedInAtMs: z.int().nonnegative().nullable().optional(),
  clientId: z.string().min(1).max(512).regex(/^[\x21-\x7e]+$/).nullable().optional(),
  clientSource: z.enum(CLIENT_SOURCES).nullable().optional(),
})
export const ConnectionToolModeSchema = z.enum(['new', 'read', 'write', 'ask', 'off'])
export const ConnectionToolHiddenSchema = z.enum(['changed', 'gone', 'rejected'])
export const ToolRefusalSchema = z.enum(['schema_too_large', 'schema_too_deep', 'schema_too_wide', 'schema_ref', 'schema_shape', 'text_too_long', 'header_rule', 'name'])
export const ToolClassSchema = z.enum(['read', 'write', 'send', 'destructive'])
export const ToolStartSchema = z.enum(['read', 'ask', 'off'])
export const ConnectionToolSchema = z.strictObject({
  name: ServerToolNameSchema,
  hubName: z.string().regex(HUB_TOOL_NAME),
  title: z.string().max(TOOL_TEXT_MAX.title).nullable(),
  description: z.string().max(TOOL_TEXT_MAX.description),
  inputSchema: z.record(z.string(), z.unknown()),
  defHash: z.string().regex(DEF_HASH),
  mode: ConnectionToolModeSchema,
  confirmedHash: z.string().regex(DEF_HASH).nullable(),
  hidden: ConnectionToolHiddenSchema.nullable(),
  readOnlyHint: z.boolean().nullable(),
  class: ToolClassSchema,
  start: ToolStartSchema.nullable(),
  rejectedWhy: ToolRefusalSchema.nullable(),
  added: z.boolean(),
  spends: z.literal(true).optional(),
  bulk: z.literal(true).optional(),
})
export const ConnectionToolsSchema = z.strictObject({
  generation: z.int().min(1),
  policyRev: z.int().min(1),
  list: ConnectionListFreshnessSchema.nullable(),
  manifest: z.boolean(),
  tools: z.array(ConnectionToolSchema).max(CONNECTION_CAPS.snapshotTools),
  notStored: z.int().min(0),
  stale: z.boolean().optional(),
})
export const ConfirmToolsRequestSchema = z.strictObject({
  actor: ConnectionActorSchema,
  accountId: ConnectionAccountIdSchema,
  generation: z.int().min(1),
  ifRev,
  tools: z.array(z.strictObject({ name: ServerToolNameSchema, defHash: z.string().regex(DEF_HASH), mode: z.enum(['read', 'write', 'ask', 'off']) }))
    .min(1).max(CONNECTION_CAPS.snapshotTools).refine(t => new Set(t.map(x => x.name)).size === t.length, 'Each tool once'),
})
export const ApplyDefaultsRequestSchema = z.strictObject({
  actor: ConnectionActorSchema,
  accountId: ConnectionAccountIdSchema,
  generation: z.int().min(1),
  ifRev,
  tools: z.array(z.strictObject({ name: ServerToolNameSchema, defHash: z.string().regex(DEF_HASH) }))
    .min(1).max(CONNECTION_CAPS.snapshotTools).refine(t => new Set(t.map(x => x.name)).size === t.length, 'Each tool once'),
})
export const DefaultsAppliedSchema = z.strictObject({ policyRev: z.int().min(1), read: z.int().min(0), ask: z.int().min(0), off: z.int().min(0) })
export const ConnectionSummarySchema = ConnectionViewSchema.extend({
  tools: z.array(z.strictObject({
    name: ServerToolNameSchema,
    hubName: z.string().regex(HUB_TOOL_NAME),
    title: z.string().max(TOOL_TEXT_MAX.title).nullable(),
    defHash: z.string().regex(DEF_HASH),
    mode: ConnectionToolModeSchema,
    hidden: ConnectionToolHiddenSchema.nullable(),
    added: z.literal(true).optional(),
  })).max(CONNECTION_CAPS.snapshotTools),
  icon: z.string().regex(/^[0-9a-f]{16}$/).optional(),
  iconDue: z.literal(true).optional(),
})
export const WriteToolInfoSchema = z.strictObject({
  accountId: ConnectionAccountIdSchema,
  name: ServerToolNameSchema,
  hubName: z.string().regex(HUB_TOOL_NAME),
  description: z.string().max(TOOL_TEXT_MAX.description),
  inputSchema: z.record(z.string(), z.unknown()),
  defHash: z.string().regex(DEF_HASH),
  generation: z.int().min(1),
  policyRev: z.int().min(1),
  trusted: z.boolean(),
  mode: z.enum(['write', 'ask']),
  reads: z.literal(true).optional(),
  spends: z.strictObject({ makes: z.enum(SPEND_MAKES), quotedBy: z.string().regex(HUB_TOOL_NAME).optional(), money: z.literal(true).optional(), billed: z.literal(true).optional(), maybe: z.literal(true).optional() }).optional(),
  reviewed: z.literal(true).optional(),
  bulk: z.literal(true).optional(),
  uncounted: z.literal(true).optional(),
  calls: z.strictObject({
    by: z.string().max(128), inside: z.string().max(128), does: z.record(z.string(), z.string().max(60)), minor: z.record(z.string(), z.string().max(128)),
    ofCharge: z.array(z.string().max(128)), digits: z.record(z.string(), z.int().min(0).max(4)),
  }).optional(),
})
/** Every `iss` value a sign-in's return carried, in order, or null for none; two or more is a doubled `iss` (refused by the hub). */
export const ReturnIssSchema = z.array(z.string().max(2048)).min(1).max(4).nullable()
/** A return's forwarded field, required (contract.ts `ConnectReturn`). */
export const ConnectReturnSchema = z.strictObject({ iss: ReturnIssSchema })
