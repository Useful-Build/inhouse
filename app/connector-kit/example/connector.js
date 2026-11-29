// The worked example (Stage 1 M4-P2, N50): a connector for a small back-office REST API with no MCP address. The hub loads
// this module in a Dynamic Worker with no network and hands each call one capability, `out`; `out.fetch(url, init)` is the
// only way out. The hub attaches the key itself (at the place example/entry.ts names), so this file never sees one, never
// builds an Authorization header and has no key to log. It exports the three functions the hub calls and nothing else.
//
//   listTools()               the tools this connector offers, each with its read or write mark (no network, no key)
//   callTool(name, args, out) one tool call; `args` is the model's JSON, so check every value you use
//   check(out)                one harmless authenticated request: { ok: true } for a key that works, { ok: false } for one
//                             the service refuses, a throw for anything that proves neither (an outage)
//
// Rules this file keeps (CHECKLIST.md): every tool carries its mark in the same table as its code; a read-marked tool only
// ever asks with GET (the hub refuses anything else on a read); an id from the model is checked before it joins a path;
// nothing is caught and hidden (a failed request throws, so the hub answers "unavailable" and no half-answer is used).

const BASE = 'https://rest.mcp-fixtures.example.com/api/v1'
const ACCEPT = { accept: 'application/json' }
const ORDER_ID = /^[a-z0-9-]{1,40}$/

/** One request through the capability. The hub refuses (and fails the call) before this returns a refusal, so a refusal here is a bug. */
async function ask(out, path, init) {
  const r = await out.fetch(`${BASE}${path}`, init)
  if (r.ok === false) throw new Error(`the hub refused the request: ${r.refused}`)
  return r
}

/** A JSON answer from the service: 404 is a result the model can use, a refused key or any other failure throws. */
function answerOf(r) {
  if (r.status === 401 || r.status === 403) throw new Error('the service refused the key')
  if (r.status === 404) return { error: 'not_found' }
  if (r.status < 200 || r.status >= 300) throw new Error(`the service answered ${r.status}`)
  try {
    return JSON.parse(r.body)
  } catch {
    throw new Error('the service answered something that is not JSON')
  }
}

function orderId(args) {
  if (typeof args.id !== 'string' || !ORDER_ID.test(args.id)) throw new Error('id must be an order id such as o-1042')
  return args.id
}

const TOOLS = {
  orders_find: {
    mark: 'read',
    description: 'Search orders by order number, customer email or status. An empty query lists every order.',
    inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'Text to look for' } }, additionalProperties: false },
    run: async (args, out) => answerOf(await ask(out, `/orders?query=${encodeURIComponent(typeof args.query === 'string' ? args.query : '')}`, { headers: ACCEPT })),
  },
  order_fetch: {
    mark: 'read',
    description: 'Get one order by its id.',
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'The order id, such as o-1042' } }, required: ['id'], additionalProperties: false },
    run: async (args, out) => answerOf(await ask(out, `/orders/${orderId(args)}`, { headers: ACCEPT })),
  },
  order_note_add: {
    mark: 'write',
    description: 'Add a note to an order. The note is visible to everyone who can see the order.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'The order id, such as o-1042' }, text: { type: 'string', description: 'The note' } },
      required: ['id', 'text'],
      additionalProperties: false,
    },
    run: async (args, out) => {
      if (typeof args.text !== 'string' || args.text.length === 0 || args.text.length > 2000) throw new Error('text must be 1 to 2000 characters')
      return answerOf(await ask(out, `/orders/${orderId(args)}/notes`, { method: 'POST', headers: { ...ACCEPT, 'content-type': 'application/json' }, body: JSON.stringify({ text: args.text }) }))
    },
  },
}

export function listTools() {
  return Object.entries(TOOLS).map(([name, t]) => ({ name, description: t.description, inputSchema: t.inputSchema, mark: t.mark }))
}

export async function callTool(name, args, out) {
  if (!Object.hasOwn(TOOLS, name)) throw new Error('no such tool')
  return TOOLS[name].run(args !== null && typeof args === 'object' && !Array.isArray(args) ? args : {}, out)
}

export async function check(out) {
  const r = await ask(out, '/me', { headers: ACCEPT })
  if (r.status === 200) return { ok: true }
  if (r.status === 401 || r.status === 403) return { ok: false }
  throw new Error(`the service answered ${r.status}`)
}
