// The store's chat runs on the demo's agent: what a person sees while a run goes. Ways this can fail, written first:
//  1. the question shows twice (the optimistic one and the run's own), or under an id the history won't know;
//  2. Stop ends the run's queue with it (the old demo's behaviour), or leaves the thinking line or the live words up;
//  3. a turn waiting on the budget shows as failed, or its notice is lost;
//  4. a spending-cap or step-cap ending shows the generic failure instead of its own words;
//  5. a refused send (a paused agent) vanishes: the person sees nothing;
//  6. a damaged session can't be recovered from the chat.
// Expected texts are written out here, not read from the code.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { MockAgent } from '../agent/mock'
import { AgentError } from '../agent/types'
import type { RunFrame } from '../agent/types'
import type { ChatEvent } from '../../shared/contract/runs'

// A chat's page waits for the markdown renderer's chunk (store-history.ts), which these tests of pages don't draw.
vi.mock('../screens/chat/markdown', async real => ({ ...await real<typeof import('../screens/chat/markdown')>(), preloadMarkdown: async () => {} }))

let storage: Map<string, string>
beforeEach(() => {
  storage = new Map()
  vi.useFakeTimers()
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, v) }, removeItem: (k: string) => { storage.delete(k) } })
  vi.stubGlobal('window', { addEventListener: () => {} })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

async function load() {
  vi.resetModules()
  const store = await import('./store')
  const { agent } = await import('../agent')
  await import('../screens/chat/run') // the store loads it with the first send; warm, so a fake clock never waits on it
  await (agent as unknown as MockAgent).preload()
  return { store, mock: agent as unknown as MockAgent, ui: () => store.useUi.getState() }
}
type Loaded = Awaited<ReturnType<typeof load>>
const settle = () => vi.advanceTimersByTimeAsync(0)
const run = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const open = (l: Loaded) => l.ui().chatId as string
const texts = (l: Loaded) => l.ui().extras.map(m => (m.role === 'agent' ? (m.part.type === 'text' || m.part.type === 'error' ? m.part.text : m.part.type) : m.text))
const ids = (l: Loaded) => l.ui().extras.map(m => m.id)
const Q = 'Which orders are stuck over 3 days?'

describe('a question in a chat', () => {
  test('shows once, under the stable id the run uses, and the run ends cleanly', async () => {
    const l = await load()
    void l.ui().ask(Q)
    await settle()
    expect(l.ui().extras).toHaveLength(1)
    await run(60_000)
    const user = l.ui().extras.filter(m => m.role === 'user')
    expect(user).toHaveLength(1)
    expect(user[0].id, 'the question is <turnId>.u').toMatch(/^t_[A-Za-z0-9_-]{22}\.u$/)
    const agentIds = l.ui().extras.filter(m => m.role === 'agent').map(m => m.id)
    expect(agentIds.length).toBeGreaterThan(0)
    agentIds.forEach((id, n) => expect(id, 'parts are <turnId>.<n>').toBe(`${user[0].id.slice(0, -2)}.${n}`))
    expect(Object.keys(l.ui().runs), 'nothing answering any more').toEqual([])
    expect(new Set(ids(l)).size, 'no message twice').toBe(ids(l).length)
  })
})

describe('Stop', () => {
  test('ends that answer only: a message queued behind it still goes on and is answered', async () => {
    const l = await load()
    void l.ui().ask(Q)
    await run(1000)
    const cid = open(l)
    l.ui().patch({ chatDraft: 'And which are over $500?' })
    l.ui().queueMessage()
    await settle()
    expect(l.ui().runs[cid].sent.map(q => q.text), 'it waits as a turn the agent holds').toEqual(['And which are over $500?'])
    l.ui().stopRun()
    await settle()
    expect(texts(l)).toContain('You stopped your Inhouse agent. Nothing was changed.')
    await run(60_000)
    expect(texts(l)).toContain('And which are over $500?')
    expect(l.ui().extras.filter(m => m.role === 'user').map(m => m.text), 'both questions, once each').toEqual([Q, 'And which are over $500?'])
    expect(l.ui().extras.filter(m => m.role === 'agent').length, 'the second one was answered').toBeGreaterThan(0)
    expect(Object.keys(l.ui().runs)).toEqual([])
  })

  test("mid-answer: the answer's live words go the moment Stop is pressed, and none of that turn's show again", async () => {
    const l = await load()
    const { liveWords } = await import('./live-words')
    const shown = (cid: string) => liveWords.of(cid)?.blocks.some(b => b.text.length > 0) ?? false
    void l.ui().ask(Q)
    await settle()
    const cid = open(l)
    for (let i = 0; i < 1200 && !shown(cid); i++) await run(50)
    expect(shown(cid), 'the demo wrote the answer live').toBe(true)
    l.ui().stopRun()
    expect(shown(cid), 'gone at once, before the turn ends').toBe(false)
    for (let i = 0; i < 200; i++) { await run(50); expect(shown(cid)).toBe(false) }
    await run(60_000)
    expect(Object.keys(l.ui().runs), 'the stopped run ended').toEqual([])
    expect(shown(cid)).toBe(false)
  })
})

describe('what the spending rules say', () => {
  test('a turn waiting on the budget is waiting, not failed, and then it is answered', async () => {
    const l = await load()
    l.mock.scriptNextTurn('budgetBusyThenStart')
    void l.ui().ask(Q)
    await run(1000)
    const cid = open(l)
    expect(l.ui().views[cid].budgetWait).toBe(true)
    expect(l.ui().views[cid].notice?.text).toBe("You're close to your spending limit, so this answer is waiting for others to finish")
    expect(l.ui().extras.some(m => m.role === 'agent' && m.part.type === 'error'), 'nothing failed').toBe(false)
    expect(l.ui().runs[cid], 'still answering').toBeDefined()
    await run(120_000)
    expect(l.ui().views[cid].budgetWait).toBe(false)
    expect(l.ui().extras.some(m => m.role === 'agent' && m.part.type === 'text')).toBe(true)
  })

  test.each([
    ['capReached', "Your team has reached its spending limit, so this answer didn't run."],
    ['budgetBusyThenFail', "This answer waited for others to finish and didn't get its turn. Try again in a minute."],
  ] as const)('%s ends with its own words', async (kind, words) => {
    const l = await load()
    l.mock.scriptNextTurn(kind)
    void l.ui().ask(Q)
    await run(200_000)
    expect(texts(l)).toContain(words)
    expect(Object.keys(l.ui().runs)).toEqual([])
  })

  test.each(['turnBudget', 'maxTurns'] as const)('%s carries on as a long job instead of failing', async kind => {
    const l = await load()
    l.mock.scriptNextTurn(kind)
    void l.ui().ask(Q)
    await run(200_000)
    const cid = open(l)
    expect(texts(l)).toContain('Your Inhouse agent carried on with this task by itself.')
    expect(l.ui().extras.some(m => m.role === 'agent' && m.part.type === 'error')).toBe(false)
    const job = await l.mock.job(cid)
    expect(job).toMatchObject({ state: 'ended', outcome: 'done' })
    expect(Object.keys(l.ui().runs)).toEqual([])
  })
})

