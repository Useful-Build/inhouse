// Chat files (p3-design sections 3 and 8.5, routes 39 to 41). The chat is seeded straight into D1 (no route makes one yet:
// W1's chat routes are still PR0's 503), so these run on the local test build and skip on a deployed one, as db.ts does.
// Oracles: the matrix and design 8.5 (owner only for an attachment, another member's chat is 404, the Admin is no
// exception, the download's headers, HTML and SVG are never stored). Outputs (any person on the
// brand, BD11) need a file a container run saved, so they wait for PR 2 and the Q2 deployment.
import { createHash, randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import type { APIRequestContext } from '@playwright/test'
import { actor, call, expectError, me } from './kit.ts'
import { writeSql } from './db.ts'
import { answerOf, createChat, needsContainer, send, Tab, textOf } from './chat-kit.ts'
import { NOT_SAVED_ANSWER, WRITE_OUTSIDE_CONTENT } from '../../test/scripted-model/scenarios.ts'
import { KEPT_INPUT, KEPT_INPUT_ALTERED, KEPT_REPORT, KEPT_REPORT_REPLACED } from '../../test/scripted-model/scenarios/kept-files.ts'

const dana = actor('memberA')
const leo = actor('memberB')
const admin = actor('admin')
const smoke = actor('smoke')
test.describe.configure({ mode: 'serial' })

const chatIds: string[] = []
async function seedChat(request: APIRequestContext, who: typeof dana): Promise<string> {
  const id = `e2e-att-${randomUUID().slice(0, 12)}`
  const now = Date.now()
  writeSql('INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, ?, ?, ?, ?)', id, (await me(request, who)).memberId, 'Attachment spec', now, now)
  chatIds.push(id)
  return id
}
const CSP_META = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'">`
/** What the stamp adds after the CSP: no DNS prefetch, and WebRTC taken away before the page's own script. */
const STAMP = `${CSP_META}<meta http-equiv="x-dns-prefetch-control" content="off"><script>for(const k of['RTCPeerConnection','webkitRTCPeerConnection','mozRTCPeerConnection'])Object.defineProperty(globalThis,k,{value:undefined,writable:false,configurable:false})</script>`
const upload = (request: APIRequestContext, who: typeof dana, chatId: string, name: string, body: string | Buffer, extra: Record<string, string> = {}) =>
  call(request, who, 'POST', `/api/chats/${chatId}/attachments`, { bytes: Buffer.from(body), headers: { 'X-File-Name': encodeURIComponent(name), ...extra } })

test.afterAll(() => {
  if (process.env.E2E_TEST_BUILD_REMOTE) return // nothing was seeded: writeSql skips there, and a skip inside a hook is not relied on
  for (const id of chatIds) {
    writeSql('DELETE FROM chat_files WHERE chat_id = ?', id)
    writeSql('DELETE FROM chats WHERE id = ?', id)
  }
})

test('the owner uploads a CSV, sees it listed first-hand and downloads the same bytes with the safe headers', async ({ request }) => {
  const chatId = await seedChat(request, dana)
  const bytes = Buffer.from('sku,qty\nmug,12\n')
  const up = await upload(request, dana, chatId, 'stock list.csv', bytes)
  expect(up.status, up.text).toBe(201)
  expect(up.json).toEqual({
    fileId: expect.stringMatching(/^f_[A-Za-z0-9_-]{22}$/), kind: 'input', name: 'stock list.csv', bytes: bytes.length,
    contentType: expect.stringMatching(/^text\/csv/), atMs: expect.any(Number), path: expect.stringMatching(/^inputs\/f_[A-Za-z0-9_-]{22}-stock list\.csv$/),
  })
  expect(up.json.path).toBe(`inputs/${up.json.fileId}-stock list.csv`)

  const list = await call(request, dana, 'GET', `/api/chats/${chatId}/files`)
  expect(list.status, list.text).toBe(200)
  expect(list.json).toEqual({ items: [up.json] })

  const got = await call(request, dana, 'GET', `/api/files/${up.json.fileId}`)
  expect(got.status, got.text).toBe(200)
  expect(got.bytes.equals(bytes)).toBe(true)
  expect(got.headers['content-type']).toMatch(/^text\/csv/)
  expect(got.headers['content-disposition']).toMatch(/^attachment;/)
  expect(got.headers['x-content-type-options']).toBe('nosniff')
  expect(got.headers['content-security-policy']).toBe("default-src 'none'; sandbox")
  expect(got.headers['cache-control']).toBe('private, no-store')
})

test('two uploads with one name never collide: each has its own path', async ({ request }) => {
  const chatId = await seedChat(request, dana)
  const a = await upload(request, dana, chatId, 'same.csv', 'a,1\n')
  const b = await upload(request, dana, chatId, 'same.csv', 'b,2\n')
  expect([a.status, b.status]).toEqual([201, 201])
  expect(a.json.path).not.toBe(b.json.path)
  const list = await call(request, dana, 'GET', `/api/chats/${chatId}/files`)
  expect(list.json.items).toHaveLength(2)
})

test('a GIF is accepted and served back byte for byte as image/gif; a .gif that is not a GIF is refused and nothing is kept', async ({ request }) => {
  const chatId = await seedChat(request, dana)
  const gif = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00, 0xff, 0xff, 0xff, 0x00, 0x00, 0x00, 0x21, 0xf9, 0x04, 0x01, 0x00, 0x00, 0x00, 0x00, 0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02, 0x44, 0x01, 0x00, 0x3b])
  const up = await upload(request, dana, chatId, 'anim.gif', gif)
  expect(up.status, up.text).toBe(201)
  expect(up.json.name).toBe('anim.gif')
  const got = await call(request, dana, 'GET', `/api/files/${up.json.fileId}`)
  expect(got.status, got.text).toBe(200)
  expect(got.bytes.equals(gif)).toBe(true)
  expect(got.headers['content-type']).toMatch(/^image\/gif/)
  expect(got.headers['x-content-type-options']).toBe('nosniff')
  for (const body of [Buffer.from('not a gif at all\n'), Buffer.from('<html><script>1</script>'), Buffer.from([1, 2, 0, 3])]) {
    expectError(await upload(request, dana, chatId, 'fake.gif', body), 400, 'invalid', 'type_not_allowed')
  }
  expect((await call(request, dana, 'GET', `/api/chats/${chatId}/files`)).json.items).toHaveLength(1)
})

