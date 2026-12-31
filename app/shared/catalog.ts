// The tool catalog: well-known remote MCP servers a brand connects in one click (the Connectors list
// and, later, a card the agent proposes in a chat). One entry per server, read by the browser, the nightly metadata check
// (scripts/catalog-metadata.mjs) and the hub's manifest test (each entry has a manifest for exactly its endpoint,
// hub/connectors/mcp/manifests/). It imports types only, so all three read it as it is.
//
// An entry is the review's word on one server, as read on `source.read`:
// - `endpoint`: the exact MCP endpoint (scheme, host, path), never an origin, as a WHATWG URL's `href`.
// - `signIn`: the login server its protected-resource metadata names and that server's addresses, exactly as its own
//   metadata spells them. Connect reads them again live (hub/connections/detect.ts); the nightly check fails when one
//   moves, so a moved login server is a review, never a quiet change. These hosts are the catalog's egress hosts.
// - `client`: how a sign-in gets a client there: our ID page (CIMD) and registration (DCR) both advertised, the ID page
//   only, or registration only.
// - `seesAsOne`: a server whose sign-in sees what one person can see, so the card says everyone in the brand can use it:
//   every entry connects brand-wide (no personal entry yet).
// - `closed`: the server takes only clients or return addresses its vendor approved (a registered app, an allowlist or
//   a custom build), and Wasim deferred that work until a client needs it (2026-12-09): what the vendor's docs say and
//   what it would take. Such an entry is never listed, and its address, in any spelling (`closedEntryFor`), and the
//   vendor's other addresses for the same server (`alsoAt`) are refused `not_approved` ("isn't available yet") at the
//   Address step (hub/connections/detect.ts) and at a sign-in's start (hub/oauth/flow.ts), before anyone signs in at
//   the vendor. Taken out once the work is done.
// Every catalog connection starts untrusted (the leak guard is on); trust is only ever an Admin's own click, on the
// connect's last step for an entry that receives store data (`receivesStoreData`) or on the tool page.
import type { ToolCategory } from './tool-category.ts'

export const CATALOG_KEYS = [
  'klaviyo', 'notion', 'linear', 'airtable', 'xero', 'canva', 'mailchimp', 'gorgias', 'stripe', 'paypal', 'intercom', 'customerio', 'square',
  'shipbob', 'loopreturns', 'triplewhale', 'higgsfield',
] as const
export type CatalogKey = (typeof CATALOG_KEYS)[number]

export type CatalogEntry = {
  key: CatalogKey
  name: string
  /** The card's one line: what the agent can do with it, plain. */
  line: string
  /** Where the Connectors list files it. */
  category: ToolCategory
  /** Questions to try on its page, about what its line says it does. */
  questions: readonly [string, string, string]
  endpoint: string
  /** The resource its metadata names, when that isn't the endpoint (Airtable's has no path): what the nightly check expects. */
  resource?: string
  signIn: { issuer: string; authorize: string; token: string; registration: string | null }
  client: 'cimd+dcr' | 'cimd' | 'dcr'
  /** The first entries (Klaviyo, Notion, Linear): listed before the rest. */
  first: boolean
  /** The sign-in sees what one person sees, and the brand shares it: the card says so (`SEES_AS_ONE_LINE`). */
  seesAsOne: boolean
  /** The vendor page that names this endpoint, or null when none does (the metadata alone was read), and the day read. */
  source: { url: string | null; read: string; note?: string }
  /** Why the vendor turns Inhouse away today, from its docs, and what it would take: never listed, refused before a sign-in. */
  closed?: string
  /** The vendor's other addresses for this same server (another region, an older transport), from its docs: closed too. */
  alsoAt?: readonly string[]
}

/** The card line on a brand-wide connection whose sign-in is one person's view. */
export const SEES_AS_ONE_LINE = 'Everyone in the brand can use what this sign-in can see.'

const READ = '2026-12-08'
/** The day the e-commerce entries (ShipBob, Loop Returns, Triple Whale) and their metadata were read. */
const READ_STORE = '2026-12-15'