describe('a send the agent refuses', () => {
  test('a paused agent: the question stays, with the paused words and a way to try again', async () => {
    const l = await load()
    await l.mock.pause()
    void l.ui().ask(Q)
    await run(1000)
    expect(texts(l)).toContain("Your Inhouse agent is paused, so it can't answer questions until an Admin resumes it.")
    const err = l.ui().extras.find(m => m.role === 'agent' && m.part.type === 'error')
    expect(err && err.role === 'agent' && err.part.type === 'error' && err.part.retryQuestion).toBe(Q)
    expect(Object.keys(l.ui().runs), 'no run is left waiting').toEqual([])
  })
})

describe('a damaged session', () => {
  test('is marked after the turn, refuses the next send, and Start fresh recovers it', async () => {
    const l = await load()
    l.mock.scriptNextTurn('sessionDamaged')
    void l.ui().ask(Q)
    await run(60_000)
    const cid = open(l)
    expect(l.ui().views[cid].damaged).toBe(true)
    void l.ui().ask('Another one?')
    await run(1000)
    expect(texts(l)).toContain("This task's memory couldn't be saved, so it can't go on. Start it fresh to keep asking.")
    l.ui().resetSession(cid)
    await run(1000)
    expect(l.ui().views[cid].damaged).toBe(false)
    void l.ui().ask('And now?')
    await run(60_000)
    expect(l.ui().extras.filter(m => m.role === 'user').map(m => m.text)).toContain('And now?')
    expect(l.ui().extras.filter(m => m.role === 'agent' && m.part.type === 'error' && m.part.retryQuestion === 'And now?')).toEqual([])
  })
})

describe('a chat deleted while it answers', () => {
  test('its answer stops with a note, and what waited in it waits paused', async () => {
    const l = await load()
    void l.ui().ask(Q)
    await run(1000)
    const cid = open(l)
    l.ui().patch({ chatDraft: 'Queued one' })
    l.ui().queueMessage()
    await settle()
    l.ui().deleteChats([cid])
    await run(60_000)
    expect(Object.keys(l.ui().runs)).toEqual([])
    expect(l.ui().queued[cid]?.map(q => [q.text, q.paused])).toEqual([['Queued one', true]])
  })
})

describe('a follow-up sent while the run finishes', () => {
  test('is not lost: the agent starts a new run for it and the question and its answer show', async () => {
    const l = await load()
    void l.ui().ask(Q)
    await run(500)
    // From here a send takes longer than the run: the agent has the follow-up only after the first run is over.
    l.mock.delaySends(120_000)
    l.ui().patch({ chatDraft: 'And which are over $500?' })
    l.ui().queueMessage()
    await run(60_000)
    expect(Object.keys(l.ui().runs), 'the first run ended before the follow-up got there').toEqual([])
    await run(120_000)
    await run(60_000)
    expect(l.ui().extras.filter(m => m.role === 'user').map(m => m.text)).toEqual([Q, 'And which are over $500?'])
    expect(l.ui().extras.at(-1)?.role, 'and it was answered').toBe('agent')
    expect(Object.keys(l.ui().runs)).toEqual([])
  })
})

describe('Try again', () => {
  test('on a send that reached the agent but whose answer was lost asks once: the same key, the same turn', async () => {
    const l = await load()
    const real = l.mock.send.bind(l.mock)
    const keys: string[] = []
    let first = true
    vi.spyOn(l.mock, 'send').mockImplementation(async (chatId, input) => {
      keys.push(input.clientTurnKey)
      const result = await real(chatId, input)
      if (first) { first = false; throw new AgentError('offline', 'The connection dropped.') }
      return result
    })
    void l.ui().ask(Q)
    await run(1000)
    const line = l.ui().extras.find(m => m.role === 'agent' && m.part.type === 'error')
    expect(line, 'the person sees the send failed').toBeDefined()
    expect(line && line.role === 'agent' && line.part.type === 'error' && line.part.retryQuestion).toBe(Q)
    l.ui().retryAnswer(line!.id, '', Q)
    await run(120_000)
    expect(keys, 'the retry carries the first send\'s key').toHaveLength(2)
    expect(keys[1]).toBe(keys[0])
    expect(l.ui().extras.filter(m => m.role === 'user'), 'one question').toHaveLength(1)
    expect(l.ui().extras.some(m => m.role === 'agent' && m.part.type === 'error'), 'the failed line is gone').toBe(false)
    const cid = open(l)
    const page = await l.mock.getChat(cid)
    expect(page.messages.filter(m => m.role === 'user' && m.text === Q), 'the agent asked it once').toHaveLength(1)
  })

  test('sends the first try\'s switched-off connections under its key, though the switches changed since', async () => {
    const l = await load()
    const { chatTools } = await import('./derive')
    const { ctxNow } = await import('./store-hooks')
    const conn = chatTools(ctxNow()).keys.find(k => k.startsWith('mcp:'))
    expect(conn, 'the demo reads a tool connected by address').toBeDefined()
    // Switched off on Today: the chat its question starts takes the switch.
    l.ui().switchTool('', conn!, false)
    const sent: { key: string; off: string[] | undefined }[] = []
    const real = l.mock.send.bind(l.mock)
    let first = true
    vi.spyOn(l.mock, 'send').mockImplementation(async (chatId, input) => {
      sent.push({ key: input.clientTurnKey, off: input.connectionsOff })
      if (first) { first = false; throw new AgentError('offline', 'The connection dropped.') }
      return real(chatId, input)
    })
    void l.ui().ask(Q)
    await run(1000)
    const line = l.ui().extras.find(m => m.role === 'agent' && m.part.type === 'error')
    expect(line).toBeDefined()
    // Switched back on before Try again: the retry is still the message as it was sent.
    l.ui().switchTool(open(l), conn!, true)
    l.ui().retryAnswer(line!.id, '', Q)
    await run(60_000)
    expect(sent).toEqual([{ key: sent[0]!.key, off: [conn] }, { key: sent[0]!.key, off: [conn] }])
    // A new message takes the switches as they are now.
    void l.ui().ask('And which are over $500?')
    await run(60_000)
    expect(sent[2]!.off).toBeUndefined()
  })

  test('the switches are each chat\'s own: a new chat starts with every tool on, and Today\'s go with the chat it starts', async () => {
    const l = await load()
    const { chatTools } = await import('./derive')
    const { ctxNow } = await import('./store-hooks')
    const conn = chatTools(ctxNow()).keys.find(k => k.startsWith('mcp:'))!
    const sent: (string[] | undefined)[] = []
    const real = l.mock.send.bind(l.mock)
    vi.spyOn(l.mock, 'send').mockImplementation(async (chatId, input) => { sent.push(input.connectionsOff); return real(chatId, input) })
    const first = l.store.openChatKey(l.ui(), l.mock.read())!
    l.ui().switchTool(first, conn, false)
    l.ui().newChat()
    expect(l.store.toolsScope(l.ui(), l.mock.read(), 'chat'), 'a new chat\'s composer shows the next chat\'s switches').toBe('')
    void l.ui().ask(Q)
    await run(60_000)
    expect(sent, 'the new chat reads every tool').toEqual([undefined])
    // Switched off on Today: the chat its question starts takes the switch, and keeps it.
    l.ui().go('today')
    l.ui().switchTool(l.store.toolsScope(l.ui(), l.mock.read(), 'today'), conn, false)
    void l.ui().ask('And which are over $500?')
    await run(60_000)
    const started = open(l)
    expect(l.ui().toolOff, 'handed to the started chat; the first chat keeps its own').toEqual({ [first]: { [conn]: true }, [started]: { [conn]: true } })
    l.ui().openChat(first)
    void l.ui().ask('Any refunds today?')
    await run(60_000)
    expect(sent.slice(1)).toEqual([[conn], [conn]])
  })

  test('on a failed turn replaces its run (a run id) and keeps the quote', async () => {
    const l = await load()
    const sent: { replacesRun?: string; quote?: string }[] = []
    const real = l.mock.send.bind(l.mock)
    vi.spyOn(l.mock, 'send').mockImplementation(async (chatId, input) => { sent.push({ replacesRun: input.replacesRun, quote: input.quote }); return real(chatId, input) })
    l.mock.scriptNextTurn('crash')
    void l.ui().ask(Q, { quote: 'a quoted line' })
    await run(60_000)
    const failedTurn = l.ui().extras.find(m => m.role === 'agent' && m.id.endsWith('.f'))
    expect(failedTurn && failedTurn.role === 'agent' && failedTurn.trace).toMatch(/^t_/)
    l.ui().retryAnswer(failedTurn!.id, (failedTurn as { trace: string }).trace, Q)
    await run(60_000)
    expect(sent).toHaveLength(2)
    expect(sent[1].replacesRun, 'a real run id').toMatch(/^r_[A-Za-z0-9_-]{22}$/)
    expect(sent[1].quote).toBe('a quoted line')
  })
})

