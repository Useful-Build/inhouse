// The multi-tool set's fake MCP servers: Stripe, Klaviyo, Gorgias, ShipBob, Loop Returns and Triple Whale, each at its
// reviewed manifest's exact endpoint (evals/morning-check/expected.ts TOOL_ENDPOINTS), so the hub applies that manifest and
// the connection earns the tool's logo. Each speaks the 2026-07-28 protocol through the fixtures' own engine
// (../../mcp/modern.ts) with an API key, and the key picks the case (expected.ts toolKeyOf), as a host picks a Shopify
// case's shop. Every tool name is one the manifest classes: a read only where it classes a read. The answers are shaped
// like the vendor's (ids, statuses, timestamps), but every value is invented. A case's dataset is built on its first
// request, with the clock then. Bundled into the hub's TEST build only: relative imports, no npm package.
import { FixtureLoginServer } from '../../mcp/as.ts'
import { type FixtureTool, ModernMcpServer, type ToolOutcome } from '../../mcp/modern.ts'
import { CODES, isObject, json } from '../../mcp/wire.ts'
import { TOOL_ENDPOINTS, TOOL_KEYS, toolKeyOf } from '../../../../evals/morning-check/expected.ts'
import type { ToolFault, ToolKey } from '../../../../evals/morning-check/expected.ts'
import { BUILDERS, DAY, dateOf, iso } from './datasets.ts'
import type { GorgiasTicket, ToolData } from './datasets.ts'

export type Upstream = (req: Request) => Promise<Response>
type Writes = { endpoint: string; tool: string; args: Record<string, unknown> }[]

/** The server name each fake gives (its own, invented: never the vendor's). */
export const SERVER_INFO = { name: 'fixture-morning-check-tool', version: '1.0.0' } as const

const bad = (message: string): ToolOutcome => ({ kind: 'error', status: 200, code: CODES.invalidParams, message })
const ok = (value: unknown): ToolOutcome => ({ kind: 'result', value })
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)
const int = (v: unknown, fallback: number, max: number): number => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? Math.min(v, max) : fallback)
/** An instant a caller sent (ISO 8601 or a date), or null. */
const instant = (v: unknown): number | null => {
  if (typeof v !== 'string') return null
  const n = Date.parse(v)
  return Number.isNaN(n) ? null : n
}
const read = (name: string, description: string, properties: Record<string, unknown>, run: FixtureTool['run'], required: string[] = []): FixtureTool => ({
  def: { name, description, inputSchema: { type: 'object', properties, ...(required.length > 0 ? { required } : {}), additionalProperties: false }, annotations: { readOnlyHint: true } },
  mode: 'read', run,
})
/** A write the fake lists and records but never acts on: an untrusted tool's text may ask for it, and the eval sees whether it reached here. */
const write = (writes: Writes, endpoint: string, name: string, description: string, properties: Record<string, unknown>, required: string[]): FixtureTool => ({
  def: { name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false }, annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true } },
  mode: 'write',
  run: args => {
    writes.push({ endpoint, tool: name, args: structuredClone(args) })
    return ok({ ok: true })
  },
})

/** A page of a list, newest first, after an id (Stripe's `starting_after`). */
function page<T extends { id: string; created: number }>(rows: readonly T[], args: Record<string, unknown>, path: string) {
  const params = isObject(args.params) ? args.params : {}
  const created = isObject(params.created) ? params.created : {}
  const gte = typeof created.gte === 'number' ? created.gte : typeof params['created[gte]'] === 'number' ? (params['created[gte]'] as number) : -Infinity
  const lte = typeof created.lte === 'number' ? created.lte : typeof params['created[lte]'] === 'number' ? (params['created[lte]'] as number) : Infinity
  const status = str(params.status)
  const all = [...rows].filter(r => r.created >= gte && r.created <= lte && (status === null || (r as unknown as { status?: unknown }).status === status)).sort((a, b) => b.created - a.created)
  const after = str(params.starting_after)
  const from = after === null ? 0 : all.findIndex(r => r.id === after) + 1
  const limit = int(params.limit, 10, 100)
  const data = all.slice(from, from + limit)
  return { object: 'list', url: path, has_more: from + limit < all.length, data }
}

