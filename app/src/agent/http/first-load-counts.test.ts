// Count guard: the app's first load, on the real client over a fake server that holds every answer. No clock. It pins how
// many reads the first load makes and that they all leave before any answers (one round trip, `me` first), so a read
// added to the load, or one that waits for another, fails here with the path named.
// Ways it can go wrong, written first:
//  - the first load asks for a new read, or for one twice;
//  - a read waits for the answer to another (the load is two round trips again, or three as it was);
//  - a read starts after the app and the chat list show (the load is not over when the person looks).
// The chat opened from a hover is pinned in state/chat-open.test.ts; how the load shows each list as it arrives, in client.test.ts.
import { describe, expect, test, vi } from 'vitest'
import { countGuard } from '../../../shared/testing/count-guard'
import { HttpAgent } from './client'
import { reads, server } from './testing/fake-server'

const FILE = 'src/agent/http/first-load-counts.test.ts'
const PATH = 'on the first load of the app'
/** The requests of a brand Admin's first load (client-reads.ts): me, the settings tables and the lists. */
const FIRST_LOAD_REQUESTS = 18

describe('the first load', () => {
  test(`makes ${FIRST_LOAD_REQUESTS} requests, all started before any answer, me first, and none after`, async () => {
    const routes = reads()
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
