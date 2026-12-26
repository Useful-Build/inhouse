// The paid pair's request bodies, one at a time: does the real API take a request with the tool list moved, and does a
// second new chat read the list from the cache? This script sends nothing and never sees a key. From app/, with <dir>
// a capture.mjs MODE=chats folder:
//   node evals/results/2026-12-25-10wh-tool-list/pair.mjs next <dir>     writes <dir>/pair/<step>.request.json
//   (send it, save the answer as <dir>/pair/<step>.response.json, and run `next` again until it says it's done)
//   node evals/results/2026-12-25-10wh-tool-list/pair.mjs report <dir>   prints what each call read, wrote and cost
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { moveToolList } from '../../../server/egress/tool-list.ts'

const CAP_USD = 2
const MAX_TOKENS = 4000
// claude-opus-5-6, dollars per million tokens: input, 1 hour cache write, cache read, output.
const PRICE = { input: 4, write: 8, read: 0.2, output: 20 }
const STEPS = ['A1', 'A1-step2', 'B1', 'A2-resumed', 'A2-control']

const [command, given] = process.argv.slice(2)
const dir = path.resolve(given)
const out = `${dir}/pair`
const file = (step, kind) => `${out}/${step}.${kind}.json`
const answered = step => fs.existsSync(file(step, 'response'))
const answer = step => JSON.parse(fs.readFileSync(file(step, 'response'), 'utf8'))
const usage = r => ({ input: r.usage?.input_tokens ?? 0, write: r.usage?.cache_creation_input_tokens ?? 0, read: r.usage?.cache_read_input_tokens ?? 0, output: r.usage?.output_tokens ?? 0 })
const cost = u => Object.entries(PRICE).reduce((sum, [k, price]) => sum + (u[k] * price) / 1e6, 0)
const spent = () => STEPS.filter(answered).reduce((sum, s) => sum + cost(usage(answer(s))), 0)

/** The captured first requests, with the container's paths, no user metadata, and words of this run's own so the cache starts cold. */
function captured() {
  const text = fs.readFileSync(`${dir}/chats.json`, 'utf8').replaceAll(`/private${dir}/w`, '').replaceAll(`${dir}/w`, '')
  const calls = JSON.parse(text).filter(c => c.body?.tools?.length)
  const salt = fs.readFileSync(`${out}/salt.txt`, 'utf8')
  const of = label => calls.filter(c => c.label === label).map(({ body }) => {
    const { metadata: _, ...rest } = body
    const system = body.system.map((s, i) => (i === body.system.length - 1 ? { ...s, text: `Test run ${salt}.\n\n${s.text}` } : s))
    return { ...rest, system, max_tokens: MAX_TOKENS, stream: false }
  })
  const a1 = of('A1')[0]
  // A question that needs working out, so the answers carry the thinking blocks the history check is about.
  const messages = a1.messages.with(0, { role: 'user', content: [{ type: 'text', text: 'Look up our late orders. Then work out the median and the mean days late, and which order pulls the mean up most.' }] })
  return { a1: { ...a1, messages }, a2: of('A2')[0], b1: of('B1')[0] }
}

const ORDERS = 'order 1001: 3 days late; order 1002: 11 days late; order 1003: 4 days late; order 1004: 29 days late; order 1005: 6 days late'
/** The history with an answer in it, untouched, and a result for each tool it called. */
function withAnswer(messages, content) {
  const results = content.filter(b => b.type === 'tool_use').map(b => ({ type: 'tool_result', tool_use_id: b.id, content: [{ type: 'text', text: b.name === 'mcp__apps__orders_search' ? ORDERS : 'Not available in this test. Use mcp__apps__orders_search.' }] }))
  return [...messages, { role: 'assistant', content }, ...(results.length > 0 ? [{ role: 'user', content: results }] : [])]
}
/** The one marker the CLI keeps in the messages, on the last block. */
function marked(messages) {
  const bare = messages.map(m => ({ ...m, content: typeof m.content === 'string' || m.role === 'assistant' ? m.content : m.content.map(({ cache_control: _, ...b }) => b) }))
  const last = bare.at(-1)
  const blocks = typeof last.content === 'string' ? [{ type: 'text', text: last.content }] : last.content
  return bare.with(-1, { ...last, content: blocks.with(-1, { ...blocks.at(-1), cache_control: { type: 'ephemeral', ttl: '1h' } }) })
}

