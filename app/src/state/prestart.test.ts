// A new chat's page says its id ahead (prestart.ts, the server's `SESSION_PRESTART`). Ways it fails, written first:
// the id said isn't the one the chat's first question then uses (so the server's spare is never taken); it is said more
// than once a minute from a tab, or not again a minute later; a send that didn't go still counts its minute; another
// model picked within the minute is said again; the demo (no `prepareChat`) throws.
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Sent = { chatId: string; model: string }

/** Fresh modules (the pending id and the minute are module state) over the demo agent, with `prepareChat` added. */
async function load(answer: () => boolean = () => true) {
  vi.resetModules()
  const { agent } = await import('../agent')
  const sent: Sent[] = []
  const prepared = vi.fn((chatId: string, model: string) => { sent.push({ chatId, model }); return answer() })
  Object.assign(agent, { prepareChat: prepared })
  const { prepareNewChat, PREPARE_EVERY_MS } = await import('./prestart')
  const { startedChat } = await import('./store-helpers')
  const { activeMode } = await import('./derive')
  const defaultModel = activeMode(agent.read(), agent.getSnapshot().settings, null)!.id
  return { agent, sent, prepareNewChat, startedChat, PREPARE_EVERY_MS, defaultModel }
}

beforeEach(() => { vi.restoreAllMocks() })

describe("a new chat's prepare", () => {
  it("says the id the chat's first question then takes, with the model it would be sent with", async () => {
    const t = await load()
    t.prepareNewChat(null, 1_000)
    expect(t.sent).toEqual([{ chatId: expect.stringMatching(/^chat-new-/), model: t.defaultModel }])
    const chat = t.startedChat('hello')
    expect(chat.id).toBe(t.sent[0]!.chatId)
    // Taken: the next chat gets an id of its own.
    expect(t.startedChat('again').id).not.toBe(chat.id)
  })

  it('at most once a minute from the tab; a model picked within the minute is not said again', async () => {
    const t = await load()
    t.prepareNewChat(null, 1_000)
    t.prepareNewChat('opus', 1_000 + t.PREPARE_EVERY_MS - 1)
    expect(t.sent).toHaveLength(1)
    t.prepareNewChat(null, 1_000 + t.PREPARE_EVERY_MS)
    // The same page's id still: no chat took it.
    expect(t.sent.map(s => s.chatId)).toEqual([t.sent[0]!.chatId, t.sent[0]!.chatId])
  })

  it("a prepare that didn't go (no open socket) doesn't count its minute", async () => {
    let open = false
    const t = await load(() => open)
    t.prepareNewChat(null, 1_000)
    open = true
    t.prepareNewChat(null, 1_001)
    expect(t.sent).toHaveLength(2)
    t.prepareNewChat(null, 1_002)
    expect(t.sent).toHaveLength(2)
  })

  it('the demo, with no prepareChat, says nothing', async () => {
    const t = await load()
    Object.assign(t.agent, { prepareChat: undefined })
    expect(() => t.prepareNewChat(null, 1_000)).not.toThrow()
    expect(t.sent).toEqual([])
  })
})