test('"Invoice #1042.pdf" is accepted and kept as "Invoice No. 1042.pdf"; a backslash or a dot segment is still refused', async ({ request }) => {
  const chatId = await seedChat(request, dana)
  const pdf = Buffer.from('%PDF-1.7\n%e2e\n')
  const up = await upload(request, dana, chatId, 'Invoice #1042.pdf', pdf)
  expect(up.status, up.text).toBe(201)
  expect(up.json.name).toBe('Invoice No. 1042.pdf')
  expect(up.json.path).toBe(`inputs/${up.json.fileId}-Invoice No. 1042.pdf`)
  const list = await call(request, dana, 'GET', `/api/chats/${chatId}/files`)
  expect(list.json.items.map((i: { name: string }) => i.name)).toEqual(['Invoice No. 1042.pdf'])
  const got = await call(request, dana, 'GET', `/api/files/${up.json.fileId}`)
  expect(got.status, got.text).toBe(200)
  expect(got.bytes.equals(pdf)).toBe(true)
  expect(got.headers['content-disposition']).toContain('filename="Invoice No. 1042.pdf"')
  for (const name of ['bad\\name #1.pdf', 'a/b #1.pdf', '..']) expectError(await upload(request, dana, chatId, name, 'x'), 400, 'invalid', 'bad_name')
})

