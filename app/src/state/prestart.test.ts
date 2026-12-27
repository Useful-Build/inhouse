// A new chat's page says its id ahead (prestart.ts, the server's `SESSION_PRESTART`). Ways it fails, written first:
// the id said isn't the one the chat's first question then uses (so the server's spare is never taken); it is said more
// than once per `PREPARE_EVERY_MS` (35 s) for one chat from a tab, or not again after it, or another chat's holds it back; a send that didn't go still counts its
// time; another model picked within it is said again; the demo (no `prepareChat`) throws; the id can be guessed (two
// made in one millisecond are the same) or isn't one the server takes; a page opened before the models are read never says it
// (the app shows after its first read, the models come after) until a key is typed.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatIdSchema } from '../../shared/contract/chat-ids'
import { SPARE_LIFE_MS } from '../../shared/protocol/spare'

type Sent = { chatId: string; model: string }

/** Fresh modules (the pending id and the last send are module state) over the demo agent, with `prepareChat` added. */
async function load(answer: () => boolean = () => true) {
  vi.resetModules()
  const { agent } = await import('../agent')
  const sent: Sent[] = []
  const prepared = vi.fn((chatId: string, model: string) => { sent.push({ chatId, model }); return answer() })
  Object.assign(agent, { prepareChat: prepared })
  const { prepareOnOpen, prepareChatAhead, PREPARE_EVERY_MS } = await import('./prestart')
  const { startedChat } = await import('./store-helpers')
  const { activeMode } = await import('./derive')
  const defaultModel = activeMode(agent.read(), agent.getSnapshot().settings, null)!.id
  return { agent, sent, prepareOnOpen, prepareChatAhead, startedChat, PREPARE_EVERY_MS, defaultModel }
}

beforeEach(() => { vi.restoreAllMocks() })

describe("a new chat's prepare", () => {
  it("says the id the chat's first question then takes, with the model it would be sent with", async () => {
    const t = await load()
    t.prepareChatAhead(null, null, 1_000)
    expect(t.sent).toEqual([{ chatId: expect.stringMatching(/^chat-new-/), model: t.defaultModel }])
    const chat = t.startedChat('hello')
    expect(chat.id).toBe(t.sent[0]!.chatId)
    // Taken: the next chat gets an id of its own.
    expect(t.startedChat('again').id).not.toBe(chat.id)
  })

  it('at most once every 30 s from the tab; a model picked within them is not said again', async () => {
    const t = await load()
    // Over the server's own 30 s (its test pins it), or a signal that travels faster than the last is dropped there; under
    // the time a prepared session waits.
    expect(t.PREPARE_EVERY_MS).toBeGreaterThan(30_000)
    expect(t.PREPARE_EVERY_MS).toBeLessThan(SPARE_LIFE_MS)
    t.prepareChatAhead(null, null, 1_000)
    t.prepareChatAhead(null, 'opus', 1_000 + t.PREPARE_EVERY_MS - 1)
    expect(t.sent).toHaveLength(1)
    t.prepareChatAhead(null, null, 1_000 + t.PREPARE_EVERY_MS)
    // The same page's id still: no chat took it.
    expect(t.sent.map(s => s.chatId)).toEqual([t.sent[0]!.chatId, t.sent[0]!.chatId])
  })

  it('a clock that steps back does not hold the signal until it catches up', async () => {
    const t = await load()
    t.prepareChatAhead(null, null, 10_000_000)
    t.prepareChatAhead(null, null, 5_000_000)
    expect(t.sent).toHaveLength(2)
    t.prepareChatAhead(null, null, 5_000_001)
    expect(t.sent).toHaveLength(2)
  })

  it("a prepare that didn't go (no open socket) doesn't count its time", async () => {
    let open = false
    const t = await load(() => open)
    t.prepareChatAhead(null, null, 1_000)
    open = true
    t.prepareChatAhead(null, null, 1_001)
    expect(t.sent).toHaveLength(2)
    t.prepareChatAhead(null, null, 1_002)
    expect(t.sent).toHaveLength(2)
  })

  it('ids made in the same millisecond differ, and each is one the server takes', async () => {
    const t = await load()
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
    const ids = Array.from({ length: 2 }, () => t.startedChat('x').id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) {
      expect(ChatIdSchema.safeParse(id).success).toBe(true)
      const [time, random] = id.slice('chat-new-'.length).split('-')
      expect(Number.parseInt(time!, 36)).toBe(1_700_000_000_000)
      expect(random).toMatch(/^\p{Hex_Digit}{12}$/u)
    }
  })

  it('the demo, with no prepareChat, says nothing', async () => {
    const t = await load()
    Object.assign(t.agent, { prepareChat: undefined })
    expect(() => t.prepareChatAhead(null, null, 1_000)).not.toThrow()
    expect(t.sent).toEqual([])
  })

  it('a page opened before the models are read says it when they arrive, once', async () => {
    const t = await load()
    const full = t.agent.read()
    let models = false
    const listeners = new Set<() => void>()
    vi.spyOn(t.agent, 'read').mockImplementation(() => (models ? full : { ...full, models: [] }))
    vi.spyOn(t.agent, 'subscribe').mockImplementation(l => { listeners.add(l); return () => { listeners.delete(l) } })
    const off = t.prepareOnOpen(() => null)
    expect(t.sent).toEqual([])
    listeners.forEach(l => l())
    expect(t.sent).toEqual([])
    models = true
    listeners.forEach(l => l())
    expect(t.sent).toEqual([{ chatId: expect.stringMatching(/^chat-new-/), model: t.defaultModel }])
    // Done: nothing listens any more, and a page that closed first stops listening too.
    expect(listeners.size).toBe(0)
    off()
  })

  it('a page that closes before the models arrive stops waiting', async () => {
    const t = await load()
    const full = t.agent.read()
    const listeners = new Set<() => void>()
    vi.spyOn(t.agent, 'read').mockImplementation(() => ({ ...full, models: [] }))
    vi.spyOn(t.agent, 'subscribe').mockImplementation(l => { listeners.add(l); return () => { listeners.delete(l) } })
    t.prepareOnOpen(() => null)()
    expect(listeners.size).toBe(0)
  })

  it("a started chat's page says its own id, on a 30 s limit of its own: a new chat opened right after says its own too", async () => {
    const t = await load()
    t.prepareOnOpen(() => null, 'chat-started-1')()
    expect(t.sent).toEqual([{ chatId: 'chat-started-1', model: t.defaultModel }])
    t.prepareChatAhead('chat-started-1', null, Date.now() + 1)
    expect(t.sent).toHaveLength(1)
    t.prepareChatAhead(null, null, Date.now() + 2)
    t.prepareChatAhead(null, null, Date.now() + 3)
    t.prepareChatAhead('chat-started-1', null, Date.now() + t.PREPARE_EVERY_MS + 1)
    expect(t.sent.map(s => s.chatId)).toEqual(['chat-started-1', expect.stringMatching(/^chat-new-/), 'chat-started-1'])
  })
})