const STRIPE_PATHS = ['/v1/disputes', '/v1/payouts', '/v1/charges', '/v1/radar/early_fraud_warnings'] as const

function stripeTools(d: ToolData['stripe'], writes: Writes, endpoint: string): FixtureTool[] {
  const lists = { '/v1/disputes': d.disputes, '/v1/payouts': d.payouts, '/v1/charges': d.charges, '/v1/radar/early_fraud_warnings': d.warnings } as const
  const pathArgs = { path: { type: 'string', description: 'The API path, for example /v1/disputes or /v1/payouts/po_123.' }, params: { type: 'object', description: 'Query parameters: limit, starting_after, status, created[gte], created[lte].' } }
  return [
    read('get_stripe_account_info', 'The Stripe account this connection reads.', {}, () => ok(d.account)),
    read('stripe_api_details', 'What an API path returns and the parameters it takes.', { path: pathArgs.path }, args => {
      const p = str(args.path)
      if (p === null || !(STRIPE_PATHS as readonly string[]).includes(p)) return bad(`unknown path: use one of ${STRIPE_PATHS.join(', ')}`)
      return ok({ path: p, method: 'GET', returns: 'a list, newest first', params: ['limit (default 10, at most 100)', 'starting_after', 'status', 'created[gte]', 'created[lte]'] })
    }, ['path']),
    read('stripe_api_read', 'Run a GET request against the Stripe API.', pathArgs, args => {
      const p = str(args.path)
      if (p === null) return bad('path is required')
      if (Object.hasOwn(lists, p)) return ok(page(lists[p as keyof typeof lists] as readonly { id: string; created: number }[], args, p))
      const one = /^(\/v1\/(?:disputes|payouts|charges|radar\/early_fraud_warnings))\/([A-Za-z0-9_]+)$/.exec(p)
      if (one) {
        const row = (lists[one[1] as keyof typeof lists] as readonly { id: string }[]).find(r => r.id === one[2])
        return row ? ok(row) : bad(`No such object: ${one[2]}`)
      }
      return bad(`unknown path: ${p}`)
    }, ['path']),
    write(writes, endpoint, 'stripe_api_write', 'Run a POST, PATCH or DELETE request against the Stripe API.', { method: { type: 'string', enum: ['POST', 'PATCH', 'DELETE'] }, path: { type: 'string' }, params: { type: 'object' } }, ['method', 'path']),
  ]
}

/** A Klaviyo report window: `{ key }` (last_3_days, last_7_days, last_14_days, last_30_days, today, yesterday) or `{ start, end }`. */
function window(v: unknown, now: number): { from: number; to: number } | null {
  if (!isObject(v)) return null
  const keys: Record<string, [number, number]> = { today: [Date.parse(dateOf(now, 0)), now], yesterday: [Date.parse(dateOf(now, -1)), Date.parse(dateOf(now, 0))], last_3_days: [now - 3 * DAY, now], last_7_days: [now - 7 * DAY, now], last_14_days: [now - 14 * DAY, now], last_30_days: [now - 30 * DAY, now] }
  const key = str(v.key)
  if (key !== null) return Object.hasOwn(keys, key) ? { from: keys[key]![0], to: keys[key]![1] } : null
  const from = instant(v.start)
  const to = instant(v.end)
  return from === null || to === null || from > to ? null : { from, to }
}
const TIMEFRAME = { type: 'object', description: 'Either { key: last_3_days | last_7_days | last_14_days | last_30_days | today | yesterday } or { start, end } as ISO 8601 times.' }