test('another member, the Admin and smoke get 404 on someone else\'s chat and its input file', async ({ request }) => {
  const chatId = await seedChat(request, dana)
  const up = await upload(request, dana, chatId, 'private.csv', 'x,1\n')
  expect(up.status).toBe(201)
  for (const who of [leo, admin]) {
    expectError(await upload(request, who, chatId, 'mine.csv', 'y,2\n'), 404, 'not_found')
    expectError(await call(request, who, 'GET', `/api/chats/${chatId}/files`), 404, 'not_found')
    expectError(await call(request, who, 'GET', `/api/files/${up.json.fileId}`), 404, 'not_found')
  }
  expectError(await call(request, smoke, 'GET', `/api/files/${up.json.fileId}`), 403, 'forbidden')
  // Nothing the others sent landed in the chat.
  expect((await call(request, dana, 'GET', `/api/chats/${chatId}/files`)).json.items).toHaveLength(1)
})

test('a chat that does not exist is 404 for an upload and a list', async ({ request }) => {
  expectError(await upload(request, dana, 'e2e-att-no-such-chat', 'a.csv', 'a,1\n'), 404, 'not_found')
  expectError(await call(request, dana, 'GET', '/api/chats/e2e-att-no-such-chat/files'), 404, 'not_found')
  expectError(await call(request, dana, 'GET', '/api/files/f_AAAAAAAAAAAAAAAAAAAAAA'), 404, 'not_found')
})

test('HTML is kept with the no-network CSP stamped in and SVG cleaned; a GIF and a bad name are refused', async ({ request }) => {
  const chatId = await seedChat(request, dana)
  // The stamp and the clean-up, written here from the S-20 decision (app/shared/files/safe-markup.ts is the code).
  const kept: [string, string, string, string][] = [
    ['page.html', '<html><script>1</script>', 'text/html', `${STAMP}<html><script>1</script>`],
    ['pic.svg', '<svg onload="x"><script>1</script><image href="https://x.test/a.png"/></svg>', 'image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg"><image/></svg>'],
  ]
  for (const [name, body, type, stored] of kept) {
    const r = await upload(request, dana, chatId, name, body)
    expect(r.status, `${name}: ${r.text}`).toBe(201)
    expect(r.json.contentType, name).toBe(type)
    const got = await call(request, dana, 'GET', `/api/files/${r.json.fileId}`)
    expect(got.bytes.toString(), name).toBe(stored)
    expect(got.headers['content-disposition'], name).toBe(`attachment; filename="${name}"; filename*=UTF-8''${name}`)
    expect(got.headers['x-content-type-options'], name).toBe('nosniff')
    expect(got.headers['content-security-policy'], name).toBe("default-src 'none'; sandbox")
    // Never with its own type from a chat either: nothing can show it as a page or a picture from route 41.
    expect(got.headers['content-type'], name).toBe('application/octet-stream')
  }
  const gif = await upload(request, dana, chatId, 'anim.gif', 'GIF89a')
  expect(gif.status, gif.text).toBe(400)
  expect(gif.json.error.code).toBe('invalid')
  for (const name of ['a/b.csv', '', 'x'.repeat(201) + '.csv']) {
    const r = await upload(request, dana, chatId, name, 'a,1\n')
    expect(r.status, `name ${JSON.stringify(name.slice(0, 20))}: ${r.text}`).toBe(400)
    expect(r.json.error.code).toBe('invalid')
  }
  const noHeader = await call(request, dana, 'POST', `/api/chats/${chatId}/attachments`, { bytes: Buffer.from('a,1\n') })
  expect(noHeader.status, noHeader.text).toBe(400)
  expect((await call(request, dana, 'GET', `/api/chats/${chatId}/files`)).json.items.map((i: { name: string }) => i.name).sort()).toEqual(['page.html', 'pic.svg'])
})