describe('identical quick sends', () => {
  test('are two turns: a key belongs to a send, not to its text', async () => {
    const l = await load()
    void l.ui().ask(Q)
    void l.ui().ask(Q)
    await run(120_000)
    expect(l.ui().extras.filter(m => m.role === 'user').map(m => m.text)).toEqual([Q, Q])
  })
})

describe('Undo of Regenerate', () => {
  test('finds the new question under its stable id, stops its run and brings the old answer back alone', async () => {
    const l = await load()
    void l.ui().ask(Q)
    await run(60_000)
    const cid = open(l)
    const oldAnswer = l.ui().extras.filter(m => m.role === 'agent').map(m => m.id)
    const oldUser = l.ui().extras.find(m => m.role === 'user')!
    l.ui().regenerate([oldUser.id, ...oldAnswer], { text: Q })
    await run(1000)
    expect(l.ui().extras.filter(m => m.role === 'user'), 'the question was asked again').toHaveLength(2)
    const toast = l.ui().toasts.find(t => t.text === 'Asking again')!
    l.ui().runToastUndo(toast.id)
    await run(60_000)
    expect(l.ui().extras.filter(m => m.role === 'user').map(m => m.id), 'only the old question is left').toEqual([oldUser.id])
    expect(l.ui().extras.filter(m => m.role === 'agent').map(m => m.id), 'and only the old answer').toEqual(oldAnswer)
    expect(Object.keys(l.ui().hidden), 'nothing stays hidden').toEqual([])
    expect(l.ui().runs[cid], 'the new run is no longer followed').toBeUndefined()
  })

  test('sends the replaced answer\'s run id, and none when this page never saw it', async () => {
    const l = await load()
    const sent: (string | undefined)[] = []
    const real = l.mock.send.bind(l.mock)
    vi.spyOn(l.mock, 'send').mockImplementation(async (chatId, input) => { sent.push(input.replacesRun); return real(chatId, input) })
    void l.ui().ask(Q)
    await run(60_000)
    const ids = l.ui().extras.map(m => m.id)
    l.ui().regenerate(ids, { text: Q })
    await run(60_000)
    expect(sent[1]).toMatch(/^r_[A-Za-z0-9_-]{22}$/)
    // A chat from before a reload: its answers' runs aren't known here, so no replacesRun is sent (never a turn id).
    l.ui().patch({ views: {} })
    l.ui().regenerate(l.ui().extras.filter(m => m.role !== 'user').map(m => m.id), { text: Q })
    await run(60_000)
    expect(sent[2]).toBeUndefined()
  })
})

describe('Stop while the turn waits on the budget', () => {
  test('cancels the waiting turn: nothing is answered and the run ends', async () => {
    const l = await load()
    l.mock.scriptNextTurn('budgetBusyThenStart')
    void l.ui().ask(Q)
    await run(1000)
    const cid = open(l)
    expect(l.ui().views[cid].budgetWait).toBe(true)
    l.ui().stopRun()
    await run(200_000)
    expect(l.ui().extras.some(m => m.role === 'agent' && m.part.type === 'text'), 'it was never answered').toBe(false)
    expect(Object.keys(l.ui().runs)).toEqual([])
    expect(l.ui().views[cid].budgetWait).toBe(false)
  })
})

// The start-up window, including the Stop during start-up: what the person sees between Send and `turn.started` (the demo, like
// the server, places the turn a moment after queuing it), and once the turn ended but its run hasn't yet.
describe('the start-up window and the turn end (U-01)', () => {
  test('the first message is never a queued chip, shows once, and the chat says it is answering', async () => {
    const l = await load()
    void l.ui().ask(Q)
    await settle()
    const cid = open(l)
    // The send answered and `turn.queued` arrived; `turn.started` hasn't.
    expect(l.ui().views[cid]?.turns && Object.values(l.ui().views[cid].turns).map(t => t.state)).toEqual(['queued'])
    expect(l.ui().runs[cid].sent, 'no chip above the composer').toEqual([])
    expect(l.ui().extras.filter(m => m.role === 'user').map(m => m.text), 'the question shows once').toEqual([Q])
    expect(l.store.openAnswering(l.ui())).toBe(true)
  })

  test('Stop before the turn started stops that turn: it ends stopped and nothing is answered', async () => {
    const l = await load()
    const stop = vi.spyOn(l.mock, 'stop')
    void l.ui().ask(Q)
    await settle()
    const cid = open(l)
    const turnId = Object.keys(l.ui().views[cid].turns)[0]
    expect(l.ui().views[cid].live, 'not started yet').toBeNull()
    l.ui().stopRun()
    expect(stop).toHaveBeenCalledWith(turnId)
    await run(60_000)
    expect(texts(l)).toContain('You stopped your Inhouse agent. Nothing was changed.')
    expect(l.ui().extras.some(m => m.role === 'agent' && m.part.type === 'text'), 'nothing was answered').toBe(false)
    expect(Object.keys(l.ui().runs)).toEqual([])
  })

  test('the status line never holds an invented word: no "Reading your question…" at any time', async () => {
    const l = await load()
    const { statusLine, statusWords } = await import('../screens/chat/status')
    void l.ui().ask(Q)
    const seen = new Set<string>()
    for (let i = 0; i < 80; i++) {
      await run(100)
      const cid = open(l)
      const r = l.ui().runs[cid]
      seen.add(statusWords(statusLine(l.store.openAnswering(l.ui()), l.ui().views[cid], null, r !== undefined && r.runId !== null)))
    }
    expect([...seen].filter(w => /Reading your question/.test(w))).toEqual([])
    expect(seen.has('Getting started'), 'before the first step').toBe(true)
  })
})

