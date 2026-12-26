// The chat socket (p3-design section 3 route 34 and 4.10; acceptance 1 and 2). A WebSocket client with the test issuer's
// token and the app's own Origin (chat-kit.ts's Tab). The handshake refusals need no container; frames, two tabs, the
// reconnect and the closes by authority need a turn, so they run on the per-PR deployment (`needsContainer()`).
// Oracles, written from the design and never from the handler: no valid JWT is 401, a wrong Origin on the upgrade is 403
// (P2's rule that an upgrade carries the app's Origin); a run's frames reach every attached tab in the same order, seq 1, 2, 3
// with no gap and no repeat; two tabs sending into one chat give one `starting` turn and one `queued` turn, one run, and one
// ordered stream in which the second turn starts only after the first finished; a reconnect that attaches from the last seq it saw
// gets the rest, so the two sockets' frames together are one gapless sequence; removing a member closes their socket with
// 4401; an upgrade sent to any host but the app's is 401 (one app, one host); a live notice of a person's own list (`chat`)
// reaches only that person's sockets, and one of a shared list reaches every socket (S2b's two audiences).
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { expect, test } from '@playwright/test'
import { actor, appOrigin, call, expectError, mint, newIdentity, OTHER_AUD, personActor } from './kit.ts'
import { Tab, contiguousFrom, createChat, needsContainer, send, sendTurn, answerOf } from './chat-kit.ts'

const dana = actor('memberA')
const admin = actor('admin')
test.describe.configure({ mode: 'serial' })