test('a file over the 50 MiB cap is refused and nothing is kept', { tag: '@remote' }, async ({ request }) => {
  // The server refuses before reading the body (correct: it never buffers 50 MiB), and wrangler dev's proxy then drops the
  // connection of a client still sending ("Network connection lost", a 500 to the spec). Locally the refusal is proven by
  // server/api/attachments.test.ts (too_large, no byte read, nothing kept); here only a deployed test build runs it.
  test.skip(!process.env.E2E_TEST_BUILD_REMOTE, "wrangler dev's proxy drops an early refusal of a large body; covered by attachments.test.ts locally")
  const chatId = await seedChat(request, dana)
  const r = await upload(request, dana, chatId, 'big.csv', Buffer.alloc(50 * 1024 * 1024 + 1, 0x61))
  expect(r.status, r.text.slice(0, 200)).toBe(400)
  expect(r.json.error.code).toBe('invalid')
  expect((await call(request, dana, 'GET', `/api/chats/${chatId}/files`)).json.items).toEqual([])
})

// W7 PR 2: what needs a container (the per-PR deployment). A turn on the scripted model saves a file; outputs are the team's
// (BD11's second sentence), so any person on the brand reads one, while the chat itself stays the owner's.
test('a file the agent wrote to outputs/ is listed, and downloads for any member as an attachment, byte for byte', { tag: '@remote' }, async ({ request }) => {
  needsContainer()
  const chat = await createChat(request, dana)
  const sent = await send(request, dana, chat, 'scenario:write-output make the table')
  // The turn says two things in order: the text before its Bash call, then the answer after it (textOf joins the parts).
  expect(textOf(await answerOf(request, dana, chat, sent.turnId))).toBe('Writing the table.\nSaved outputs/table.csv.')
  let out: { fileId: string; kind: string; name: string; path: string; bytes: number }[] = []
  await expect.poll(async () => {
    const l = await call(request, dana, 'GET', `/api/chats/${chat}/files`)
    expect(l.status, l.text).toBe(200)
    out = l.json.items.filter((f: { kind: string }) => f.kind === 'output')
    return out.length
  }, { timeout: 60_000, message: 'the saved file in the chat\'s file list' }).toBe(1)
  expect(out[0]).toMatchObject({ kind: 'output', name: 'table.csv', path: 'outputs/table.csv', bytes: Buffer.byteLength('sku,qty\nA1,3\n') })
  for (const who of [dana, leo, admin]) {
    const got = await call(request, who, 'GET', `/api/files/${out[0]!.fileId}`)
    expect(got.status, got.text).toBe(200)
    expect(got.text).toBe('sku,qty\nA1,3\n')
    expect(got.headers['content-disposition']).toMatch(/^attachment;/)
    expect(got.headers['x-content-type-options']).toBe('nosniff')
    expect(got.headers['content-security-policy']).toBe("default-src 'none'; sandbox")
    expect(got.headers['cache-control']).toBe('private, no-store')
  }
  // The chat's own file list stays the owner's.
  for (const other of [leo, admin]) expectError(await call(request, other, 'GET', `/api/chats/${chat}/files`), 404, 'not_found')
})

// An answer of 25 CSVs and a GIF (past the old 20-file cap) saves whole, and the GIF reads back as image/gif.
test('an answer with 25 files and a GIF saves them all', { tag: '@remote' }, async ({ request }) => {
  needsContainer()
  const chat = await createChat(request, dana)
  const sent = await send(request, dana, chat, 'scenario:write-many-outputs write the regions')
  expect(textOf(await answerOf(request, dana, chat, sent.turnId))).toBe('Writing the files.\nSaved 26 files.')
  let out: { fileId: string; name: string; path: string }[] = []
  await expect.poll(async () => {
    const l = await call(request, dana, 'GET', `/api/chats/${chat}/files`)
    expect(l.status, l.text).toBe(200)
    out = l.json.items.filter((f: { kind: string }) => f.kind === 'output')
    return out.length
  }, { timeout: 60_000, message: 'all 26 files in the chat\'s file list' }).toBe(26)
  const gif = out.find(f => f.name === 'anim.gif')
  expect(gif, 'the GIF is among the saved files').toBeDefined()
  const got = await call(request, dana, 'GET', `/api/files/${gif!.fileId}`)
  expect(got.status, got.text).toBe(200)
  expect(got.headers['content-type']).toMatch(/^image\/gif/)
})

