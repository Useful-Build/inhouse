// A built connector's starting point (Stage 1 M4-P2, N50). Copy this folder, then work through CHECKLIST.md. The hub loads this
// one module in a Dynamic Worker with no network and hands each call one capability, `out`; `out.fetch(url, init)` is the only
// way out, and the hub attaches the key itself, so this file never sees or builds a credential. Export exactly these three:
//
//   listTools()               the tools, each with its read or write mark (no network, no key)
//   callTool(name, args, out) one tool call; `args` is the model's JSON, so check every value you use
//   check(out)                one harmless authenticated request: { ok: true } for a key that works, { ok: false } for one the
//                             service refuses, a throw for anything that proves neither
//
// Keep: the mark beside the code (one table); a read-marked tool asks with GET only; ids are checked before they join a path;
// no catch that hides a failure. The only hosts reachable are the ones the catalog entry lists, and only those get the key.

// REPLACE: your service's base address. Its host goes in the catalog entry's `hosts`, spelled the same.
const BASE = 'https://api.service.example/v1'
const ACCEPT = { accept: 'application/json' }

async function ask(out, path, init) {
  const r = await out.fetch(`${BASE}${path}`, init)
  if (r.ok === false) throw new Error(`the hub refused the request: ${r.refused}`)
  return r
}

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

// REPLACE: one entry per tool you chose to expose (CHECKLIST.md, "What is exposed"). `mark` is 'read' only for a tool that
// changes nothing at the service; anything else is 'write'. A tool with no mark makes the whole list refused.
const TOOLS = {
  things_list: {
    mark: 'read',
    description: 'List things, newest first.',
    inputSchema: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 50 } }, additionalProperties: false },
    run: async (args, out) => answerOf(await ask(out, `/things?limit=${Number.isInteger(args.limit) ? Math.min(Math.max(args.limit, 1), 50) : 20}`, { headers: ACCEPT })),
  },
}

export function listTools() {
  return Object.entries(TOOLS).map(([name, t]) => ({ name, description: t.description, inputSchema: t.inputSchema, mark: t.mark }))
}

export async function callTool(name, args, out) {
  if (!Object.hasOwn(TOOLS, name)) throw new Error('no such tool')
  return TOOLS[name].run(args !== null && typeof args === 'object' && !Array.isArray(args) ? args : {}, out)
}

// REPLACE the path with a cheap authenticated read that answers 200 for a good key and 401 or 403 for a refused one.
export async function check(out) {
  const r = await ask(out, '/me', { headers: ACCEPT })
  if (r.status === 200) return { ok: true }
  if (r.status === 401 || r.status === 403) return { ok: false }
  throw new Error(`the service answered ${r.status}`)
}