describe('isAnswering: from the view, not the run (U-01)', () => {
  const T = 't_Aaaaaaaaaaaaaaaaaaaaaa'
  const AT = { iso: '2026-11-20T10:00:00.000Z', ms: Date.UTC(2026, 10, 20, 10, 0, 0) }
  const runOf = (over: Partial<{ runId: string | null; sends: number; asked: string | null }> = {}) => ({ runId: 'r_Rrrrrrrrrrrrrrrrrrrrrr', turnId: null, token: 1, sent: [], sends: 0, asked: null, ...over })
  test('a turn that finished ends answering even while its run lives on (Stop, Enter and the dot are back)', async () => {
    const { isAnswering } = await import('./store')
    const { emptyView, reduce } = await import('../screens/chat/view')
    const events: ChatEvent[] = [
      { type: 'run.started', runId: 'r_Rrrrrrrrrrrrrrrrrrrrrr', chatId: 'c' },
      { type: 'turn.queued', turnId: T, messageId: `${T}.u`, text: 'How many?', attachments: [], priority: 'next', by: 'm_sam' },
      { type: 'turn.started', turnId: T, model: 'sonnet' },
      { type: 'part', turnId: T, messageId: `${T}.0`, part: { type: 'text', text: 'Two.' }, model: 'sonnet', at: AT },
      { type: 'turn.finished', turnId: T, outcome: 'done' },
    ]
    const views = events.map((_, i) => events.slice(0, i + 1).reduce((v, e) => reduce(v, e, AT), emptyView()))
    expect(views.map(v => isAnswering(runOf(), v))).toEqual([false, true, true, true, false])
    expect(isAnswering(runOf({ runId: null }), views[4]), 'a send on its way').toBe(true)
    expect(isAnswering(runOf({ sends: 1 }), views[4]), 'a send into the ending run').toBe(true)
    expect(isAnswering(runOf({ asked: 't_Bbbbbbbbbbbbbbbbbbbbbb' }), views[4]), 'its turn not seen yet').toBe(true)
    expect(isAnswering(runOf({ asked: T }), views[4]), 'its turn ended').toBe(false)
    expect(isAnswering(undefined, views[2])).toBe(false)
  })
})

// A demo answer can show a table between its progress notes (the visual baselines' "chat-bubbles-table" state).
describe('progress notes with a table between them', () => {
  test('the late purchase orders: a note, the table, a note, then the answer, in that order', async () => {
    const l = await load()
    void l.ui().ask('Which purchase orders are running late?')
    await run(60_000)
    const parts = l.ui().extras.flatMap(m => (m.role === 'agent' ? [m.part.type] : []))
    expect(parts).toEqual(['text', 'table', 'text', 'text'])
    expect(texts(l).at(-1)).toMatch(/^One purchase order is late\./)
  })
})

// A send into a run that is only ending (its turn finished, the runner still releasing it). Ways it fails: the send fails
// after `run.finished` landed and "Thinking…" and Stop stay for good; the run's own `turn.queued` arrives before the send
// answers and the question shows twice.
describe('a send into a run that is only ending', () => {
  const RUN = 'r_Rrrrrrrrrrrrrrrrrrrrrr'
  const T = 't_Aaaaaaaaaaaaaaaaaaaaaa'
  const T2 = 't_Bbbbbbbbbbbbbbbbbbbbbb'
  const AT = { iso: '2026-11-20T10:00:00.000Z', ms: Date.UTC(2026, 10, 20, 10, 0, 0) }
  /** One answered turn whose run has not finished yet. */
  async function endedTurn() {
    const l = await load()
    let onFrame: ((f: RunFrame) => void) | null = null
    vi.spyOn(l.mock, 'attach').mockImplementation((_runId, f) => { onFrame = f; return () => {} })
    const send = vi.spyOn(l.mock, 'send')
    send.mockResolvedValueOnce({ runId: RUN, turnId: T, messageId: `${T}.u`, position: 'starting' })
    let seq = 0
    const frame = (event: ChatEvent) => onFrame!({ runId: RUN, seq: ++seq, at: AT, event } as RunFrame)
    void l.ui().ask('First question')
    await settle()
    frame({ type: 'run.started', runId: RUN, chatId: open(l) })
    frame({ type: 'turn.queued', turnId: T, messageId: `${T}.u`, text: 'First question', attachments: [], priority: 'next', by: 'm_sam' })
    frame({ type: 'turn.started', turnId: T, model: 'sonnet' })
    frame({ type: 'part', turnId: T, messageId: `${T}.0`, part: { type: 'text', text: 'Two.' }, model: 'sonnet', at: AT })
    frame({ type: 'turn.finished', turnId: T, outcome: 'done' })
    expect(l.store.openAnswering(l.ui()), 'turn ended, run still releasing').toBe(false)
    return { l, send, frame }
  }

  test('the send fails after run.finished landed: nothing is answering any more', async () => {
    const { l, send, frame } = await endedTurn()
    let reject!: (e: unknown) => void
    send.mockReturnValueOnce(new Promise((_, rej) => { reject = rej }))
    void l.ui().ask('Second question')
    await settle()
    frame({ type: 'run.finished', runId: RUN, turns: 1, durationMs: 1, cost: { minor: 0, currency: 'USD' } })
    reject(new AgentError('offline', 'The connection dropped.'))
    await settle()
    expect(l.store.openAnswering(l.ui())).toBe(false)
  })

  test("the run's own turn.queued arrives before the send answers: the question never shows twice", async () => {
    const { l, send, frame } = await endedTurn()
    let resolve!: (v: unknown) => void
    send.mockReturnValueOnce(new Promise(res => { resolve = res }) as never)
    void l.ui().ask('Second question')
    await settle()
    frame({ type: 'turn.queued', turnId: T2, messageId: `${T2}.u`, text: 'Second question', attachments: [], priority: 'next', by: 'm_sam' })
    const shown = () => l.ui().extras.filter(m => m.role === 'user').map(m => m.text)
    expect(shown()).toEqual(['First question', 'Second question'])
    resolve({ runId: RUN, turnId: T2, messageId: `${T2}.u`, position: 'starting' })
    await settle()
    expect(shown()).toEqual(['First question', 'Second question'])
  })
})