export const CATALOG: readonly CatalogEntry[] = [
  {
    key: 'klaviyo', name: 'Klaviyo', line: 'Email and SMS campaigns, flows, lists and profiles.',
    category: 'marketing', questions: ['How did the last three campaigns do?', 'Which flow brings in the most revenue?', 'Which list grew the most this month?'],
    endpoint: 'https://mcp.klaviyo.com/mcp',
    signIn: { issuer: 'https://mcp.klaviyo.com', authorize: 'https://mcp.klaviyo.com/authorize', token: 'https://mcp.klaviyo.com/token', registration: 'https://mcp.klaviyo.com/register' },
    client: 'cimd+dcr', first: true, seesAsOne: false,
    source: { url: 'https://developers.klaviyo.com/en/docs/connect_to_the_klaviyo_mcp_server', read: READ, note: 'Owner, Admin or Manager role only.' },
  },
  {
    key: 'notion', name: 'Notion', line: 'Pages, databases and comments in your workspace.',
    category: 'team', questions: ['What does our returns policy page say?', 'Which pages changed this week?', "What's still open in our launch database?"],
    endpoint: 'https://mcp.notion.com/mcp',
    signIn: { issuer: 'https://mcp.notion.com', authorize: 'https://mcp.notion.com/authorize', token: 'https://mcp.notion.com/token', registration: 'https://mcp.notion.com/register' },
    client: 'cimd+dcr', first: true, seesAsOne: true,
    source: { url: 'https://developers.notion.com/guides/mcp/get-started-with-mcp', read: READ },
  },
  {
    key: 'linear', name: 'Linear', line: 'Issues, projects and comments.',
    category: 'team', questions: ['Which issues are overdue?', 'What got finished this week?', 'Which projects are behind?'],
    endpoint: 'https://mcp.linear.app/mcp',
    signIn: { issuer: 'https://mcp.linear.app', authorize: 'https://mcp.linear.app/authorize', token: 'https://mcp.linear.app/token', registration: 'https://mcp.linear.app/register' },
    client: 'cimd+dcr', first: true, seesAsOne: false,
    source: { url: 'https://linear.app/docs/mcp', read: READ, note: 'Signing in needs a Linear workspace: a person with none is asked to make one at Linear first. Its docs name no tool, so its tools were classed from a live tools/list through a signed-in connection, 2026-12-31.' },
  },
  {
    // Its resource metadata names the server without the endpoint's path (a same-origin prefix, so the sign-in takes it),
    // and its login server is an issuer with a path.
    key: 'airtable', name: 'Airtable', line: 'Bases, tables and records.',
    category: 'team', questions: ['Which records changed this week?', "What's in our product launch table?", 'Which rows are missing an owner?'],
    endpoint: 'https://mcp.airtable.com/mcp', resource: 'https://mcp.airtable.com',
    signIn: { issuer: 'https://airtable.com/oauth2/v1', authorize: 'https://airtable.com/oauth2/v1/authorize', token: 'https://airtable.com/oauth2/v1/token', registration: 'https://airtable.com/oauth2/v1/register' },
    client: 'cimd+dcr', first: false, seesAsOne: true,
    source: { url: 'https://support.airtable.com/articles/9897799762-using-the-airtable-mcp-server', read: READ, note: 'Enterprise accounts may need an admin to allow it.' },
  },
  {
    key: 'xero', name: 'Xero', line: 'Invoices, bills, contacts and reports. Reads only.',
    category: 'money', questions: ['Which invoices are overdue?', 'Which bills are due this week?', 'What does the profit and loss say for last month?'],
    endpoint: 'https://mcp.xero.com/mcp',
    signIn: { issuer: 'https://mcp.xero.com/', authorize: 'https://mcp.xero.com/oauth/authorize', token: 'https://mcp.xero.com/oauth/token', registration: null },
    client: 'cimd', first: false, seesAsOne: false,
    source: { url: null, read: READ, note: "Xero's pages name only its developer server (api.xero.com/mcp/v1, a registered app). This one was read from its own metadata: our ID page only, no registration." },
    closed: "Its sign-in page turns our ID page away at once (live test 2026-12-09, client_not_accepted): it takes only Xero's own approved clients. Xero's route for others is its developer server, api.xero.com/mcp/v1, with a PKCE app registered in Xero's developer portal: deferred until a client needs Xero (Wasim, 2026-12-09), then a new entry.",
  },
  {
    key: 'canva', name: 'Canva', line: 'Designs, folders, assets and brand templates.',
    category: 'marketing', questions: ['Which designs changed this week?', "What's in our product launch folder?", 'Which brand templates do we have?'],
    endpoint: 'https://mcp.canva.com/mcp',
    signIn: { issuer: 'https://mcp.canva.com', authorize: 'https://mcp.canva.com/authorize', token: 'https://mcp.canva.com/token', registration: 'https://mcp.canva.com/register' },
    client: 'cimd+dcr', first: false, seesAsOne: true,
    source: { url: 'https://www.canva.dev/docs/mcp/verify-integration/', read: READ, note: "Its metadata also lists plain PKCE; the sign-in uses S256 only. Canva's developer docs ask an integration to register an app: the live proof says whether this endpoint takes ours." },
    closed: "It takes our registration, then its sign-in page refuses our return address (live test 2026-12-09, \"Invalid redirect URI\"). Canva's route for an integration (canva.dev/docs/apps/mcp/access) is api.canva.com/connect/v1/mcp with an app made in Canva's Developer Portal and the brand's return address added there: deferred until a client needs Canva (Wasim, 2026-12-09), then a new entry.",
  },
  {
    key: 'mailchimp', name: 'Mailchimp', line: 'Audiences, campaigns and reports.',
    category: 'marketing', questions: ['How did the last three campaigns do?', 'Which segment opens the most emails?', 'How has our audience grown this month?'],
    endpoint: 'https://mcp.mailchimp.com/mcp',
    signIn: { issuer: 'https://oauth.mailchimp.com', authorize: 'https://oauth.mailchimp.com/oauth2/authorize', token: 'https://oauth.mailchimp.com/oauth2/token', registration: 'https://oauth.mailchimp.com/oauth2/register' },
    client: 'cimd+dcr', first: false, seesAsOne: false,
    source: { url: 'https://mailchimp.com/developer/mcp', read: READ },
  },
  {
    key: 'gorgias', name: 'Gorgias', line: 'Tickets, macros, rules and customers.',
    category: 'customers', questions: ['Which tickets have waited longest for a reply?', 'What are customers asking about most this week?', 'Which macros do we use for returns?'],
    endpoint: 'https://mcp.gorgias.com/mcp',
    signIn: { issuer: 'https://mcp.gorgias.com/', authorize: 'https://mcp.gorgias.com/authorize', token: 'https://mcp.gorgias.com/token', registration: 'https://mcp.gorgias.com/register' },
    client: 'dcr', first: false, seesAsOne: false,
    source: { url: 'https://docs.gorgias.com/en-US/connect-your-ai-assistant-to-the-gorgias-mcp-6310546', read: READ, note: "It lists its tools to a request with no credential too; the sign-in still goes only to its endpoint. Its sign-in page asks for the brand's Gorgias subdomain, so the person needs a Gorgias account." },
  },
  {
    // An endpoint with no path, and resource metadata that spells it without the trailing slash; an issuer with a path.
    key: 'stripe', name: 'Stripe', line: 'Payments, customers, refunds and invoices.',
    category: 'money', questions: ['Which payments failed this week?', 'How much did we refund this month?', 'Which invoices are still unpaid?'],
    endpoint: 'https://mcp.stripe.com/',
    signIn: { issuer: 'https://access.stripe.com/mcp', authorize: 'https://access.stripe.com/mcp/oauth2/authorize', token: 'https://access.stripe.com/mcp/oauth2/token', registration: 'https://access.stripe.com/mcp/oauth2/register' },
    client: 'dcr', first: false, seesAsOne: false,
    source: { url: 'https://docs.stripe.com/mcp', read: READ, note: 'A login lasts 14 days at most, then someone signs in again.' },
  },
  {
    key: 'paypal', name: 'PayPal', line: 'Orders, invoices, disputes and transactions.',
    category: 'money', questions: ['Which disputes are open?', 'Which invoices are still unpaid?', 'What came in through PayPal this week?'],
    endpoint: 'https://mcp.paypal.com/mcp',
    signIn: { issuer: 'https://mcp.paypal.com', authorize: 'https://mcp.paypal.com/authorize', token: 'https://mcp.paypal.com/token', registration: 'https://mcp.paypal.com/register' },
    client: 'cimd+dcr', first: false, seesAsOne: false,
    source: { url: 'https://developer.paypal.com/tools/mcp-server/', read: '2026-12-22' },
  },
  {
    key: 'intercom', name: 'Intercom', line: 'Conversations, contacts and help articles.',
    category: 'customers', questions: ['Which conversations have waited longest?', 'What are people asking about most this week?', 'Which help article covers returns?'],
    endpoint: 'https://mcp.intercom.com/mcp',
    signIn: { issuer: 'https://mcp.intercom.com', authorize: 'https://mcp.intercom.com/authorize', token: 'https://mcp.intercom.com/token', registration: 'https://mcp.intercom.com/register' },
    client: 'dcr', first: false, seesAsOne: false,
    source: { url: 'https://developers.intercom.com/docs/guides/mcp', read: READ, note: 'US workspaces. Intercom asks for a return address other than localhost to be allowed first.' },
    closed: "Every return address a client registers is checked against Intercom's allowlist, and only localhost is on it by default (docs read 2026-12-09), so our registration is refused (live test, no_client). Intercom's support, in the docs' Messenger, allows each return address on request: deferred until a client needs Intercom (Wasim, 2026-12-09).",
    // Its docs name the EU server and each one's older SSE address; AU workspaces have no MCP server yet (read 2026-12-09).
    alsoAt: ['https://mcp.intercom.com/sse', 'https://mcp.eu.intercom.com/mcp', 'https://mcp.eu.intercom.com/sse'],
  },
  {
    key: 'customerio', name: 'Customer.io', line: 'Customers, segments, campaigns and messages.',
    category: 'marketing', questions: ['How did the last three campaigns do?', 'Which segment is growing fastest?', 'Which messages went out this week?'],
    endpoint: 'https://mcp.customer.io/mcp',
    signIn: { issuer: 'https://mcp.customer.io', authorize: 'https://mcp.customer.io/oauth2/authorize', token: 'https://mcp.customer.io/oauth2/token', registration: 'https://mcp.customer.io/oauth2/register' },
    client: 'cimd+dcr', first: false, seesAsOne: false,
    source: { url: 'https://docs.customer.io/ai/mcp/get-started/', read: '2026-12-26', note: 'An account admin turns it on first, in Settings > AI.' },
  },
  {
    key: 'square', name: 'Square', line: 'Orders, payments, catalog and customers.',
    category: 'store', questions: ["What were last week's best sellers?", 'How much did we take in payments yesterday?', 'Which customers ordered more than once this month?'],
    endpoint: 'https://mcp.squareup.com/mcp',
    signIn: { issuer: 'https://mcp.squareup.com', authorize: 'https://mcp.squareup.com/authorize', token: 'https://mcp.squareup.com/token', registration: 'https://mcp.squareup.com/register' },
    client: 'dcr', first: false, seesAsOne: false,
    source: { url: 'https://developer.squareup.com/docs/mcp', read: READ },
    closed: "Its registration takes only return addresses on Square's allowlist (docs read 2026-12-09), so ours is refused (live test, no_client). Square's MCP allowlist request form, linked from its docs, adds each return address: deferred until a client needs Square (Wasim, 2026-12-09).",
  },
  {
    // Its login server is an issuer with a path, and its metadata names a revocation endpoint on the same host.
    key: 'shipbob', name: 'ShipBob', line: 'Orders, shipments, inventory, receiving and returns.',
    category: 'store', questions: ["Which orders haven't shipped yet?", "What's running low at ShipBob?", 'How many returns came back this week?'],
    endpoint: 'https://api.shipbob.com/developer-api/mcp',
    signIn: { issuer: 'https://api.shipbob.com/developer-api', authorize: 'https://api.shipbob.com/developer-api/connect/authorize', token: 'https://api.shipbob.com/developer-api/connect/token', registration: 'https://api.shipbob.com/developer-api/connect/register' },
    client: 'dcr', first: false, seesAsOne: false,
    source: { url: 'https://developer.shipbob.com/mcp-server/tools', read: READ_STORE },
  },
  {
    // Its resource metadata is only at the origin's well-known address (none with the endpoint's path).
    key: 'loopreturns', name: 'Loop Returns', line: 'Returns, return policies, workflows and fraud flags.',
    category: 'store', questions: ['Which returns are open right now?', 'Why do customers send things back?', 'Which returns were flagged for fraud?'],
    endpoint: 'https://api.loopreturns.com/mcp',
    signIn: { issuer: 'https://api.loopreturns.com', authorize: 'https://api.loopreturns.com/oauth/authorize', token: 'https://api.loopreturns.com/oauth/token', registration: 'https://api.loopreturns.com/oauth/register' },
    client: 'dcr', first: false, seesAsOne: false,
    source: { url: 'https://docs.loopreturns.com/mcp/overview', read: READ_STORE, note: 'One connection per Loop shop. Loop allows 600 tool calls an hour per person.' },
  },
  {
    // Its resource metadata names its older SSE address, not this endpoint: the manifest pins that resource.
    key: 'triplewhale', name: 'Triple Whale', line: 'Sales, ad spend, ROAS and attribution. Reads only.',
    category: 'marketing', questions: ['What was ROAS last week?', 'Which channel brought in the most sales?', 'How does ad spend compare with last month?'],
    endpoint: 'https://mcp.triplewhale.com/v1/mcp', resource: 'https://mcp.triplewhale.com/sse',
    signIn: { issuer: 'https://mcp.triplewhale.com', authorize: 'https://mcp.triplewhale.com/authorize', token: 'https://mcp.triplewhale.com/token', registration: 'https://mcp.triplewhale.com/register' },
    client: 'dcr', first: false, seesAsOne: false,
    source: { url: 'https://kb.triplewhale.com/en/articles/15656798-triple-whale-mcp', read: READ_STORE, note: 'Needs Moby on the Triple Whale plan (Foundation, Automate or Enterprise). The sign-in asks read access only.' },
  },
  {
    // Its login server is on another host than the endpoint, an issuer with a path.
    key: 'higgsfield', name: 'Higgsfield', line: 'Images, videos and audio, made with your Higgsfield credits.',
    category: 'marketing', questions: ['Make a lifestyle photo of our best seller.', 'Is the last video ready?', 'What would 10 product images cost?'],
    endpoint: 'https://mcp.higgsfield.ai/mcp',
    signIn: { issuer: 'https://higgsfield.ai/_clerk', authorize: 'https://higgsfield.ai/_clerk/oauth/authorize', token: 'https://higgsfield.ai/_clerk/oauth/token', registration: 'https://higgsfield.ai/_clerk/oauth/register' },
    client: 'cimd+dcr', first: false, seesAsOne: true,
    source: { url: 'https://higgsfield.ai/mcp', read: '2026-12-21' },
  },
]