/** A step's request as the CLI writes it, before the move. */
function asTheCli(step) {
  const { a1, a2, b1 } = captured()
  if (step === 'A1') return a1
  if (step === 'B1') return b1
  const second = withAnswer(a1.messages, answer('A1').content)
  if (step === 'A1-step2') {
    const asks = second.at(-1).role === 'assistant' ? [...second, { role: 'user', content: [{ type: 'text', text: 'Go on.' }] }] : second
    return { ...a1, messages: marked(asks) }
  }
  const before = asTheCli('A1-step2').messages
  return { ...a1, messages: marked([...withAnswer(before, answer('A1-step2').content), ...a2.messages.slice(-2)]) }
}

function next() {
  fs.mkdirSync(out, { recursive: true })
  if (!fs.existsSync(`${out}/salt.txt`)) fs.writeFileSync(`${out}/salt.txt`, crypto.randomUUID())
  const step = STEPS.find(s => !answered(s))
  if (step === undefined) return console.log('Done: run report.')
  // Only the control may be refused: its history isn't the one its thinking was written in.
  const refused = STEPS.slice(0, -1).find(s => answered(s) && !answer(s).content)
  if (refused) throw new Error(`${refused} was refused: stop here, and run report.`)
  const cli = asTheCli(step)
  const move = moveToolList(cli)
  if (!move.moved || !move.marked) throw new Error(`${step}: the list didn't move with a marker (${move.why ?? 'no_marker'})`)
  const body = JSON.stringify(step === 'A2-control' ? cli : move.body)
  if (body.includes('/Users/') || body.includes(os.userInfo().username)) throw new Error('A path or name of this computer is in the request: not written.')
  // Two bytes a token is more tokens than any of this text has.
  const worst = cost({ input: 0, write: body.length / 2, read: 0, output: MAX_TOKENS })
  if (spent() + worst > CAP_USD) throw new Error(`Spent $${spent().toFixed(3)}; ${step} could cost $${worst.toFixed(2)}, over the $${CAP_USD} cap.`)
  fs.writeFileSync(file(step, 'request'), body)
  console.log(JSON.stringify({ step, request: file(step, 'request'), saveAnswerAs: file(step, 'response'), spentUsd: Number(spent().toFixed(4)), worstUsd: Number(worst.toFixed(4)) }))
}

function report() {
  const rows = STEPS.filter(answered).map(s => {
    const r = answer(s)
    const u = usage(r)
    return { step: s, ...(r.error ? { refused: r.error.message } : { ...u, thinkingBlocks: r.content.filter(b => b.type === 'thinking').length }), usd: Number(cost(u).toFixed(4)) }
  })
  const by = Object.fromEntries(rows.map(r => [r.step, r]))
  const share = r => (r && !r.refused ? r.read / (r.read + r.write + r.input) : null)
  console.log(JSON.stringify({
    rows, usd: Number(spent().toFixed(4)),
    apiTakesTheForm: STEPS.slice(0, -1).every(s => by[s] && !by[s].refused),
    // Without the move a second chat reads about 40% of its request from the cache, with it about 90% (counts.json).
    secondChatReadsTheList: share(by.B1) === null ? null : share(by.B1) > 0.8, secondChatReadShare: share(by.B1),
    // With no thinking block in A's answers, the resumed chat didn't test the history check.
    historyCheckTested: (by.A1?.thinkingBlocks ?? 0) + (by['A1-step2']?.thinkingBlocks ?? 0) > 0,
    controlRefused: by['A2-control'] ? Boolean(by['A2-control'].refused) : null,
  }, null, 1))
}

if (command === 'next') next()
else if (command === 'report') report()
else throw new Error('next or report')