// A success toast only once the write was taken. Ways it fails: "paused" shows, then the refusal's notice says it
// wasn't (a green tick followed by an error for the same click).
describe('toasts follow the write (U-17)', () => {
  test('Pause refused: no "paused" toast; taken: the toast', async () => {
    const l = await load()
    const pause = vi.spyOn(l.mock, 'pause').mockRejectedValueOnce(new AgentError('offline', 'The connection dropped.'))
    l.ui().togglePause()
    await settle()
    expect(l.ui().toasts.map(t => t.text)).not.toContain('Your Inhouse agent is paused. Tasks, routines and jobs are stopped.')
    pause.mockRestore()
    l.ui().togglePause()
    await settle()
    expect(l.ui().toasts.map(t => t.text)).toContain('Your Inhouse agent is paused. Tasks, routines and jobs are stopped.')
  })
})

// A send whose file is still uploading, and what is typed after it. Ways it fails: the follow-up overtakes the message
// before it; the first one's failure takes the follow-up's run off the screen; Stop on the upload stops the follow-up too.
describe('a message sent while the one before it is still uploading a file', () => {
  /** A question with a file in a new chat, its upload held; `sent`: the texts the agent was sent, in order. */
  async function uploading() {
    const l = await load()
    const { keepFile } = await import('./pending-files')
    vi.spyOn(l.mock, 'uploadsFiles').mockReturnValue(true)
    let land!: (v: { fileId: string; name: string }) => void, fail!: (e: unknown) => void
    vi.spyOn(l.mock, 'uploadFile').mockImplementationOnce(((_chat: string, _file: File, signal?: AbortSignal) => new Promise((res, rej) => {
      land = res; fail = rej
      void import('../agent/http/transport').then(({ UploadCancelled }) => signal?.addEventListener('abort', () => rej(new UploadCancelled())))
    })) as never)
    const sent: string[] = []
    const real = l.mock.send.bind(l.mock)
    vi.spyOn(l.mock, 'send').mockImplementation(async (chatId, input) => { sent.push(input.text); return real(chatId, input) })
    l.ui().newChat()
    l.ui().patch({ atts: [{ name: 'stock.csv', meta: '2 KB', icon: 'description', pending: keepFile(new File(['a'], 'stock.csv')) }] })
    void l.ui().ask(Q, { fromComposer: true })
    await settle()
    const queue = async (text: string) => { l.ui().patch({ chatDraft: text }); l.ui().queueMessage(); await settle() }
    // The page's own class: the store tells a refusal by it, and this file's import is from before the page loaded.
    const { AgentError: PageError } = await import('../agent/types')
    return { l, sent, queue, land: () => land({ fileId: 'f_AAAAAAAAAAAAAAAAAAAAAA', name: 'stock.csv' }), fail: (code: 'offline' | 'invalid') => fail(new PageError(code, 'x')) }
  }
  /** Nothing is answering, and the last question in the thread has its answer under it. */
  const expectAnswered = (l: Loaded, question: string) => {
    const at = l.ui().extras.findIndex(m => m.role === 'user' && m.text === question)
    expect(at, 'the question shows').toBeGreaterThanOrEqual(0)
    expect(l.ui().extras.slice(at + 1).some(m => m.role === 'agent' && m.part.type === 'text'), 'and its answer').toBe(true)
    expect(Object.keys(l.ui().runs)).toEqual([])
  }

  test('a queued follow-up waits for it: the agent gets the two in the order they were typed', async () => {
    const { l, sent, queue, land } = await uploading()
    await queue('Only the outlet')
    await run(5000)
    expect(sent, 'nothing goes before the file is in').toEqual([])
    land()
    await settle()
    expect(sent).toEqual([Q, 'Only the outlet'])
    await run(60_000)
    expect(l.ui().extras.filter(m => m.role === 'user').map(m => m.text)).toEqual([Q, 'Only the outlet'])
    expectAnswered(l, 'Only the outlet')
  })

  test.each([['the upload fails', 'offline', "Your Inhouse agent couldn't finish this answer. Nothing was changed."], ['the file is refused', 'invalid', 'stock.csv']] as const)('%s: the follow-up is still sent, followed and answered', async (_name, error, says) => {
    const { l, sent, queue, fail } = await uploading()
    await queue('Only the outlet')
    fail(error)
    await settle()
    expect(texts(l).some(t => t.includes(says)), 'the first one says why it did not go').toBe(true)
    expect(sent).toEqual(['Only the outlet'])
    expect(l.ui().runs[open(l)]?.runId, 'its run is followed').toMatch(/^r_/)
    await run(60_000)
    expectAnswered(l, 'Only the outlet')
  })

  test('Stop ends the upload, not the follow-up behind it', async () => {
    const { l, sent, queue } = await uploading()
    await queue('Only the outlet')
    l.ui().stopRun()
    await run(60_000)
    expect(sent).toEqual(['Only the outlet'])
    expect(texts(l)).toContain('Stopped before it was sent. Try again to send it.')
    expectAnswered(l, 'Only the outlet')
  })

  test('a queued follow-up taken back while it waits is never sent', async () => {
    const { l, sent, queue, land } = await uploading()
    await queue('Only the outlet')
    const chip = l.ui().queued[open(l)]![0]!
    expect(l.ui().unqueue(chip.id)?.text).toBe('Only the outlet')
    land()
    await run(60_000)
    expect(sent).toEqual([Q])
  })

  test("a message that goes at once is the run's own: the upload failing after it leaves that run on screen", async () => {
    const { l, sent, fail } = await uploading()
    void l.ui().ask('Any refunds today?')
    await settle()
    expect(sent, 'asked now, it waits for nothing').toEqual(['Any refunds today?'])
    const runId = l.ui().runs[open(l)]!.runId
    fail('invalid')
    await settle()
    expect(l.ui().runs[open(l)]?.runId).toBe(runId)
    await run(60_000)
    expectAnswered(l, 'Any refunds today?')
  })
})

