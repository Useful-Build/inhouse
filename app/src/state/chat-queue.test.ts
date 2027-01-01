// Messages waiting above the composer, on the demo's agent: the order they go in, what happens to them when a send fails,
// is stopped or is taken back, and asking a failed question again. Ways each can fail are written over its tests.
// Expected texts are written out here, not read from the code.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { MockAgent } from '../agent/mock'
import { AgentError } from '../agent/types'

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

  test.each([['the upload fails', 'offline', "Your Inhouse agent couldn't finish this answer."], ['the file is refused', 'invalid', 'stock.csv']] as const)('%s: the follow-up is still sent, followed and answered', async (_name, error, says) => {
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
    expect(texts(l).filter(t => t === "Your Inhouse agent couldn't finish this answer.")).toHaveLength(1)
    // Its chip has Send now, so the failed line offers no second way to send it.
    expect(l.ui().extras.find(m => m.role === 'agent' && m.part.type === 'error')).toMatchObject({ part: { retryQuestion: '' } })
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

// A message the agent holds goes from its queue only once it answers. Ways this fails: a second press in that gap sends it
// again; Edit gives back words already on their way; or a take-out that failed leaves it stuck, or asked twice.
describe('a message the agent holds, being taken out of its queue', () => {
  const NEXT = 'Only the outlet'
  /** One waiting in the agent's queue; the server answers a take-out when the test says so. */
  async function held() {
    const l = await load()
    void l.ui().ask(Q)
    await run(1000)
    const cid = open(l)
    l.ui().patch({ chatDraft: NEXT })
    l.ui().queueMessage()
    await settle()
    const real = l.mock.stop.bind(l.mock)
    let answer!: (e?: unknown) => void
    const stop = vi.spyOn(l.mock, 'stop').mockImplementationOnce(async id => {
      await new Promise<void>((res, rej) => { answer = e => { if (e) rej(e as Error); else res() } })
      return real(id)
    })
    const send = vi.spyOn(l.mock, 'send')
    const row = () => l.ui().runs[cid]?.sent.map(q => [q.text, q.sending])
    return { l, cid, id: l.ui().runs[cid].sent[0]!.id, stop, send, row, answer: (e?: unknown) => answer(e) }
  }

  test('Send now pressed twice asks it once, and nothing else can be done with it meanwhile', async () => {
    const { l, cid, id, stop, send, row, answer } = await held()
    l.ui().sendQueuedNow(id)
    l.ui().sendQueuedNow(id)
    expect(row(), 'its buttons are off').toEqual([[NEXT, true]])
    expect(l.ui().unqueue(id), 'Edit and Remove find nothing to take').toBeUndefined()
    await run(100)
    expect(row(), 'still, while the answer above goes on').toEqual([[NEXT, true]])
    answer()
    await run(120_000)
    expect(stop).toHaveBeenCalledTimes(1)
    expect(send.mock.calls.map(c => c[1].text)).toEqual([NEXT])
    expect(l.ui().extras.filter(m => m.role === 'user').map(m => m.text)).toEqual([Q, NEXT])
    expect(l.ui().queued[cid]).toBeUndefined()
  })

  test('a take-out that fails sends nothing and leaves it waiting, with its buttons back', async () => {
    const { l, id, send, row, answer } = await held()
    const { AgentError: PageError } = await import('../agent/types')
    l.ui().sendQueuedNow(id)
    answer(new PageError('offline', 'x'))
    await settle()
    expect(send).not.toHaveBeenCalled()
    expect(row()).toEqual([[NEXT, undefined]])
    l.ui().sendQueuedNow(id)
    await run(120_000)
    expect(send.mock.calls.map(c => c[1].text)).toEqual([NEXT])
    expect(l.ui().extras.filter(m => m.role === 'user').map(m => m.text)).toEqual([Q, NEXT])
  })

  test('its chat deleted meanwhile: it is not kept as a second copy to send', async () => {
    const { l, cid, id } = await held()
    l.ui().unqueue(id)
    l.ui().deleteChats([cid])
    await settle()
    expect(l.ui().queued[cid]).toBeUndefined()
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

describe('a queued message whose file is on its way up', () => {
  test('can be taken back: its upload ends, it is never sent, and what already landed comes back with it', async () => {
    const l = await load()
    const { heldFile, keepFile } = await import('./pending-files')
    vi.spyOn(l.mock, 'uploadsFiles').mockReturnValue(true)
    const { UploadCancelled } = await import('../agent/http/transport')
    let signal: AbortSignal | undefined
    vi.spyOn(l.mock, 'uploadFile').mockResolvedValueOnce({ fileId: 'f_AAAAAAAAAAAAAAAAAAAAAA', name: 'a.csv' } as never)
      .mockImplementationOnce(((_c: string, _f: File, s?: AbortSignal) => { signal = s; return new Promise((_, rej) => { s?.addEventListener('abort', () => rej(new UploadCancelled())) }) }) as never)
    const send = vi.spyOn(l.mock, 'send')
    void l.ui().ask(Q)
    await run(1000)
    const cid = open(l)
    const att = (name: string) => ({ name, meta: '1 KB', icon: 'description', pending: keepFile(new File(['a'], name)) })
    l.ui().patch({ chatDraft: 'Only the outlet', atts: [att('a.csv'), att('b.csv')] })
    l.ui().queueMessage()
    await settle()
    const chip = l.ui().queued[cid]![0]!
    expect(chip.sending, 'not with the agent yet').toBeUndefined()
    const back = l.ui().unqueue(chip.id)
    expect(back?.atts?.map(a => [a.name, a.fileId, a.pending !== undefined && heldFile(a.pending)?.name])).toEqual([
      ['a.csv', 'f_AAAAAAAAAAAAAAAAAAAAAA', false], ['b.csv', undefined, 'b.csv'],
    ])
    expect(signal?.aborted).toBe(true)
    await run(60_000)
    expect(send).toHaveBeenCalledTimes(1)
    expect(texts(l)).not.toContain('Stopped before it was sent. Try again to send it.')
    expect(l.ui().queued[cid]).toBeUndefined()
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

// Undo takes the question back while its send is still on its way; the agent has already said that a run started.
describe('Undo of Regenerate before its send has answered, the run already announced', () => {
  test.each([['before', true], ['after', false]] as const)('the run announced %s Undo: its turn is stopped, and nothing of it shows', async (_name, first) => {
    const l = await load()
    void l.ui().ask(Q)
    await run(60_000)
    const cid = open(l), old = ids(l)
    const real = l.mock.send.bind(l.mock)
    let answer!: () => void
    let turnId = ''
    vi.spyOn(l.mock, 'send').mockImplementationOnce(async (chatId, input) => { const r = await real(chatId, input); turnId = r.turnId; await new Promise<void>(res => { answer = res }); return r })
    const stop = vi.spyOn(l.mock, 'stop')
    l.ui().regenerate(old, { text: Q })
    await settle()
    if (first) { l.ui().followActiveRuns(); await settle() }
    l.ui().runToastUndo(l.ui().toasts.find(t => t.text === 'Asking again')!.id)
    if (!first) l.ui().followActiveRuns()
    await settle()
    expect(l.ui().runs[cid]?.runId, 'its run is followed').toMatch(/^r_/)
    answer()
    await settle()
    expect(stop.mock.calls.map(c => c[0])).toEqual([turnId])
    await run(60_000)
    expect(ids(l)).toEqual(old)
    expect(Object.keys(l.ui().runs)).toEqual([])
    // The same question, asked again later, is a new one: it shows with its answer.
    void l.ui().ask(Q)
    await run(60_000)
    expect(l.ui().extras.filter(m => m.role === 'user').map(m => m.text)).toEqual([Q, Q])
    expect(l.ui().extras.at(-1)?.role).toBe('agent')
  })
})

describe('Send now fails on a message a reload left without its files', () => {
  const GONE = "Its files weren't kept. Only the words will be sent."
  async function failing(answering: boolean) {
    const l = await load()
    void l.ui().ask(Q)
    await run(answering ? 1000 : 60_000)
    const { AgentError: PageError } = await import('../agent/types')
    vi.spyOn(l.mock, 'send').mockRejectedValue(new PageError('offline', 'x'))
    l.store.useUi.setState({ queued: { [open(l)]: [{ id: 'local-kx1', text: 'Only the outlet', model: null, paused: true, lostFiles: true }] } })
    l.ui().sendQueuedNow('local-kx1')
    await settle()
    return l
  }

  test('over a running answer: it waits paused again and still says so', async () => {
    const l = await failing(true)
    expect(l.ui().queued[open(l)]?.map(q => [q.paused, q.lostFiles])).toEqual([[true, true]])
    l.ui().sendQueuedNow('local-kx1')
    await settle()
    expect(l.ui().queued[open(l)]?.map(q => [q.paused, q.lostFiles]), 'and after a second try').toEqual([[true, true]])
  })

  test('with nothing answering: the line under the question says so, and after Try again', async () => {
    const l = await failing(false)
    expect(texts(l).at(-1)).toContain(GONE)
    l.ui().retryAnswer(l.ui().extras.at(-1)!.id, '', 'Only the outlet')
    await settle()
    expect(texts(l).at(-1)).toContain(GONE)
  })
})
