// Count guard: the app's first load, on the real client over a fake server that holds every answer. No clock. It pins how
// many reads the first load makes and that they all leave before any answers (one round trip, `me` first), so a read
// added to the load, or one that waits for another, fails here with the path named.
// Ways it can go wrong, written first:
//  - the first load asks for a new read, or for one twice (the Library's pages, or an earlier month's spending, which only
//    their own pages show);
//  - a read waits for the answer to another (the load is two round trips again, or three as it was);
//  - a read starts after the app and the chat list show (the load is not over when the person looks);
//  - the app state (state/store.ts) adds a read of its own to the first load, or asks for the active runs before the
//    first reads answered (their chats must be known first).
// The chat opened from a hover is pinned in state/chat-open.test.ts; how the load shows each list as it arrives, in client.test.ts.
import { describe, expect, test, vi } from 'vitest'
import { countGuard } from '../../../shared/testing/count-guard'
import { HttpAgent } from './client'
import { reads, server, usage } from './testing/fake-server'

const FILE = 'src/agent/http/first-load-counts.test.ts'
const PATH = 'on the first load of the app'
/** The requests of a brand Admin's first load (client-reads.ts): me, the settings tables and the lists, but the Library. */
const FIRST_LOAD_REQUESTS = 17

describe('the first load', () => {
  test(`makes ${FIRST_LOAD_REQUESTS} requests, all started before any answer, me first, and none after`, async () => {
    const routes = reads({ usage: usage({ months: ['2026-11', '2026-10', '2026-09'] }) })
    const s = server(routes)
    const started: string[] = []
    const open: (() => void)[] = []
    const fetch: typeof globalThis.fetch = async (input, init) => {
      started.push(new URL(String(input), 'http://x.test').pathname)
      await new Promise<void>(go => open.push(go))
      return s.fetch(input, init)
    }
    const agent = new HttpAgent({ fetch })
    const done = agent.whenLoaded()
    await vi.waitFor(() => expect(started.length).toBeGreaterThan(0))
    // Everything the load asks for is asked while nothing has answered.
    await vi.waitFor(() => expect(started.length, countGuard(PATH, 'requests started before any answer', FILE)).toBe(FIRST_LOAD_REQUESTS))
    expect(started[0], countGuard(PATH, 'the first request (me)', FILE)).toBe('/api/me')
    for (const go of open.splice(0)) go()
    await done
    expect(started.length, countGuard(PATH, 'requests the first load makes in all (a read that waits for an answer starts later)', FILE)).toBe(FIRST_LOAD_REQUESTS)
  })
})

describe('the first load with the app state on top', () => {
  test(`adds no request while the first reads are out: ${FIRST_LOAD_REQUESTS} then, and the active runs only after they answered`, async () => {
    const storage = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, v) }, removeItem: (k: string) => { storage.delete(k) } })
    vi.stubGlobal('window', { addEventListener: () => {} })
    try {
      const s = server({ ...reads(), 'GET /api/runs/active': { body: { runs: [] } } })
      const started: string[] = []
      const open: (() => void)[] = []
      const fetch: typeof globalThis.fetch = async (input, init) => {
        started.push(new URL(String(input), 'http://x.test').pathname)
        await new Promise<void>(go => open.push(go))
        return s.fetch(input, init)
      }
      vi.resetModules()
      vi.doMock('@client', async () => {
        const { HttpAgent: Agent } = await import('./client')
        // A socket that never opens: the first load follows no run.
        const idle = { onopen: null, onmessage: null, onclose: null, send() {}, close() {} }
        return { default: { agent: new Agent({ fetch, origin: '', openSocket: () => idle }), demo: null, now: () => Date.now() } }
      })
      await import('../../state/store')
      const { agent } = await import('..')
      const done = (agent as unknown as { whenLoaded(): Promise<void> }).whenLoaded()
      await vi.waitFor(() => expect(started.length).toBe(FIRST_LOAD_REQUESTS))
      // Nothing more leaves while every first read is out: the app state asks for nothing of its own before the app is ready.
      await new Promise(r => setTimeout(r, 0))
      expect(started.length, countGuard(PATH, 'requests started while the first reads are out, with the app state loaded', FILE)).toBe(FIRST_LOAD_REQUESTS)
      for (const go of open.splice(0)) go()
      await done
      await vi.waitFor(() => expect(started).toContain('/api/runs/active'))
      for (const go of open.splice(0)) go()
      expect(started.slice(FIRST_LOAD_REQUESTS), countGuard(PATH, 'requests after the first reads answered, with the app state loaded', FILE)).toEqual(['/api/runs/active'])
    } finally {
      vi.doUnmock('@client')
      vi.unstubAllGlobals()
    }
  })
})