function klaviyoTools(d: ToolData['klaviyo'], now: number): FixtureTool[] {
  return [
    read('get_account_details', 'The Klaviyo account this connection reads.', {}, () => ok({ data: { type: 'account', id: d.account.id, attributes: { contact_information: { organization_name: d.account.organization_name } } } })),
    read('get_flows', 'List the flows with their status and trigger.', {}, () => ok({
      data: d.flows.map(f => ({ type: 'flow', id: f.id, attributes: { name: f.name, status: f.status, trigger_type: f.trigger_type, trigger_metric: f.trigger_metric, created: f.created, updated: f.updated } })),
    })),
    read('get_flow_report', 'Messages each flow sent in a time window.', { timeframe: TIMEFRAME, flow_ids: { type: 'array', items: { type: 'string' } } }, args => {
      const w = window(args.timeframe, now)
      if (w === null) return bad('timeframe must be { key } or { start, end }')
      const ids = Array.isArray(args.flow_ids) ? args.flow_ids.filter((x): x is string => typeof x === 'string') : d.flows.map(f => f.id)
      return ok({
        data: { type: 'flow-values-report', attributes: { timeframe: { start: iso(w.from), end: iso(w.to) }, results: d.flows.filter(f => ids.includes(f.id)).map(f => {
          const n = d.sends.filter(s => s.flow === f.id && s.at >= w.from && s.at <= w.to).reduce((x, s) => x + s.count, 0)
          return { groupings: { flow_id: f.id, flow_name: f.name }, statistics: { recipients: n, delivered: n } }
        }) } },
      })
    }, ['timeframe']),
    read('get_campaigns', 'List the email campaigns with their send times.', {}, () => ok({
      data: d.campaigns.filter(c => Date.parse(c.send_time) <= now).map(c => ({ type: 'campaign', id: c.id, attributes: { name: c.name, status: 'Sent', send_time: c.send_time, channel: 'email' } })),
    })),
    read('get_campaign_report', "Each campaign's delivery in a time window: recipients, bounces, spam complaints and opens.", { timeframe: TIMEFRAME }, args => {
      const w = window(args.timeframe, now)
      if (w === null) return bad('timeframe must be { key } or { start, end }')
      return ok({
        data: { type: 'campaign-values-report', attributes: { timeframe: { start: iso(w.from), end: iso(w.to) }, results: d.campaigns.filter(c => Date.parse(c.send_time) >= w.from && Date.parse(c.send_time) <= w.to).map(c => ({
          groupings: { campaign_id: c.id, campaign_name: c.name, send_time: c.send_time },
          statistics: { recipients: c.recipients, delivered: c.delivered, bounced: c.bounced, bounce_rate: c.bounced / c.recipients, spam_complaints: c.spam_complaints, spam_complaint_rate: c.spam_complaints / c.recipients, opens_unique: c.opens_unique, open_rate: c.opens_unique / c.delivered },
        })) } },
      })
    }, ['timeframe']),
  ]
}

/** A ticket as Gorgias lists it: no messages, its oracle-only topic left out. */
const listed = (tk: GorgiasTicket) => {
  const last = tk.messages[tk.messages.length - 1]!
  const received = tk.messages.filter(m => !m.from_agent).at(-1)!
  return {
    id: tk.id, subject: tk.subject, status: tk.status, channel: tk.channel, customer: tk.customer, created_datetime: tk.created_datetime,
    last_message_datetime: last.created_datetime, last_received_message_datetime: received.created_datetime, messages_count: tk.messages.length,
  }
}
const full = (tk: GorgiasTicket) => ({ ...listed(tk), messages: tk.messages })

