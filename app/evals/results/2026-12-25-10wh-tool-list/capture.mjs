// What the pinned CLI sends, with the runner's real options, against answers written here. Loopback only: no model call,
// no cost. From app/: MODE=<mode> OUT=<a new scratch folder> [N=1260] node evals/results/2026-12-25-10wh-tool-list/capture.mjs
//   chats: a chat's two steps and its next message in a fresh process, then two more new chats (count.mjs reads this)
//   tools: tools connected and removed between two messages; helper: a helper's own calls; compact: after /compact
//   mismatch: the API's 400 for a history that changed, once, to see what the CLI does with it
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'

const APP = path.resolve(import.meta.dirname, '../../..')
const imp = p => import(`${APP}/${p}`)
const { query, InMemorySessionStore } = await imp('runner/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs')
const { baseOptions } = await imp('runner/src/session/core.ts')
const { guardedOptions } = await imp('runner/src/guards/options.ts')
const { sessionEnv } = await imp('runner/src/session/env.ts')
const { systemPromptV3 } = await imp('server/prompt/system.ts')
const { FILE_CAPS } = await imp('server/files-io/caps.ts')

const { MODE } = process.env
const OUT = path.resolve(process.env.OUT)
const N = Number(process.env.N ?? 40)
if (fs.existsSync(`${OUT}/w`)) throw new Error(`OUT must be a new folder: ${OUT}/w is there`)
const work = `${OUT}/w/work`
const users = `${OUT}/w/users`
const reqs = []
let label = ''
let n = 0
let refusals = 0

const schema = { type: 'object', properties: { query: { type: 'string' } } }
const tool = (name, loaded) => ({ name, description: 'Reads.', inputSchema: schema, annotations: { readOnlyHint: true }, ...(loaded ? { _meta: { 'anthropic/alwaysLoad': true } } : {}) })
const APPS = ['klaviyo', 'metaads', 'googledrive', 'notion', 'linear', 'higgsfield', 'gorgias', 'xero', 'github', 'asana']
const VERBS = ['get', 'list', 'update', 'create', 'search']
const THINGS = ['campaign', 'profile', 'ad_account', 'document', 'template', 'report']
let apps = Array.from({ length: N }, (_, i) => (i === 0 ? tool('orders_search', true) : tool(`${APPS[i % 10]}_${VERBS[i % 5]}_${THINGS[i % 6]}_${i}`, false)))
const own = Array.from({ length: 4 }, (_, i) => tool(`own_tool_${i}`, i < 2))

function sse(content, stop) {
  const e = [['message_start', { message: { id: `msg_${++n}`, type: 'message', role: 'assistant', model: 'claude-opus-5-6', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } }]]
  content.forEach((b, index) => {
    const start = b.type === 'thinking' ? { type: 'thinking', thinking: '', signature: '' } : b.type === 'text' ? { type: 'text', text: '' } : { type: 'tool_use', id: b.id, name: b.name, input: {} }
    const delta = b.type === 'thinking' ? { type: 'signature_delta', signature: b.signature } : b.type === 'text' ? { type: 'text_delta', text: b.text } : { type: 'input_json_delta', partial_json: JSON.stringify(b.input) }
    e.push(['content_block_start', { index, content_block: start }], ['content_block_delta', { index, delta }], ['content_block_stop', { index }])
  })
  e.push(['message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 9 } }], ['message_stop', {}])
  return e.map(([t, d]) => `event: ${t}\ndata: ${JSON.stringify({ type: t, ...d })}\n\n`).join('')
}
const think = () => ({ type: 'thinking', signature: `c2lnbmF0dXJl${n}AAAA` })
/** The answer to a call, or null for the 400 a changed history gets. */
function answer(b) {
  const turns = b.messages.filter(m => m.role === 'assistant').length
  const main = (b.tools ?? []).some(t => t.name === 'ToolSearch')
  if (MODE === 'mismatch' && label === 'A2' && main && JSON.stringify(b.messages).includes('"thinking"')) return null
  if (!main) return sse([{ type: 'text', text: 'A summary or side answer.' }], 'end_turn')
  if (MODE === 'helper' && label === 'A1' && turns === 0 && b.tools.some(t => t.name === 'Agent')) return sse([think(), { type: 'tool_use', id: 'toolu_h1', name: 'Agent', input: { description: 'look', prompt: 'HELPER look it up', subagent_type: 'researcher' } }], 'tool_use')
  if (turns === 0) return sse([think(), { type: 'tool_use', id: `toolu_${n}`, name: 'mcp__apps__orders_search', input: { query: 'late' } }], 'tool_use')
  return sse([think(), { type: 'text', text: 'Done.' }], 'end_turn')
}
const MISMATCH = 'messages.2.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation. Remove the block, or set `thinking.block_binding.prefix_mismatch_behavior` to "drop_block". That setting requires the `thinking-binding-controls-2026-08-01` value in the `anthropic-beta` header.'

const server = http.createServer(async (req, res) => {
  const chunks = []
  for await (const c of req) chunks.push(c)
  const raw = Buffer.concat(chunks).toString()
  const json = (status, body, headers = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers })
    res.end(JSON.stringify(body))
  }
  if (req.url.startsWith('/model')) {
    const body = raw ? JSON.parse(raw) : null
    reqs.push({ label, url: req.url, body })
    if (!body) return res.end()
    if (req.url.includes('count_tokens')) return json(200, { input_tokens: 1000 })
    const a = answer(body)
    if (a === null) {
      refusals++
      return json(400, { type: 'error', error: { type: 'invalid_request_error', message: MISMATCH } })
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    return res.end(a)
  }
  if (req.method !== 'POST') return json(405, {})
  const m = JSON.parse(raw)
  if (m.id === undefined) return json(202, {})
  const result = m.method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'x', version: '1' } }
    : m.method === 'tools/list' ? { tools: req.url.startsWith('/hub') ? apps : own }
    : m.method === 'tools/call' ? { content: [{ type: 'text', text: '2 orders' }] } : {}
  return json(200, { jsonrpc: '2.0', id: m.id, result })
})
await new Promise(r => server.listen(0, '127.0.0.1', r))
const { port } = server.address()
const store = new InMemorySessionStore()

