// A stored chat read a page at a time (store-history.ts `loadHistory`), as the thread asks for the next page by itself
// while the reader scrolls up. Ways it could fail, written first:
//  - two asks close together (the top comes into range twice before the first page lands) read the same page twice, so
//    its messages show twice, or read past a page, so the messages between are missing;
//  - a page that failed, then asked for again, lands in the wrong place or skips a page;
//  - the thread is ever anything but the chat's newest messages in stored order: a gap, a duplicate or a message out of
//    place, at any point between the reads;
//  - reading on until there is no next page leaves out a message.
// The chat is a stand-in server (any number of messages, any page size, some reads failing) the thread is checked against.
import { fc } from '@fast-check/vitest'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { runs } from '../../shared/testing/prop-runs'
import type { MockAgent } from '../agent/mock'
import { AgentError } from '../agent/types'

// A chat's page waits for the markdown renderer's chunk (store-history.ts), which these tests of pages don't draw.
vi.mock('../screens/chat/markdown', async real => ({ ...await real<typeof import('../screens/chat/markdown')>(), preloadMarkdown: async () => {} }))

beforeEach(() => {
  const storage = new Map<string, string>()
  vi.useFakeTimers()
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, v) }, removeItem: (k: string) => { storage.delete(k) } })
  vi.stubGlobal('window', { addEventListener: () => {} })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

async function load() {
  vi.resetModules()
  const { agent } = await import('../agent')
  const store = await import('./store')
  await import('../screens/chat/run')
  await import('../screens/chat/card-fold')
  await import('../screens/chat/card-code')
  await (agent as unknown as MockAgent).preload()
  return { mock: agent as unknown as MockAgent, ui: () => store.useUi.getState() }
}
const settle = () => vi.advanceTimersByTimeAsync(0)
const AT = { iso: '2026-11-20T00:00:00.000Z', ms: 1 }
const T = 't_AAAAAAAAAAAAAAAAAAAAAA', R = 'r_AAAAAAAAAAAAAAAAAAAAAA'

/** What the reader does between two looks at the thread: scroll near the top once, or twice before a page lands. */
const Step = fc.constantFrom('ask', 'ask-twice', 'wait')

test('reading a chat a page at a time gives its newest messages in order, each once, with no gap, and all of them at the end', async () => {
  const l = await load()
  let n = 0
  await fc.assert(fc.asyncProperty(
    fc.integer({ min: 0, max: 160 }), fc.integer({ min: 1, max: 60 }), fc.array(Step, { maxLength: 30 }), fc.array(fc.boolean(), { maxLength: 40 }),
    async (count, size, steps, fails) => {
      const id = `chat-prop-${n++}`
      const all = Array.from({ length: count }, (_, pos) => pos)
      let reads = 0
      vi.spyOn(l.mock, 'getChat').mockImplementation(async (_chat: string, cursor?: string) => {
        if (fails[reads++] === true) throw new AgentError('offline', 'x')
        const below = cursor === undefined ? count : Number(/^p(\d+)$/.exec(cursor)![1])
        const page = all.filter(p => p < below).slice(-size).reverse()
        const oldest = page.at(-1)
        return {
          chat: { id, title: 't', customTitle: null, pinned: false, deleted: false, at: AT, rev: 1, running: false, openedAt: null },
          messages: page.map(p => ({ id: `${T}.${p}`, role: 'user' as const, text: `m${p}`, turnId: T, runId: R, pos: p, at: AT })),
          files: [], nextCursor: oldest !== undefined && oldest > 0 ? `p${oldest}` : null, runs: [],
        }
      })
      const shown = () => l.ui().history[id]?.messages.map(m => Number((m as { text: string }).text.slice(1))) ?? []
      // The newest messages in stored order, each once: the end of the chat, with nothing missing between.
      const whole = () => { const s = shown(); expect(s).toEqual(all.slice(all.length - s.length)) }
      const ask = () => {
        const h = l.ui().history[id]
        // A failed first read retries it; any other ask is for the next page (Chats.tsx `EarlierPages`).
        l.ui().loadHistory(id, h?.state === 'error' && h.next === null && h.messages.length === 0 ? false : true)
      }
      l.ui().loadHistory(id)
      await settle()
      whole()
      for (const s of steps) {
        if (s !== 'wait') ask()
        if (s === 'ask-twice') ask()
        await settle()
        whole()
      }
      // On to the first message, as a reader scrolling to the top would; a failed read is asked again from its button.
      for (let i = 0; i < 200 && (l.ui().history[id]?.next !== null || l.ui().history[id]?.state === 'error'); i++) {
        ask()
        await settle()
        whole()
      }
      expect(shown()).toEqual(all)
      vi.mocked(l.mock.getChat).mockRestore()
    },
  ), { numRuns: runs('default') })
})