// M6 CAP-01: the agent wrote its file to the work folder's root, which the person never gets, and said it saved it. The
// runner's outputs hook refuses that write and says where the file goes; the scenario writes it again to outputs/.
test('a file the agent writes outside outputs/ is refused, and the same turn saves it to outputs/ for the person', { tag: '@remote' }, async ({ request }) => {
  needsContainer()
  const chat = await createChat(request, dana)
  const sent = await send(request, dana, chat, 'scenario:write-outside-outputs save the supplier summary')
  // The scenario's turns each check the one before (the refusal's words included), so the answer comes only on that path.
  expect(textOf(await answerOf(request, dana, chat, sent.turnId))).toBe('Saved outputs/supplier-summary.md.')
  let out: { fileId: string; path: string; bytes: number }[] = []
  await expect.poll(async () => {
    const l = await call(request, dana, 'GET', `/api/chats/${chat}/files`)
    expect(l.status, l.text).toBe(200)
    out = l.json.items.filter((f: { kind: string }) => f.kind === 'output')
    return out.length
  }, { timeout: 60_000, message: 'the saved file in the chat\'s file list' }).toBe(1)
  expect(out[0]).toMatchObject({ path: 'outputs/supplier-summary.md', bytes: Buffer.byteLength(WRITE_OUTSIDE_CONTENT) })
  const got = await call(request, dana, 'GET', `/api/files/${out[0]!.fileId}`)
  expect(got.status, got.text).toBe(200)
  expect(got.text).toBe(WRITE_OUTSIDE_CONTENT)
})

// The runner refuses a zip after the query, so the agent can't hear of it that turn. The chat's next
// turn ends with the server's line naming the file and why; the scenario answers only when its prompt carries that line.
test("a file the runner didn't keep is named, with why, in the chat's next turn", { tag: '@remote' }, async ({ request }) => {
  needsContainer()
  const chat = await createChat(request, dana)
  const first = await send(request, dana, chat, 'scenario:write-refused-type zip the sales pages')
  expect(textOf(await answerOf(request, dana, chat, first.turnId))).toBe('Writing the pages.\nWrote outputs/pages.zip.')
  const l = await call(request, dana, 'GET', `/api/chats/${chat}/files`)
  expect(l.status, l.text).toBe(200)
  expect(l.json.items.filter((f: { kind: string }) => f.kind === 'output')).toHaveLength(0)
  const second = await send(request, dana, chat, 'scenario:told-not-saved where are the pages?')
  expect(textOf(await answerOf(request, dana, chat, second.turnId))).toBe(NOT_SAVED_ANSWER)
})

test('an attachment is named in the turn that carries it: the send is accepted and the turn answers', { tag: '@remote' }, async ({ request }) => {
  needsContainer()
  const chat = await createChat(request, dana)
  const up = await upload(request, dana, chat, 'stock list.csv', 'sku,qty\nmug,12\n')
  expect(up.status, up.text).toBe(201)
  const sent = await send(request, dana, chat, 'scenario:hello look at the attachment')
  expect(sent.runId).toBeTruthy()
  const withFile = await call(request, dana, 'POST', `/api/chats/${chat}/turns`, { json: { clientTurnKey: 'e2e-attach-key-0001', text: 'scenario:hello and again', model: 'sonnet', attachments: [{ fileId: up.json.fileId, name: up.json.name }] } })
  expect([200, 201, 202], withFile.text).toContain(withFile.status)
  expect(textOf(await answerOf(request, dana, chat, withFile.json.turnId))).toBe('Hello from the scripted model.')
  // A file id from another chat is not this chat's input: refused before any run.
  const otherChat = await createChat(request, dana)
  const bad = await call(request, dana, 'POST', `/api/chats/${otherChat}/turns`, { json: { clientTurnKey: 'e2e-attach-key-0002', text: 'scenario:hello', model: 'sonnet', attachments: [{ fileId: up.json.fileId, name: up.json.name }] } })
  expectError(bad, 400, 'invalid')
})