// A message queued over a running answer, until the agent has it. Ways it fails: it shows nowhere; a failed send shows an
// error without the words; it shows twice once the run's stream names it; sent again, it is asked twice.
describe('a queued message whose send has not answered', () => {
  const NEXT = 'And which are over $500?'
  const waiting = (l: Loaded) => { const cid = open(l); return [...(l.ui().runs[cid]?.sent ?? []), ...(l.ui().queued[cid] ?? [])].map(q => q.text) }
  async function answering() {
    const l = await load()
    void l.ui().ask(Q)
    await run(1000)
    return { l, cid: open(l), queue: () => { l.ui().patch({ chatDraft: NEXT }); l.ui().queueMessage() } }
  }

  test('waits above the composer from the moment it is queued, and once: also when the stream names it before the send answers', async () => {
    const { l, cid, queue } = await answering()
    const real = l.mock.send.bind(l.mock)
    let answer!: () => void
    vi.spyOn(l.mock, 'send').mockImplementationOnce(async (chatId, input) => { const r = await real(chatId, input); await new Promise<void>(res => { answer = res }); return r })
    queue()
    expect(waiting(l)).toEqual([NEXT])
    await settle()
    expect(l.ui().runs[cid].sent.map(q => q.text), 'the stream named it').toEqual([NEXT])
    expect(waiting(l)).toEqual([NEXT])
    answer()
    await settle()
    expect(waiting(l)).toEqual([NEXT])
    await run(60_000)
    expect(waiting(l)).toEqual([])
  })

  test('a send that fails leaves it paused with its words, and Send now sends it once', async () => {
    const { l, cid, queue } = await answering()
    const send = vi.spyOn(l.mock, 'send').mockRejectedValueOnce(new AgentError('offline', 'x'))
    queue()
    await settle()
    expect(l.ui().queued[cid]?.map(q => [q.text, q.paused])).toEqual([[NEXT, true]])
    expect(texts(l).filter(t => t === "Your Inhouse agent couldn't finish this answer. Nothing was changed.")).toHaveLength(1)
    l.ui().sendQueuedNow(l.ui().queued[cid]![0]!.id)
    await run(60_000)
    expect(waiting(l)).toEqual([])
    expect(l.ui().extras.filter(m => m.role === 'user').map(m => m.text)).toEqual([Q, NEXT])
    expect(l.ui().extras.some(m => m.role === 'agent' && m.part.type === 'error'), 'the failed line went with it').toBe(false)
    expect(send).toHaveBeenCalledTimes(2)
  })

  test('Try again on the failed line sends it too, and its paused copy goes', async () => {
    const { l, queue } = await answering()
    vi.spyOn(l.mock, 'send').mockRejectedValueOnce(new AgentError('offline', 'x'))
    queue()
    await settle()
    const line = l.ui().extras.find(m => m.role === 'agent' && m.part.type === 'error')!
    l.ui().retryAnswer(line.id, '', NEXT)
    await run(60_000)
    expect(waiting(l)).toEqual([])
    expect(l.ui().extras.filter(m => m.role === 'user').map(m => m.text)).toEqual([Q, NEXT])
  })

  test('one the agent has, though its send failed on the way back: no failed line and no copy to send again', async () => {
    const { l, queue } = await answering()
    const real = l.mock.send.bind(l.mock)
    vi.spyOn(l.mock, 'send').mockImplementationOnce(async (chatId, input) => { await real(chatId, input); throw new AgentError('offline', 'x') })
    queue()
    await settle()
    expect(waiting(l)).toEqual([NEXT])
    expect(l.ui().extras.some(m => m.role === 'agent' && m.part.type === 'error')).toBe(false)
    await run(60_000)
    expect(l.ui().extras.filter(m => m.role === 'user').map(m => m.text)).toEqual([Q, NEXT])
  })

  test('sent again under the same key, one the agent took without this tab knowing is not an error, and its answer is looked for', async () => {
    const { l, cid, queue } = await answering()
    const { AgentError: PageError } = await import('../agent/types')
    const send = vi.spyOn(l.mock, 'send').mockRejectedValueOnce(new PageError('offline', 'x'))
      .mockRejectedValueOnce(new PageError('conflict', 'x', { reason: 'key_reused' }))
    queue()
    await settle()
    const active = vi.spyOn(l.mock, 'activeRuns')
    l.ui().sendQueuedNow(l.ui().queued[cid]![0]!.id)
    await settle()
    expect(send.mock.calls[1]![1].clientTurnKey).toBe(send.mock.calls[0]![1].clientTurnKey)
    expect(waiting(l)).toEqual([])
    expect(l.ui().extras.some(m => m.role === 'agent' && m.part.type === 'error')).toBe(false)
    expect(active).toHaveBeenCalled()
    await run(60_000)
    expect(Object.keys(l.ui().runs), 'the answer that was running ends as before').toEqual([])
  })
})

describe('Send now', () => {
  test('sends the queued message on the model it was queued with', async () => {
    const l = await load()
    const send = vi.spyOn(l.mock, 'send')
    void l.ui().ask(Q)
    await run(1000)
    const other = l.mock.read().models.find(m => m.id !== send.mock.calls[0]![1].model)!.id
    l.ui().patch({ modelSel: other, chatDraft: 'And which are over $500?' })
    l.ui().queueMessage()
    await settle()
    l.ui().sendQueuedNow(l.ui().runs[open(l)].sent[0]!.id)
    await settle()
    expect(send.mock.calls.map(c => c[1].model).slice(1)).toEqual([other, other])
  })
})

describe('a question refused because its model was turned off', () => {
  /** The refusal, then another model picked in the composer. */
  async function refused(send: (l: Loaded, refuse: () => void) => Promise<void>) {
    const l = await load()
    const { AgentError: PageError } = await import('../agent/types')
    const sent = vi.spyOn(l.mock, 'send')
    const [first, other] = l.mock.read().models.map(m => m.id)
    l.ui().patch({ modelSel: first })
    await send(l, () => { sent.mockRejectedValueOnce(new PageError('forbidden', 'x', { reason: 'model_off' })) })
    l.ui().patch({ modelSel: other })
    return { l, sent, other }
  }

  test('queued: Send now uses the model picked since', async () => {
    const { l, sent, other } = await refused(async (l, refuse) => {
      void l.ui().ask(Q)
      await run(1000)
      refuse()
      l.ui().patch({ chatDraft: 'Only the outlet' })
      l.ui().queueMessage()
      await settle()
    })
    l.ui().sendQueuedNow(l.ui().queued[open(l)]![0]!.id)
    await settle()
    expect(sent.mock.calls.at(-1)![1]).toMatchObject({ text: 'Only the outlet', model: other })
  })

  test('in the thread: Try again uses the model picked since', async () => {
    const { l, sent, other } = await refused(async (l, refuse) => {
      refuse()
      void l.ui().ask(Q)
      await settle()
    })
    l.ui().retryAnswer(l.ui().extras.at(-1)!.id, '', Q)
    await settle()
    expect(sent.mock.calls.at(-1)![1]).toMatchObject({ text: Q, model: other })
  })
})