async function run(l, prompt, resume, { sid = '11111111-1111-4111-8111-111111111111', chat = 'c_aaaaaaaa', user = 's01' } = {}) {
  label = l
  const cwd = `${work}/${chat}`
  const home = `${users}/${user}/home`
  const tmp = `${users}/${user}/tmp`
  for (const d of [`${cwd}/inputs`, `${cwd}/outputs`, home, tmp]) fs.mkdirSync(d, { recursive: true })
  const env = { ...sessionEnv({ uid: 1, gid: 1, user, home, workDir: cwd }, port), HOME: home, TMPDIR: tmp, CLAUDE_CONFIG_DIR: `${OUT}/w/cfg-${l}`, PATH: '/usr/bin:/bin' }
  const cfg = {
    sessionId: sid, model: 'claude-opus-5-6', sideModel: 'claude-haiku-5-5', effort: 'medium', maxTurns: 50, maxBudgetUsd: 20, resume, systemPrompt: systemPromptV3('Connected apps: Shopify, Klaviyo.'),
    webFetchDomains: null, webSearch: true, fileCaps: FILE_CAPS, agents: { researcher: { description: 'Researches.', prompt: 'You research.' }, analyst: { description: 'Analyses.', prompt: 'You analyse.' } }, subagentModel: 'claude-sonnet-5-6',
  }
  const options = guardedOptions(baseOptions(cfg, cwd, env, new AbortController()), cfg, { audit: async () => {}, loneToolCall: async () => false }, {
    hostAddresses: () => ['10.0.0.2'], workRoot: work, usersRoot: users, pluginDir: `${APP}/runner/image/plugin`, cliPath: `${APP}/runner/node_modules/@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/claude`,
  })
  options.sessionStore = store
  const messages = async function* () { yield { type: 'user', message: { role: 'user', content: [{ type: 'text', text: prompt }] }, parent_tool_use_id: null } }
  for await (const m of query({ prompt: messages(), options })) if (m.type === 'result') console.log(l, m.subtype, 'steps', m.num_turns)
}
await run('A1', 'Any late orders?', false)
if (MODE === 'tools') apps = [...apps.slice(0, -5), tool('gorgias_new_a', false), tool('gorgias_new_b', false)]
if (MODE === 'compact') await run('C', '/compact', true)
await run('A2', 'And yesterday?', true)
if (MODE === 'chats') {
  await run('B1', 'Write a product email.', false, { sid: '22222222-2222-4222-8222-222222222222', chat: 'c_bbbbbbbb', user: 's02' })
  await run('C1', 'Which ads did best?', false, { sid: '33333333-3333-4333-8333-333333333333', chat: 'c_cccccccc', user: 's03' })
} else await run('A3', 'And today?', true)
fs.writeFileSync(`${OUT}/${MODE}.json`, JSON.stringify(reqs))
server.closeAllConnections()
server.close()
console.log('calls', reqs.length, 'refused', refusals)