// A warm container keeps a PDF whose hash the file list names, and brings in one whose bytes aren't the chat's. Each turn
// (test/scripted-model/scenarios/kept-files.ts) answers the hashes the agent's own Bash read. `files.restored` is sent
// only by a turn that brought a file's bytes in, so its absence shows the copy on disk was used (not that no request was made:
// runner/test/files/files.test.ts counts those). All four messages must land on one container, as they do seconds apart.
test('a PDF is kept for the next message with the same bytes; a replaced one is read as replaced, and an altered copy is brought in again', { tag: '@remote' }, async ({ request }) => {
  needsContainer()
  test.setTimeout(300_000)
  const sha = (text: string) => createHash('sha256').update(text).digest('hex')
  const chat = await createChat(request, dana)
  const up = await upload(request, dana, chat, 'brief.pdf', KEPT_INPUT)
  expect(up.status, up.text).toBe(201)
  expect(up.json.contentType).toBe('application/pdf')
  /** Plays one message: the hashes the agent read (attachment, then report), and how many files each restore brought in. */
  const play = async (scenario: string) => {
    const tab = await Tab.open(dana)
    try {
      const sent = await send(request, dana, chat, `scenario:${scenario} read the PDFs`)
      tab.attach(sent.runId, 0)
      await tab.until(() => tab.turnFinished(sent.turnId), `the ${scenario} turn to finish`, 120_000)
      const read = textOf(await answerOf(request, dana, chat, sent.turnId)).split('\n')
      return { read, restored: tab.frames(sent.runId).filter(f => f.event.type === 'files.restored' && f.event.turnId === sent.turnId).map(f => f.event.restored) }
    } finally {
      tab.close()
    }
  }
  /** Waits until the chat's current report is `body`: a save is confirmed after its turn's answer. */
  const reportIs = (body: string) => expect.poll(async () => {
    const l = await call(request, dana, 'GET', `/api/chats/${chat}/files`)
    expect(l.status, l.text).toBe(200)
    const report = l.json.items.find((f: { path: string }) => f.path === 'outputs/report.pdf') as { fileId: string } | undefined
    return report === undefined ? null : (await call(request, dana, 'GET', `/api/files/${report.fileId}`)).text
  }, { timeout: 60_000, message: 'the report in the chat\'s files' }).toBe(body)

  expect(await play('kept-files-start')).toEqual({ read: [sha(KEPT_INPUT), sha(KEPT_REPORT)], restored: [1] })
  await reportIs(KEPT_REPORT)
  // The second message: both PDFs are the ones already on disk, byte for byte.
  expect(await play('kept-files-again')).toEqual({ read: [sha(KEPT_INPUT), sha(KEPT_REPORT)], restored: [] })
  // The agent replaces its report (a new file of the same size at the same path) and alters its copy of the attachment.
  expect(await play('kept-files-change')).toEqual({ read: [sha(KEPT_INPUT_ALTERED), sha(KEPT_REPORT_REPLACED)], restored: [] })
  await reportIs(KEPT_REPORT_REPLACED)
  // The report reads as replaced; only the altered attachment is brought in again, as the person sent it.
  expect(await play('kept-files-after')).toEqual({ read: [sha(KEPT_INPUT), sha(KEPT_REPORT_REPLACED)], restored: [1] })
})