describe('a message whose send failed, queued with no model picked', () => {
  test('goes on the model it was queued with, though another was picked since', async () => {
    const l = await load()
    const { AgentError: PageError } = await import('../agent/types')
    const send = vi.spyOn(l.mock, 'send')
    void l.ui().ask(Q)
    await run(1000)
    const first = send.mock.calls[0]![1].model
    send.mockRejectedValueOnce(new PageError('offline', 'x'))
    l.ui().patch({ chatDraft: 'Only the outlet' })
    l.ui().queueMessage()
    await settle()
    l.ui().patch({ modelSel: l.mock.read().models.find(m => m.id !== first)!.id })
    l.ui().sendQueuedNow(l.ui().queued[open(l)]![0]!.id)
    await settle()
    expect(send.mock.calls.at(-1)![1]).toMatchObject({ text: 'Only the outlet', model: first })
  })
})

describe('Try again on a failed answer read from the history', () => {
  test('asks with the quote and files of the stored question', async () => {
    const l = await load()
    const cid = l.mock.allChatIds()[0]!
    const T = 't_AAAAAAAAAAAAAAAAAAAAAA', AT = { iso: '2026-11-20T10:00:00.000Z', ms: Date.UTC(2026, 10, 20, 10) }
    l.ui().openChat(cid)
    const stored = { name: 'stock.csv', meta: '', icon: 'description', fileId: 'f_AAAAAAAAAAAAAAAAAAAAAA' }
    l.ui().patch({ history: { [cid]: { state: 'ready', files: [], next: null, messages: [
      { id: `${T}.u`, role: 'user', text: Q, quote: 'a quoted line', atts: [stored], at: AT },
      { id: `${T}.f`, role: 'agent', trace: T, at: AT, part: { type: 'error', text: 'x', retryQuestion: Q } },
    ] } } })
    vi.spyOn(l.mock, 'uploadsFiles').mockReturnValue(true)
    const send = vi.spyOn(l.mock, 'send')
    l.ui().retryAnswer(`${T}.f`, T, Q)
    await settle()
    expect(send.mock.calls[0]?.[1]).toMatchObject({ text: Q, quote: 'a quoted line', attachments: [{ fileId: stored.fileId, name: stored.name }] })
  })
})

describe('Undo of Regenerate with a message queued behind it', () => {
  test('the queued message is still answered, once, and nothing of the dropped answer comes back', async () => {
    const l = await load()
    void l.ui().ask(Q)
    await run(60_000)
    const cid = open(l)
    const old = ids(l)
    l.ui().regenerate(old, { text: Q })
    await run(1000)
    l.ui().patch({ chatDraft: 'Queued one' })
    l.ui().queueMessage()
    await settle()
    l.ui().runToastUndo(l.ui().toasts.find(t => t.text === 'Asking again')!.id)
    await run(120_000)
    expect(l.ui().queued[cid], 'not left paused').toBeUndefined()
    expect(l.ui().extras.filter(m => m.role === 'user').map(m => m.text)).toEqual([Q, 'Queued one'])
    expect(ids(l).slice(0, old.length), 'the old answer is back').toEqual(old)
    const queuedAt = l.ui().extras.findIndex(m => m.role === 'user' && m.text === 'Queued one')
    expect(queuedAt, 'the dropped answer left nothing between').toBe(old.length)
    expect(l.ui().extras.length).toBeGreaterThan(queuedAt + 1)
    const page = await l.mock.getChat(cid)
    expect(page.messages.filter(m => m.role === 'user' && m.text === 'Queued one'), 'asked once').toHaveLength(1)
    expect(Object.keys(l.ui().runs)).toEqual([])
  })

  test('undone before the new question was even taken: it is stopped, and the queued one goes on', async () => {
    const l = await load()
    void l.ui().ask(Q)
    await run(60_000)
    const old = ids(l)
    l.mock.delaySends(2000)
    l.ui().regenerate(old, { text: Q })
    l.ui().patch({ chatDraft: 'Queued one' })
    l.ui().queueMessage()
    await run(500)
    l.ui().runToastUndo(l.ui().toasts.find(t => t.text === 'Asking again')!.id)
    await run(120_000)
    expect(l.ui().extras.filter(m => m.role === 'user').map(m => m.text)).toEqual([Q, 'Queued one'])
    expect(l.ui().extras.at(-1)?.role).toBe('agent')
    expect(l.ui().queued[open(l)]).toBeUndefined()
  })
})