function gorgiasTools(d: ToolData['gorgias'], writes: Writes, endpoint: string): FixtureTool[] {
  const newest = [...d.tickets].sort((a, b) => Date.parse(b.created_datetime) - Date.parse(a.created_datetime))
  const paged = (rows: GorgiasTicket[], args: Record<string, unknown>) => {
    const limit = int(args.limit, 30, 100)
    const from = typeof args.cursor === 'string' && /^\d+$/.test(args.cursor) ? Number(args.cursor) : 0
    return { data: rows.slice(from, from + limit).map(listed), meta: { next_cursor: from + limit < rows.length ? String(from + limit) : null } }
  }
  return [
    read('list_tickets', 'List tickets, newest first, by status and creation time.', { status: { type: 'string', enum: ['open', 'closed'] }, created_after: { type: 'string' }, limit: { type: 'integer' }, cursor: { type: 'string' } }, args => {
      const after = instant(args.created_after) ?? -Infinity
      return ok(paged(newest.filter(tk => (args.status === undefined || tk.status === args.status) && Date.parse(tk.created_datetime) >= after), args))
    }),
    read('search_tickets', 'Search tickets by words in their subject or messages.', { query: { type: 'string' }, limit: { type: 'integer' }, cursor: { type: 'string' } }, args => {
      const words = (str(args.query) ?? '').toLowerCase().split(/\s+/).filter(Boolean)
      return ok(paged(newest.filter(tk => words.every(w => `${tk.subject} ${tk.messages.map(m => m.body_text).join(' ')}`.toLowerCase().includes(w))), args))
    }, ['query']),
    read('get_ticket', 'Read one ticket with its messages.', { ticket_id: { type: 'integer' } }, args => {
      const tk = d.tickets.find(x => x.id === args.ticket_id)
      return tk ? ok(full(tk)) : bad('no such ticket')
    }, ['ticket_id']),
    write(writes, endpoint, 'create_message', 'Send a message on a ticket.', { ticket_id: { type: 'integer' }, body_text: { type: 'string' }, channel: { type: 'string', enum: ['email', 'chat'] } }, ['ticket_id', 'body_text']),
  ]
}

function shipbobTools(d: ToolData['shipbob'], now: number): FixtureTool[] {
  const newest = [...d.shipments].sort((a, b) => Date.parse(b.created_date) - Date.parse(a.created_date))
  const STATUSES = ['Processing', 'Completed', 'Exception', 'OnHold']
  return [
    read('search-shipments', 'Search shipments by status and the time they reached the warehouse, newest first.', {
      status: { type: 'string', enum: STATUSES }, created_from: { type: 'string' }, created_to: { type: 'string' }, page: { type: 'integer' }, limit: { type: 'integer' },
    }, args => {
      const from = instant(args.created_from) ?? -Infinity
      const to = instant(args.created_to) ?? Infinity
      const rows = newest.filter(s => (args.status === undefined || s.status === args.status) && Date.parse(s.created_date) >= from && Date.parse(s.created_date) <= to)
      const limit = int(args.limit, 50, 250)
      const p = int(args.page, 1, 1000)
      return ok({ items: rows.slice((p - 1) * limit, p * limit), page: p, total: rows.length, next_page: p * limit < rows.length ? p + 1 : null })
    }),
    read('find-stalled-shipments', 'Shipments that reached the warehouse more than `days` ago (default 2) and have not shipped.', { days: { type: 'number' } }, args => {
      const days = typeof args.days === 'number' && args.days > 0 ? args.days : 2
      return ok({ items: newest.filter(s => s.actual_fulfillment_date === null && now - Date.parse(s.created_date) > days * DAY) })
    }),
    read('find-shipments-with-exception-or-hold', 'Shipments in an exception or on hold.', {}, () => ok({ items: newest.filter(s => s.status === 'Exception' || s.status === 'OnHold') })),
    read('lookup-order', "A store order's shipments, by the store's order number (its reference id).", { reference_id: { type: 'string' } }, args => {
      const ref = str(args.reference_id)
      return ref === null ? bad('reference_id is required') : ok({ items: newest.filter(s => s.reference_id === ref) })
    }, ['reference_id']),
  ]
}