const UPGRADE = { Upgrade: 'websocket', Connection: 'Upgrade', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==' }


test('the upgrade without a valid JWT is 401, and with a wrong Origin 403', async ({ request }) => {
  expectError(await call(request, dana, 'GET', '/api/socket?v=1', { headers: UPGRADE, token: null, origin: appOrigin() }), 401, 'unauthorized')
  expectError(await call(request, dana, 'GET', '/api/socket?v=1', { headers: UPGRADE, token: 'not-a-jwt', origin: appOrigin() }), 401, 'unauthorized')
  // A token for another application's audience is no sign-in here.
  expectError(await call(request, dana, 'GET', '/api/socket?v=1', { headers: UPGRADE, token: await mint(dana, { aud: OTHER_AUD }), origin: appOrigin() }), 401, 'unauthorized')
  for (const origin of ['https://evil.example.test', 'http://brand.localhost.evil.test']) {
    expectError(await call(request, dana, 'GET', '/api/socket?v=1', { headers: UPGRADE, origin }), 403, 'forbidden', 'bad_origin')
  }
  // No Origin on an upgrade is refused too.
  expectError(await call(request, dana, 'GET', '/api/socket?v=1', { headers: UPGRADE, origin: null }), 403, 'forbidden', 'bad_origin')
})

test('a plain GET to the socket route is 400: it only upgrades', async ({ request }) => {
  expectError(await call(request, dana, 'GET', '/api/socket?v=1'), 400, 'invalid')
})

test('a valid sign-in and the app\'s Origin open a socket; one with a wrong Origin never opens', async () => {
  const tab = await Tab.open(dana)
  expect(tab.closed).toBeNull()
  tab.close()
  await expect(Tab.open(dana, { origin: 'https://evil.example.test' })).rejects.toThrow('the socket did not open')
})

test('a run\'s frames reach an attached tab in order: seq 1, 2, 3, no gap, the turn\'s events in their place', { tag: '@remote' }, async ({ request }) => {
  needsContainer()
  const chat = await createChat(request, dana)
  const tab = await Tab.open(dana)
  const sent = await send(request, dana, chat, 'scenario:hello frames please')
  tab.attach(sent.runId, 0)
  await tab.until(() => tab.turnFinished(sent.turnId), 'the turn to finish')
  const seqs = tab.seqs(sent.runId)
  expect(seqs).toEqual(contiguousFrom(seqs))
  const types = tab.types(sent.runId)
  expect(types.slice(0, 3)).toEqual(['run.started', 'turn.queued', 'turn.started'])
  expect(types.indexOf('part')).toBeGreaterThan(types.indexOf('turn.started'))
  expect(types.indexOf('turn.finished')).toBeGreaterThan(types.indexOf('part'))
  const text = tab.frames(sent.runId).filter(f => f.event.type === 'part').map(f => (f.event.part as { text?: string }).text).join('')
  expect(text).toBe('Hello from the scripted model.')
  expect(tab.messages.find(m => m.type === 'attached')).toMatchObject({ runId: sent.runId })
  tab.close()
})

test('another member\'s run can\'t be attached: the answer is a refusal, and no frame', { tag: '@remote' }, async ({ request }) => {
  needsContainer()
  const chat = await createChat(request, dana)
  const sent = await send(request, dana, chat, 'scenario:hello mine')
  await answerOf(request, dana, chat, sent.turnId)
  const intruder = await Tab.open(admin)
  intruder.attach(sent.runId, 0)
  await intruder.until(() => intruder.messages.some(m => m.type === 'refused'), 'a refusal')
  expect(intruder.frames()).toEqual([])
  expect(intruder.messages.find(m => m.type === 'refused')).toMatchObject({ runId: sent.runId, code: expect.stringMatching(/^(not_found|forbidden)$/) })
  intruder.close()
})

test('two tabs sending into one chat give one writer: one run, one starting turn, one queued, one ordered stream', { tag: '@remote' }, async ({ request }) => {
  needsContainer()
  const chat = await createChat(request, dana)
  const [one, two] = await Promise.all([Tab.open(dana), Tab.open(dana)])
  const [a, b] = await Promise.all([sendTurn(request, dana, chat, 'scenario:hello from tab one'), sendTurn(request, dana, chat, 'scenario:hello from tab two')])
  for (const r of [a, b]) expect([200, 201, 202], r.text).toContain(r.status)
  expect(a.json.runId).toBe(b.json.runId)
  expect([a.json.position, b.json.position].sort()).toEqual(['queued', 'starting'])
  const first = a.json.position === 'starting' ? a.json : b.json
  const second = a.json.position === 'starting' ? b.json : a.json
  const runId: string = first.runId
  one.attach(runId, 0)
  two.attach(runId, 0)
  for (const tab of [one, two]) await tab.until(() => tab.turnFinished(first.turnId) && tab.turnFinished(second.turnId), 'both turns to finish')
  // One ordered stream: both tabs saw the same frames in the same order, gapless.
  expect(one.frames(runId).map(f => f.seq)).toEqual(contiguousFrom(one.seqs(runId)))
  expect(two.frames(runId)).toEqual(one.frames(runId))
  // One writer: the second turn starts only after the first has finished.
  const at = (type: string, turnId: string) => one.frames(runId).findIndex(f => f.event.type === type && f.event.turnId === turnId)
  expect(at('turn.started', first.turnId)).toBeGreaterThanOrEqual(0)
  expect(at('turn.finished', first.turnId)).toBeGreaterThan(at('turn.started', first.turnId))
  expect(at('turn.started', second.turnId)).toBeGreaterThan(at('turn.finished', first.turnId))
  expect(at('turn.finished', second.turnId)).toBeGreaterThan(at('turn.started', second.turnId))
  one.close()
  two.close()
})

test('a reconnect that attaches from the last seq it saw gets the rest: no seq doubled, none dropped', { tag: '@remote' }, async ({ request }) => {
  needsContainer()
  const chat = await createChat(request, dana)
  const first = await Tab.open(dana)
  // `write-output` has the most events: a tool step, a file, two parts.
  const sent = await send(request, dana, chat, 'scenario:write-output make the table')
  first.attach(sent.runId, 0)
  await first.until(() => first.seqs(sent.runId).length >= 3, 'three frames')
  const seen = first.seqs(sent.runId)
  const last = seen.at(-1)!
  first.close()
  await first.until(() => first.closed !== null, 'the first socket to close')
  const second = await Tab.open(dana)
  second.attach(sent.runId, last)
  await second.until(() => second.turnFinished(sent.turnId), 'the turn to finish')
  const rest = second.seqs(sent.runId)
  expect(rest[0]).toBe(last + 1)
  expect(rest).toEqual(contiguousFrom(rest, last + 1))
  // Together: one gapless sequence from 1, and a fresh attach from 0 sees the same total.
  const together = [...seen.filter(s => s <= last), ...rest]
  expect(together).toEqual(contiguousFrom(together))
  const whole = await Tab.open(dana)
  whole.attach(sent.runId, 0)
  await whole.until(() => whole.turnFinished(sent.turnId), 'the replay to finish')
  expect(whole.seqs(sent.runId)).toEqual(together)
  second.close()
  whole.close()
})

test('removing a member closes their socket with 4401', async ({ request }) => {
  const who = newIdentity('socket-removed')
  const invited = await call(request, admin, 'POST', '/api/members/invites', { json: { name: who.name, email: who.email, role: 'member' } })
  expect(invited.status, invited.text).toBe(201)
  expect((await call(request, personActor(who), 'GET', '/api/me')).status).toBe(200)
  const closeCode = await openToClose(personActor(who))
  const removed = await call(request, admin, 'DELETE', `/api/members/${invited.json.id}?ifRev=${await currentRev(request, invited.json.id)}`)
  expect(removed.status, removed.text).toBe(200)
  await expect.poll(closeCode, { timeout: 30_000, message: "the code of the server's Close frame (null: none came)" }).toBe(4401)
  // And a new socket for them is refused at the door.
  await expect(Tab.open(personActor(who))).rejects.toThrow('the socket did not open')
})

test('live notices: a person\'s chat list reaches only their own sockets, a shared list reaches every socket', async ({ request }) => {
  // A member no other spec signs in as, so no other spec's chat can reach their socket.
  const who = newIdentity('socket-live')
  const invited = await call(request, admin, 'POST', '/api/members/invites', { json: { name: who.name, email: who.email, role: 'member' } })
  expect(invited.status, invited.text).toBe(201)
  expect((await call(request, personActor(who), 'GET', '/api/me')).status).toBe(200)
  const mine = await Tab.open(dana)
  const theirs = await Tab.open(personActor(who))
  await createChat(request, dana)
  await mine.until(() => mine.told('chat'), "the chat notice on the owner's socket")
  // A shared list: an invite changes the members list for everyone.
  const next = newIdentity('socket-live-next')
  const shared = await call(request, admin, 'POST', '/api/members/invites', { json: { name: next.name, email: next.email, role: 'member' } })
  expect(shared.status, shared.text).toBe(201)
  await Promise.all([mine.until(() => mine.told('members'), 'the members notice'), theirs.until(() => theirs.told('members'), 'the members notice')])
  // One socket's messages arrive in the order sent: a chat notice sent here would have come before the members one.
  expect(theirs.told('chat')).toBe(false)
  expect(theirs.messages.every(m => m.type === 'changed')).toBe(true)
  mine.close(); theirs.close()
})

test('an upgrade sent to any host but the app\'s is 401, even with that host\'s own Origin (one app, one host)', async ({ request }) => {
  test.skip(!!process.env.E2E_TEST_BUILD_REMOTE, 'a deployed test build has no second hostname reaching the same Worker (workers_dev off); proven by the local test-build suite')
  const other = `http://127.0.0.1:${new URL(appOrigin()).port}`
  expectError(await call(request, dana, 'GET', '/api/socket?v=1', { headers: UPGRADE, to: other, origin: other }), 401, 'unauthorized')
})

/**
 * Opens a socket as `who` and reads the frames off the wire; the answer gives the server's Close code, null until it comes,
 * and throws if the connection fails or ends without one.
 * Not a `Tab`: Node's WebSocket tells of a close only when the TCP connection ends, and the local runtime holds that open,
 * long after both Close frames, until the BrandAgent object has been idle for 10 s. A turn waiting for a runner is retried
 * every 5 s, so then it never came.
 */
async function openToClose(who: Parameters<typeof mint>[0]): Promise<() => number | null> {
  const base = appOrigin()
  const headers = { ...UPGRADE, 'Cf-Access-Jwt-Assertion': await mint(who), Origin: base }
  let code: number | null = null
  let lost: Error | null = null
  await new Promise<void>((resolve, reject) => {
    const req = (base.startsWith('https:') ? httpsRequest : httpRequest)(`${base}/api/socket?v=1`, { headers })
    req.on('error', reject)
    req.on('response', res => reject(new Error(`the socket did not open: ${res.statusCode}`)))
    req.on('upgrade', (_res, socket, head) => {
      let held = Buffer.alloc(0)
      const read = (chunk: Buffer) => {
        held = Buffer.concat([held, chunk])
        // A server's frame is never masked: opcode, length (two more bytes from 126 up), payload. A notice is never longer.
        while (code === null && held.length >= 2) {
          const long = (held[1]! & 0x7f) === 126
          if (long && held.length < 4) return
          const start = long ? 4 : 2
          const end = start + (long ? held.readUInt16BE(2) : held[1]! & 0x7f)
          if (held.length < end) return
          if ((held[0]! & 0x0f) === 8) {
            const status = held.subarray(start, Math.min(end, start + 2))
            // 1005 is the protocol's word for a Close with no code.
            code = status.length === 2 ? status.readUInt16BE() : 1005
            // The reply the protocol asks for: the same code back (masked, with a zero key).
            socket.end(Buffer.from([0x88, 0x80 | status.length, 0, 0, 0, 0, ...status]))
          }
          held = held.subarray(end)
        }
      }
      socket.on('error', e => { lost ??= e })
      socket.on('close', () => { lost ??= new Error('the connection ended without a Close frame') })
      socket.on('data', read)
      read(head)
      resolve()
    })
    req.end()
  })
  return () => {
    if (code === null && lost !== null) throw lost
    return code
  }
}

async function currentRev(request: Parameters<typeof call>[0], id: string): Promise<number> {
  const r = await call(request, admin, 'GET', '/api/members?limit=100')
  expect(r.status, r.text).toBe(200)
  let page = r.json as { items: { id: string; rev: number }[]; nextCursor: string | null }
  for (let n = 0; n < 100; n++) {
    const found = page.items.find(m => m.id === id)
    if (found) return found.rev
    if (page.nextCursor === null) break
    page = (await call(request, admin, 'GET', `/api/members?limit=100&cursor=${encodeURIComponent(page.nextCursor)}`)).json
  }
  throw new Error(`member ${id} not found`)
}