// The answer above is over, and a message queued behind it still has its file on the way up. Ways this fails: the next
// question shows in the thread ahead of the queued one, so their answers land under the wrong questions; it can't be taken
// back; or a Regenerate then waits behind the upload.
describe('an answer that ended while a queued message is still uploading its file', () => {
  const NEXT = 'And which are over $500?', LAST = 'Only the outlet'
  const FILE_ID = 'f_AAAAAAAAAAAAAAAAAAAAAA'
  async function uploadingBehind() {
    const l = await load()
    const { keepFile } = await import('./pending-files')
    vi.spyOn(l.mock, 'uploadsFiles').mockReturnValue(true)
    /** The uploads on their way, in order: each is landed or failed by the test, and a cancelled one ends. */
    const uploads: { land: () => void; fail: (e: unknown) => void; signal?: AbortSignal }[] = []
    vi.spyOn(l.mock, 'uploadFile').mockImplementation(((_chat: string, _file: File, signal?: AbortSignal) => new Promise((res, rej) => {
      uploads.push({ land: () => res({ fileId: FILE_ID, name: 'stock.csv' }), fail: rej, signal })
      void import('../agent/http/transport').then(({ UploadCancelled }) => signal?.addEventListener('abort', () => rej(new UploadCancelled())))
    })) as never)
    const sent: string[] = []
    const real = l.mock.send.bind(l.mock)
    const send = vi.spyOn(l.mock, 'send').mockImplementation(async (chatId, input) => { sent.push(input.text); return real(chatId, input) })
    const file = () => [{ name: 'stock.csv', meta: '2 KB', icon: 'description', pending: keepFile(new File(['a'], 'stock.csv')) }]
    const fromComposer = async (text: string, atts: ReturnType<typeof file> = []) => { l.ui().patch({ atts }); void l.ui().ask(text, { fromComposer: true }); await settle() }
    void l.ui().ask(Q)
    await run(1000)
    const cid = open(l)
    l.ui().patch({ chatDraft: NEXT, atts: file() })
    l.ui().queueMessage()
    await run(60_000)
    expect(l.store.openAnswering(l.ui()), 'the answer is over').toBe(false)
    expect(l.ui().queued[cid]?.map(q => q.text), 'and the queued one is still here').toEqual([NEXT])
    return { l, cid, sent, send, uploads, file, fromComposer }
  }
  /** Every question in the thread with whether its own answer, and nothing else, comes right under it. */
  const pairs = (l: Loaded) => {
    const all = l.ui().extras
    return all.flatMap((m, at) => {
      if (m.role !== 'user') return []
      const end = all.findIndex((x, j) => j > at && x.role === 'user')
      const under = all.slice(at + 1, end < 0 ? undefined : end)
      return [[m.text, under.length > 0 && under.every(x => x.role !== 'agent' || x.trace === m.id.split('.')[0])]]
    })
  }

  test('the next question waits behind it, and each answer comes under its own question', async () => {
    const { l, cid, sent, uploads, fromComposer } = await uploadingBehind()
    await fromComposer(LAST)
    expect(l.ui().queued[cid]?.map(q => q.text)).toEqual([NEXT, LAST])
    expect(l.ui().extras.filter(m => m.role === 'user').map(m => m.text), 'not in the thread yet').toEqual([Q])
    uploads[0]!.land()
    await run(120_000)
    expect(sent).toEqual([Q, NEXT, LAST])
    expect(pairs(l)).toEqual([[Q, true], [NEXT, true], [LAST, true]])
    expect(l.ui().queued[cid]).toBeUndefined()
    expect(Object.keys(l.ui().runs)).toEqual([])
  })

  test('the next question, taken back while it waits, is never sent; one kept is, though the upload fails', async () => {
    const { l, cid, sent, uploads, fromComposer } = await uploadingBehind()
    await fromComposer(LAST)
    await fromComposer('And by colour')
    expect(l.ui().unqueue(l.ui().queued[cid]![1]!.id)?.text).toBe(LAST)
    uploads[0]!.fail(new (await import('../agent/types')).AgentError('offline', 'x'))
    await run(120_000)
    expect(sent).toEqual([Q, 'And by colour'])
    expect(pairs(l).at(-1)).toEqual(['And by colour', true])
    expect(l.ui().queued[cid]?.map(q => [q.text, q.paused])).toEqual([[NEXT, true]])
  })

  test('Regenerate goes at once, ahead of it, and its Undo brings the old answer back', async () => {
    const { l, sent, uploads } = await uploadingBehind()
    const old = ids(l)
    l.ui().regenerate(old, { text: Q })
    await settle()
    expect(sent).toEqual([Q, Q])
    l.ui().runToastUndo(l.ui().toasts.find(t => t.text === 'Asking again')!.id)
    uploads[0]!.land()
    await run(120_000)
    expect(ids(l).slice(0, old.length)).toEqual(old)
    expect(pairs(l)).toEqual([[Q, true], [NEXT, true]])
  })

  test('it is followed as soon as the agent takes it, and still is when the question asked meanwhile then fails', async () => {
    const { l, cid, sent, send, uploads } = await uploadingBehind()
    const { AgentError: PageError } = await import('../agent/types')
    let fail!: (e: unknown) => void
    send.mockImplementationOnce(() => new Promise((_, rej) => { fail = rej }))
    l.ui().regenerate(ids(l), { text: Q })
    await settle()
    uploads[0]!.land()
    await settle()
    expect(sent).toEqual([Q, NEXT])
    const runId = l.ui().runs[cid]?.runId
    expect(runId, 'the run that answers it').toMatch(/^r_/)
    fail(new PageError('invalid', 'x'))
    await settle()
    expect(l.ui().runs[cid]?.runId, 'still followed').toBe(runId)
    await run(120_000)
    expect(pairs(l).at(-1)).toEqual([NEXT, true])
    expect(Object.keys(l.ui().runs)).toEqual([])
  })

  test('Send now on the one behind it goes at once', async () => {
    const { l, cid, sent, uploads, fromComposer } = await uploadingBehind()
    await fromComposer(LAST)
    l.ui().sendQueuedNow(l.ui().queued[cid]![1]!.id)
    await settle()
    expect(sent).toEqual([Q, LAST])
    uploads[0]!.land()
    await run(120_000)
    expect(pairs(l)).toEqual([[Q, true], [LAST, true], [NEXT, true]])
  })
})

describe('a run started elsewhere while a question here is still on its way', () => {
  const R = 'r_BBBBBBBBBBBBBBBBBBBBBB'
  test('is followed when that question then fails', async () => {
    const l = await load()
    const cid = l.mock.allChatIds()[0]!
    const { AgentError: PageError } = await import('../agent/types')
    l.ui().openChat(cid)
    await settle()
    let fail!: (e: unknown) => void
    vi.spyOn(l.mock, 'send').mockImplementationOnce(() => new Promise((_, rej) => { fail = rej }))
    const attach = vi.spyOn(l.mock, 'attach').mockReturnValue(() => {})
    void l.ui().ask(Q)
    await settle()
    vi.spyOn(l.mock, 'activeRuns').mockResolvedValue([{ runId: R, chatId: cid, lastSeq: 1, live: true }])
    l.ui().followActiveRuns()
    await settle()
    fail(new PageError('offline', 'x'))
    await settle()
    expect(attach.mock.calls.map(c => c[0])).toEqual([R])
    expect(l.ui().runs[cid]?.runId).toBe(R)
  })

  test('is not followed in a deleted chat', async () => {
    const l = await load()
    const cid = l.mock.allChatIds()[0]!
    l.ui().openChat(cid)
    await settle()
    vi.spyOn(l.mock, 'send').mockImplementationOnce(() => new Promise(() => {}))
    const attach = vi.spyOn(l.mock, 'attach').mockReturnValue(() => {})
    void l.ui().ask(Q)
    await settle()
    vi.spyOn(l.mock, 'activeRuns').mockResolvedValue([{ runId: R, chatId: cid, lastSeq: 1, live: true }])
    l.ui().followActiveRuns()
    await settle()
    l.ui().deleteChats([cid])
    await settle()
    expect(attach).not.toHaveBeenCalled()
    expect(l.ui().runs[cid]).toBeUndefined()
  })
})

describe('Stop before the send has left', () => {
  test('pressed at once, the question is never sent and can be asked again', async () => {
    const l = await load()
    const send = vi.spyOn(l.mock, 'send')
    void l.ui().ask(Q)
    l.ui().stopRun()
    await run(60_000)
    expect(send).not.toHaveBeenCalled()
    expect(texts(l)).toEqual([Q, 'Stopped before it was sent. Try again to send it.'])
    expect(Object.keys(l.ui().runs)).toEqual([])
    l.ui().retryAnswer(l.ui().extras[1]!.id, '', Q)
    await run(60_000)
    expect(send).toHaveBeenCalledTimes(1)
    expect(l.ui().extras.at(-1)?.role).toBe('agent')
  })

  test('Try again over a running answer moves the failed question behind it, shown once', async () => {
    const l = await load()
    const { AgentError: PageError } = await import('../agent/types')
    const send = vi.spyOn(l.mock, 'send').mockRejectedValueOnce(new PageError('offline', 'x'))
    void l.ui().ask(Q)
    await settle()
    const line = l.ui().extras.find(m => m.role === 'agent')!
    void l.ui().ask('Any refunds today?')
    await run(1000)
    l.ui().retryAnswer(line.id, '', Q)
    await run(120_000)
    expect(send).toHaveBeenCalledTimes(3)
    expect(l.ui().extras.filter(m => m.role === 'user').map(m => m.text)).toEqual(['Any refunds today?', Q])
  })
})