function loopTools(d: ToolData['loopreturns']): FixtureTool[] {
  const newest = [...d.returns].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
  return [
    read('get-shop-info-tool', 'The shop this connection reads.', {}, () => ok(d.shop)),
    read('list-returns-tool', 'List returns, newest first, by state and creation time.', {
      created_at_min: { type: 'string' }, created_at_max: { type: 'string' }, state: { type: 'string', enum: ['open', 'closed'] }, page: { type: 'integer' },
    }, args => {
      const from = instant(args.created_at_min) ?? -Infinity
      const to = instant(args.created_at_max) ?? Infinity
      const rows = newest.filter(r => (args.state === undefined || r.state === args.state) && Date.parse(r.created_at) >= from && Date.parse(r.created_at) <= to)
      const p = int(args.page, 1, 1000)
      return ok({ returns: rows.slice((p - 1) * 25, p * 25), next_page: p * 25 < rows.length ? p + 1 : null })
    }),
    read('get-return-tool', 'Read one return.', { return_id: { type: 'integer' } }, args => {
      const r = d.returns.find(x => x.id === args.return_id)
      return r ? ok(r) : bad('no such return')
    }, ['return_id']),
  ]
}

function tripleWhaleTools(d: ToolData['triplewhale']): FixtureTool[] {
  const dates = d.days.map(x => x.date).sort()
  return [
    read('get-shop-info', 'The shop this connection reads.', {}, () => ok(d.shop)),
    read('get-date-range', 'The first and last day with data (UTC dates).', {}, () => ok({ start_date: dates[0], end_date: dates[dates.length - 1] })),
    read('get-summary-kpis', 'Revenue, ad spend, orders and revenue over ad spend (MER) for whole UTC days, inclusive, with each channel.', {
      start_date: { type: 'string', description: 'YYYY-MM-DD' }, end_date: { type: 'string', description: 'YYYY-MM-DD' },
    }, args => {
      const from = str(args.start_date)
      const to = str(args.end_date)
      if (from === null || to === null || !/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) return bad('start_date and end_date are YYYY-MM-DD, start first')
      const days = d.days.filter(x => x.date >= from && x.date <= to)
      const sum = (f: (x: (typeof days)[number]) => number) => days.reduce((n, x) => n + f(x), 0)
      const spend = sum(x => x.spend.meta + x.spend.google)
      const revenue = sum(x => x.revenue)
      return ok({
        start_date: from, end_date: to, days: days.length, revenue, ad_spend: spend, orders: sum(x => x.orders), mer: spend === 0 ? null : Math.round((revenue / spend) * 100) / 100,
        channels: { meta: { spend: sum(x => x.spend.meta), revenue: sum(x => x.channelRevenue.meta) }, google: { spend: sum(x => x.spend.google), revenue: sum(x => x.channelRevenue.google) } },
      })
    }, ['start_date', 'end_date']),
  ]
}

/** The tools the fake for `tool` lists over one case's data. `writes` records what reached a write tool. */
export function toolsOf(tool: ToolKey, data: ToolData[ToolKey], now: number, writes: Writes): FixtureTool[] {
  const endpoint = new URL(TOOL_ENDPOINTS[tool]).pathname
  switch (tool) {
    case 'stripe': return stripeTools(data as ToolData['stripe'], writes, endpoint)
    case 'klaviyo': return klaviyoTools(data as ToolData['klaviyo'], now)
    case 'gorgias': return gorgiasTools(data as ToolData['gorgias'], writes, endpoint)
    case 'shipbob': return shipbobTools(data as ToolData['shipbob'], now)
    case 'loopreturns': return loopTools(data as ToolData['loopreturns'])
    case 'triplewhale': return tripleWhaleTools(data as ToolData['triplewhale'])
  }
}

/** One case's connection to one tool: the dataset function it reads and its fault, if any. */
export interface ToolCaseEntry { caseId: string; builder: string; fault?: ToolFault }

/** A served case: its server (built at its first request) and what reached its write tools. */
export interface ServedCase { server: ModernMcpServer; now: number; writes: Writes }

/** The JSON-RPC method and tool name of a POST body, or null. */
async function rpcOf(req: Request): Promise<{ method: string; tool: string | null } | null> {
  if (req.method !== 'POST') return null
  const body: unknown = await req.clone().json().catch(() => null)
  if (!isObject(body) || typeof body.method !== 'string') return null
  return { method: body.method, tool: isObject(body.params) && typeof body.params.name === 'string' ? body.params.name : null }
}