/**
 * The entries whose job is to receive the store's data (an email or messaging tool): the connect's last step offers to
 * trust them with other tools' data already ticked, and the Admin's Done confirms it (Wasim, 2026-12-14). A list of its
 * own, not a field on each entry, so it stays out of the first page's bundle (the entries load with every tool logo).
 */
const RECEIVES_STORE_DATA: readonly CatalogKey[] = ['klaviyo', 'mailchimp', 'customerio']
export const receivesStoreData = (e: CatalogEntry): boolean => RECEIVES_STORE_DATA.includes(e.key)

/** The entry for a catalog key, or null for any other string (a key from a chat or a link is never trusted as one). */
export function catalogEntry(key: string): CatalogEntry | null {
  return CATALOG.find(e => e.key === key) ?? null
}

/** The entry whose endpoint is exactly this address (by its `href`), or null. Never an origin or prefix match. */
export function catalogEntryFor(address: string): CatalogEntry | null {
  let href: string
  try {
    href = new URL(address).href
  } catch {
    return null
  }
  return CATALOG.find(e => e.endpoint === href) ?? null
}

/** An address as the closed check compares it: scheme, lowercased host and port, path without its trailing slashes; no query, no `#` part. */
function spelledPlain(address: string): string | null {
  let u: URL
  try {
    u = new URL(address)
  } catch {
    return null
  }
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`
}

/** The closed entry this address names, in any spelling (`spelledPlain`), at its endpoint or one of its `alsoAt`, or null. */
export function closedEntryFor(address: string, entries: readonly CatalogEntry[] = CATALOG): CatalogEntry | null {
  const plain = spelledPlain(address)
  if (plain === null) return null
  return entries.find(e => e.closed !== undefined && [e.endpoint, ...(e.alsoAt ?? [])].some(a => spelledPlain(a) === plain)) ?? null
}

/**
 * A connection's name: letters, digits, spaces and a few marks ("HubSpot (EU)", "Zapier + Gmail"); no line break, markup,
 * backtick, semicolon or `[ ] { } < >`. The prompt always names a connection with its slug after it, so a comma in a
 * name never splits one name into two. Here rather than in the zod contract: the connect page checks a name with it,
 * and a zod object built in the browser probes `new Function`, which the CSP blocks (shared/contract/jitless.ts).
 */
export const CONNECTION_NAME = /^[\p{L}\p{N}][\p{L}\p{N} .&'()+\/,:-]{0,39}$/u

/** A connection's slug made from a tool's name, as the connect page makes it: a catalog entry's connection is `mcp:<slug>`. */
export const slugOfName = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 24)

const SUFFIX_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789'
/** Four random lower-case letters or digits. */
export function randomSuffix(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(4)), b => SUFFIX_CHARS[b % SUFFIX_CHARS.length]).join('')
}
/** A personal connection's slug: the name's own letters (20 at most) and a random suffix, so it never takes the team's base slug or another person's. A name with no Latin letters or one starting with a digit gets a leading `x` to stay a valid slug. 24 at most. */
export const personalSlugOf = (name: string, suffix: string = randomSuffix()): string => {
  const base = slugOfName(name).slice(0, 20)
  return (/^[a-z]/.test(base) ? base : `x${base}`.slice(0, 20)) + suffix
}

/** The entries a brand is offered: every entry that isn't closed to Inhouse, the first entries before the rest. */
export function listedCatalog(entries: readonly CatalogEntry[] = CATALOG): CatalogEntry[] {
  return entries.filter(e => e.closed === undefined).sort((a, b) => Number(b.first) - Number(a.first))
}

/** Exact endpoints whose reviewed manifest pins OAuth workspace or scopes, so "Use an API key instead" is never offered. */
export const SIGN_IN_ONLY_ENDPOINTS: readonly string[] = ['https://mcp.slack.com/mcp', 'https://mcp.xero.com/mcp', 'https://mcp.triplewhale.com/v1/mcp']

/** True when `endpoint` matches a sign-in-only manifest endpoint exactly (normalized URL href). */
export function isSignInOnlyEndpoint(endpoint: string | null | undefined): boolean {
  if (endpoint === null || endpoint === undefined) return false
  try { return SIGN_IN_ONLY_ENDPOINTS.includes(new URL(endpoint).href) } catch { return false }
}