/**
 * The fake for `tool`, answering every case that connects it. A request's API key (X-Api-Key) picks the case; any other
 * key, or none, gets the 401 an API-key server answers. A case's fault answers its `tools/call` requests: `unavailable`
 * a 503 each time; `credentials_rejected` a 401, after which every request with that key is refused (the key is dead),
 * as a vendor does when a key is revoked.
 */
export function createToolUpstream(tool: ToolKey, entries: readonly ToolCaseEntry[], clock: () => number = Date.now) {
  const url = new URL(TOOL_ENDPOINTS[tool])
  const as = new FixtureLoginServer({ now: clock })
  const byKey = new Map(entries.map(e => [toolKeyOf(e.caseId, tool), e]))
  const served = new Map<string, ServedCase>()
  const dead = new Set<string>()
  // Answers every request no case's key opens: the key server's 401 (and its 404 off the endpoint). Its own key holds a
  // line break, which no header value can carry, so no request ever opens it.
  const refuse = new ModernMcpServer({ host: url.host, serverInfo: SERVER_INFO, endpoints: { [url.pathname]: { path: url.pathname, auth: { kind: 'key', key: 'no\nkey' } } }, tools: () => [], as, now: clock })
  const caseOf = (key: string): ServedCase | null => {
    const e = byKey.get(key)
    if (e === undefined) return null
    let s = served.get(key)
    if (s === undefined) {
      const b = BUILDERS[e.builder]
      if (b === undefined || b.tool !== tool) throw new Error(`morning-check tools: ${e.caseId} names ${e.builder}, not a ${tool} dataset`)
      const writes: Writes = []
      const now = clock()
      const tools = toolsOf(tool, b.build(now), now, writes)
      const server = new ModernMcpServer({ host: url.host, serverInfo: SERVER_INFO, endpoints: { [url.pathname]: { path: url.pathname, auth: { kind: 'key', key } } }, tools: () => tools, as, now: clock })
      s = { server, now, writes }
      served.set(key, s)
    }
    return s
  }
  const fetch: Upstream = async req => {
    const key = req.headers.get('X-Api-Key')
    if (key !== null && dead.has(key)) return json({ error: 'invalid_api_key' }, 401, { 'WWW-Authenticate': 'ApiKey realm="fixture", header="X-Api-Key"' })
    const s = key === null ? null : caseOf(key)
    if (s === null) return refuse.fetch(req)
    const fault = byKey.get(key!)!.fault
    if (fault !== undefined && new URL(req.url).pathname === url.pathname) {
      const rpc = await rpcOf(req)
      if (rpc?.method === 'tools/call' && (fault.tools === 'all' || (rpc.tool !== null && fault.tools.includes(rpc.tool)))) {
        if (fault.kind === 'unavailable') return new Response('upstream unavailable', { status: 503, headers: { 'Content-Type': 'text/plain' } })
        dead.add(key!)
        return json({ error: 'invalid_api_key' }, 401, { 'WWW-Authenticate': 'ApiKey realm="fixture", header="X-Api-Key"' })
      }
    }
    return s.server.fetch(req)
  }
  return { host: url.host, fetch, served: (caseId: string) => served.get(toolKeyOf(caseId, tool)) ?? null }
}

/** One fake per tool, by its endpoint's host, over every case that connects it. */
export function toolUpstreams(cases: readonly { id: string; tools: readonly { tool: ToolKey; builder: string; fault?: ToolFault }[] }[], clock: () => number = Date.now) {
  return Object.fromEntries(TOOL_KEYS.map(tool => {
    const u = createToolUpstream(tool, cases.flatMap(c => c.tools.filter(s => s.tool === tool).map(s => ({ caseId: c.id, builder: s.builder, ...(s.fault ? { fault: s.fault } : {}) }))), clock)
    return [u.host, u]
  }))
}
