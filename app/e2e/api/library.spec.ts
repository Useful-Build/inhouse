// The Library (P4 W5 routes 62 to 66, acceptance 7; p4-w5.md sections 1 to 4): what it lists to whom, the only byte path and
// its headers, the upload's refusals, delete and restore against `ifRev`, and that a chat's attachment never reaches it.
// The expected answers are written here from the brief's tables. Uploads and downloads run on any build (the API alone);
// the chat-attachment cases seed a chat into the local D1 (`needsLocalD1`: any local test build, CI's included); only the
// chat-output cases play the scripted model's `write-output` scenario in a container, so only they need the multi-config
// build (`needsWatchBuild`).
import { randomBytes } from 'node:crypto'
import { expect, test } from '@playwright/test'
import type { APIRequestContext } from '@playwright/test'
import { actor, allPages, audOf, call, endLiveGrants, expectConflict, expectError, imageBytes, me, mint, newIdentity, personActor } from './kit.ts'
import type { Actor, Reply } from './kit.ts'
import { auditMax, expectOneLine, writeSql } from './db.ts'
import { answerOf, createChat, send } from './chat-kit.ts'
import { needsLocalD1, needsWatchBuild } from './watch-kit.ts'
import { caseFor } from './cases.ts'

const dana = actor('memberA')
const leo = actor('memberB')
const admin = actor('admin')
const inhouse = actor('inhouse')

const run = randomBytes(5).toString('hex')
/** The no-network CSP an HTML file is saved with (S-20), written here from the decision; safe-markup.ts is the code. */
const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'"
/** The CSP tag, then no DNS prefetch and WebRTC taken away before the page's own script (review round 1). */
const META = `<meta http-equiv="Content-Security-Policy" content="${CSP}"><meta http-equiv="x-dns-prefetch-control" content="off"><script>for(const k of['RTCPeerConnection','webkitRTCPeerConnection','mozRTCPeerConnection'])Object.defineProperty(globalThis,k,{value:undefined,writable:false,configurable:false})</script>`
const NO_FILE = 'f_AAAAAAAAAAAAAAAAAAAAAA'

interface File_ { id: string; name: string; type: string; kind: string; place: string; from: string; by: string; madeByAgent: boolean; size: string; rev: number; canDelete?: boolean; link?: { to: string; id?: string }; text?: string; src?: string; frame?: string; at: { ms: number } }

/** An upload; `extra`'s `Content-Type` is the type the request claims (the server must ignore it), the rest are headers. */
const upload = (request: APIRequestContext, who: Actor, name: string | null, body: string | Buffer, extra: Record<string, string> = {}): Promise<Reply> => {
  const { 'Content-Type': claimed, ...headers } = extra
  return call(request, who, 'POST', '/api/library/uploads', {
    bytes: Buffer.from(body), ...(claimed === undefined ? {} : { contentType: claimed }), headers: { ...(name === null ? {} : { 'X-File-Name': encodeURIComponent(name) }), ...headers },
  })
}
const page = async (request: APIRequestContext, who: Actor, query = ''): Promise<{ items: File_[]; nextCursor: string | null }> => {
  const r = await call(request, who, 'GET', `/api/library${query}`)
  expect(r.status, r.text).toBe(200)
  return r.json
}
/** Every page of the Library (`deleted` for the trash), following `nextCursor`; the query's own `?` and `&` are handled here (allPages appends its own `?limit`). */
const pagesOf = async (request: APIRequestContext, who: Actor, deleted = false, limit = 100): Promise<File_[]> => {
  const items: File_[] = []
  let cursor: string | null = null
  do {
    const r = await call(request, who, 'GET', `/api/library?limit=${limit}${deleted ? '&deleted=1' : ''}${cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`}`)
    expect(r.status, r.text).toBe(200)
    items.push(...r.json.items)
    cursor = r.json.nextCursor
  } while (cursor !== null)
  return items
}
const ids = async (request: APIRequestContext, who: Actor) => (await pagesOf(request, who)).map(f => f.id)
const write = (request: APIRequestContext, who: Actor, to: 'delete' | 'restore', items: { id: string; ifRev: number }[]) => call(request, who, 'POST', `/api/library/${to}`, { json: { items } })

test.describe('uploads, listing and the byte path', () => {
  test.describe.configure({ mode: 'serial' })
  const CSV = 'sku,qty\nmug,12\n'
  let csv: File_

  test.beforeAll(async ({ request }) => { await endLiveGrants(request) })
  test.afterAll(async ({ request }) => { await endLiveGrants(request) })

  test('without a JWT, or with a garbage one, every Library route is 401', async ({ request }) => {
    for (const key of ['GET /api/library', 'POST /api/library/uploads', 'GET /api/library/:id/download', 'POST /api/library/delete', 'POST /api/library/restore']) {
      const [method, pattern] = key.split(' ') as [string, string]
      const c = caseFor({ method, pattern })
      for (const token of [null, 'not-a-jwt']) {
        const r = await call(request, dana, method, c.path, { token, ...(c.json === undefined ? {} : { json: c.json }) })
        expectError(r, 401, 'unauthorized')
      }
    }
  })

  test('a Member uploads a CSV: it is kept as the sniffer saw it, listed as the team\'s, with a text preview, and the audit and Activity lines say who', async ({ request }) => {
    const local = !process.env.E2E_TEST_BUILD_REMOTE
    const mark = local ? auditMax() : 0
    const r = await upload(request, dana, `E2E stock list ${run}.csv`, CSV, { 'Content-Type': 'text/html' })
    expect(r.status, r.text).toBe(201)
    csv = r.json
    expect(csv).toMatchObject({
      name: `E2E stock list ${run}.csv`, type: 'CSV', kind: 'documents', place: 'uploads', from: 'Uploaded by Dana Kim', by: 'Dana Kim',
      madeByAgent: false, size: '15 B', rev: 1, canDelete: true, text: CSV,
    })
    expect(csv.id).toMatch(/^f_[A-Za-z0-9_-]{22}$/)
    expect(csv.link, 'an upload has no link').toBeUndefined()
    const feed = await call(request, dana, 'GET', '/api/activity?limit=10')
    expect(feed.json.items.map((l: { text: string }) => l.text), 'Activity names the uploader, not the file').toContain('Dana Kim added 1 file to the Library')
    expect(JSON.stringify(feed.json)).not.toContain(run)
    if (local) {
      const line = expectOneLine(mark, 'library.uploaded', (await me(request, dana)).memberId as string, [run])
      expect(JSON.parse(line.args_json)).toMatchObject({ fileId: csv.id, contentType: 'text/csv', bytes: 15 })
    }
  })

  test('every person sees it, in newest-first pages that hold it once; Inhouse needs a live grant, and can read but not upload', async ({ request }) => {
    for (const who of [dana, leo, admin]) expect((await ids(request, who)), 'listed to everyone').toContain(csv.id)
    const small = await allPages<File_>(request, leo, '/api/library', 1)
    const all = await allPages<File_>(request, leo, '/api/library', 100)
    expect(small.items.map(f => f.id)).toEqual(all.items.map(f => f.id))
    const times = all.items.map(f => f.at.ms)
    expect(times, 'newest first').toEqual([...times].sort((a, b) => b - a))
    expect(new Set(small.items.map(f => f.id)).size).toBe(small.items.length)

    expectError(await call(request, inhouse, 'GET', '/api/library'), 403, 'forbidden', 'grant_required')
    expect((await call(request, admin, 'POST', '/api/grants', { json: { hours: 1 } })).status).toBe(201)
    const read = await call(request, inhouse, 'GET', '/api/library')
    expect(read.status, `a 503 here means support.access lacks the route pattern (PR0 #237): ${read.text}`).toBe(200)
    expectError(await upload(request, inhouse, 'by-inhouse.csv', 'a,1\n'), 403, 'forbidden')
    await endLiveGrants(request)
    for (const q of ['?cursor=not*a*cursor', '?limit=0', '?limit=101', '?deleted=2', '?other=1']) {
      const bad = await call(request, dana, 'GET', `/api/library${q}`)
      expect(bad.status, q).toBe(400)
      expect(bad.json.error.code).toBe('invalid')
    }
  })

  test('the download is the file\'s bytes as an attachment, never inline: nosniff, a sandboxing CSP, the stored type and a safe filename', async ({ request }) => {
    for (const who of [dana, leo, admin]) {
      const got = await call(request, who, 'GET', `/api/library/${csv.id}/download`)
      expect(got.status, got.text).toBe(200)
      expect(got.bytes.toString()).toBe(CSV)
      expect(got.headers['content-type']).toMatch(/^text\/csv/)
      expect(got.headers['content-length']).toBe(String(CSV.length))
      expect(got.headers['content-disposition']).toBe(`attachment; filename="E2E stock list ${run}.csv"; filename*=UTF-8''E2E%20stock%20list%20${run}.csv`)
      expect(got.headers['x-content-type-options']).toBe('nosniff')
      expect(got.headers['content-security-policy']).toBe("default-src 'none'; sandbox")
      expect(got.headers['cache-control']).toBe('private, no-store')
    }
    expect((await call(request, admin, 'POST', '/api/grants', { json: { hours: 1 } })).status).toBe(201)
    expect((await call(request, inhouse, 'GET', `/api/library/${csv.id}/download`)).status, 'Inhouse reads the bytes under a grant').toBe(200)
    await endLiveGrants(request)
  })

  test('an unknown or malformed id answers 404 with no body bytes of a file', async ({ request }) => {
    for (const id of [NO_FILE, 'f_short', 'not-a-file-id', 'c_e2eNobodyAAAAAAAAAAAAA']) {
      const r = await call(request, dana, 'GET', `/api/library/${id}/download`)
      expectError(r, 404, 'not_found')
    }
  })

  test('the stored type is the sniffer\'s, never the request\'s: PNG bytes sent as text/html are a PNG image served from the download URL', async ({ request }) => {
    const r = await upload(request, dana, `E2E picture ${run}.png`, imageBytes('image/png', 64), { 'Content-Type': 'text/html' })
    expect(r.status, r.text).toBe(201)
    expect(r.json).toMatchObject({ type: 'PNG', kind: 'images', src: `/api/library/${r.json.id}/download` })
    const got = await call(request, leo, 'GET', `/api/library/${r.json.id}/download`)
    expect(got.headers['content-type']).toMatch(/^image\/png/)
    expect(got.headers['content-disposition']).toMatch(/^attachment;/)
  })

  test('filenames: control, bidi and path characters are dropped, a non-ASCII name falls back to ASCII with the full name in filename*, and a bad name is refused', async ({ request }) => {
    const messy = await upload(request, dana, `E2E ../evil\u202egnp ${run}.csv`, 'a,1\n')
    expect(messy.status, messy.text).toBe(201)
    expect(messy.json.name).toBe(`E2E ..evilgnp ${run}.csv`)
    const accent = await upload(request, dana, `résumé ${run}.csv`, 'a,1\n')
    expect(accent.status, accent.text).toBe(201)
    const got = await call(request, dana, 'GET', `/api/library/${accent.json.id}/download`)
    expect(got.headers['content-disposition']).toBe(`attachment; filename="r_sum_ ${run}.csv"; filename*=UTF-8''r%C3%A9sum%C3%A9%20${run}.csv`)
    expect((await upload(request, dana, null, 'a,1\n')).status, 'no X-File-Name').toBe(400)
    expect((await upload(request, dana, 'x'.repeat(201) + '.csv', 'a,1\n')).status, '201 characters').toBe(400)
    expect((await upload(request, dana, '\u202e/\\', 'a,1\n')).status, 'nothing left after dropping').toBe(400)
    const broken = await call(request, dana, 'POST', '/api/library/uploads', { bytes: Buffer.from('a,1\n'), headers: { 'X-File-Name': '%E0%A4%A' } })
    expect(broken.status, 'not percent-encoded UTF-8').toBe(400)
  })

  test('a 40 KB markdown file shows its first 16 KB with the cut flag; a short one shows whole without it (S-17)', async ({ request }) => {
    const line = `# Report ${run}\nOne more line of the weekly report.\n`
    const long = line.repeat(Math.ceil(40_000 / line.length))
    const r = await upload(request, dana, `E2E long report ${run}.md`, long)
    expect(r.status, r.text).toBe(201)
    expect(r.json.textCut).toBe(true)
    expect(r.json.text).toBe(long.slice(0, 16 * 1024))
    const listed = (await pagesOf(request, leo)).find(f => f.id === r.json.id) as File_ & { textCut?: boolean }
    expect(listed.textCut).toBe(true)
    expect(listed.text?.length).toBe(16 * 1024)
    const short = await upload(request, dana, `E2E short report ${run}.md`, '# Short\n')
    expect(short.status, short.text).toBe(201)
    expect(short.json.text).toBe('# Short\n')
    expect(short.json.textCut).toBeUndefined()
  })

  test('refusals keep nothing: a GIF, an SVG whose root is not svg, an empty file, a wrong or malformed hash', async ({ request }) => {
    const before = await ids(request, dana)
    const cases: [string, Reply][] = [
      ['gif', await upload(request, dana, `E2E anim ${run}.gif`, 'GIF89a')],
      ['svg without an svg root', await upload(request, dana, `E2E pic ${run}.svg`, '<!DOCTYPE svg><html><script>1</script></html>')],
      ['empty', await upload(request, dana, `E2E empty ${run}.csv`, '')],
      ['wrong sha256', await upload(request, dana, `E2E hash ${run}.csv`, 'a,1\n', { 'x-inhouse-sha256': '0'.repeat(64) })],
      ['malformed sha256', await upload(request, dana, `E2E hash2 ${run}.csv`, 'a,1\n', { 'x-inhouse-sha256': 'xyz' })],
    ]
    for (const [what, r] of cases) {
      expect(r.status, `${what}: ${r.text}`).toBe(400)
      expect(r.json.error.code, what).toBe('invalid')
    }
    expect(await ids(request, dana), 'a refusal leaves no row').toEqual(before)
  })

  test('S-20: an HTML upload is kept with the no-network CSP stamped first and listed with its sandboxed frame; it downloads as an attachment carrying the CSP', async ({ request }) => {
    const r = await upload(request, dana, `E2E dashboard ${run}.html`, '<!DOCTYPE html><html><body><script>document.body.textContent = "ran"</script></body></html>', { 'Content-Type': 'text/plain' })
    expect(r.status, r.text).toBe(201)
    expect(r.json).toMatchObject({ type: 'HTML', kind: 'documents', frame: `/api/library/${r.json.id}/preview` })
    expect(r.json.src).toBeUndefined()
    const got = await call(request, leo, 'GET', `/api/library/${r.json.id}/download`)
    expect(got.bytes.toString()).toBe(`<!DOCTYPE html>${META}<html><body><script>document.body.textContent = "ran"</script></body></html>`)
    expect(got.headers['content-disposition']).toBe(`attachment; filename="E2E dashboard ${run}.html"; filename*=UTF-8''E2E%20dashboard%20${run}.html`)
    expect(got.headers['content-type']).toBe('application/octet-stream')
    expect(got.headers['x-content-type-options']).toBe('nosniff')
  })

  test('S-20: the HTML preview is the stamped page with its own sandboxing no-network CSP, framed only by the app; another type is 404 there', async ({ request }) => {
    const r = await upload(request, dana, `E2E preview ${run}.html`, '<p>hi</p>')
    expect(r.status, r.text).toBe(201)
    for (const who of [dana, leo, admin]) {
      const got = await call(request, who, 'GET', `/api/library/${r.json.id}/preview`)
      expect(got.status, got.text).toBe(200)
      expect(got.bytes.toString()).toBe(`${META}<p>hi</p>`)
      expect(got.headers['content-type']).toBe('text/html; charset=utf-8')
      expect(got.headers['content-security-policy']).toBe(`${CSP}; frame-ancestors 'self'; sandbox allow-scripts`)
      expect(got.headers['x-content-type-options']).toBe('nosniff')
      expect(got.headers['cross-origin-resource-policy']).toBe('same-origin')
      expect(got.headers['cache-control']).toBe('private, no-store')
      expect(got.headers['content-disposition']).toBeUndefined()
      expect(got.headers['x-dns-prefetch-control']).toBe('off')
    }
    expect((await call(request, admin, 'POST', '/api/grants', { json: { hours: 1 } })).status).toBe(201)
    expect((await call(request, inhouse, 'GET', `/api/library/${r.json.id}/preview`)).status, 'Inhouse previews under a grant').toBe(200)
    await endLiveGrants(request)
    expect((await call(request, inhouse, 'GET', `/api/library/${r.json.id}/preview`)).status, 'not without one').toBe(403)
    expectError(await call(request, dana, 'GET', `/api/library/${csv.id}/preview`), 404, 'not_found')
  })

  // Review round 1: a page opened as its own tab has no frame or sandbox attribute around it, so the route answers only
  // the loads the viewer makes (Sec-Fetch-Dest); and nobody outside the brand reaches a preview at all.
  test('S-20: the preview answers a frame (HTML), a picture (SVG) or a fetch; a tab is 404; no outsider reaches it', async ({ request }) => {
    const page = await upload(request, dana, `E2E tab ${run}.html`, '<p>hi</p>')
    const pic = await upload(request, dana, `E2E tab ${run}.svg`, '<svg><circle r="1"/></svg>')
    expect(page.status, page.text).toBe(201)
    expect(pic.status, pic.text).toBe(201)
    const as = (id: string, dest: string) => call(request, leo, 'GET', `/api/library/${id}/preview`, { headers: { 'Sec-Fetch-Dest': dest } })
    for (const [id, dest, status] of [
      [page.json.id, 'iframe', 200], [page.json.id, 'empty', 200], [page.json.id, 'document', 404], [page.json.id, 'image', 404],
      [pic.json.id, 'image', 200], [pic.json.id, 'empty', 200], [pic.json.id, 'document', 404], [pic.json.id, 'iframe', 404],
    ] as const) {
      const got = await as(id, dest)
      expect(got.status, `${id === page.json.id ? 'html' : 'svg'} as ${dest}`).toBe(status)
      if (status === 404) expectError(got, 404, 'not_found')
    }
    // Someone signed in to Access but not invited to the brand, and a token for another brand's app: refused before the
    // route, with no byte of the file. A file id from another brand is one this brand doesn't have: 404.
    const outsider = personActor(newIdentity('preview-outsider'))
    expectError(await call(request, outsider, 'GET', `/api/library/${page.json.id}/preview`), 403, 'forbidden', 'not_invited')
    const foreign = await call(request, dana, 'GET', `/api/library/${page.json.id}/preview`, { token: await mint(dana, { aud: audOf('inhouse') }) })
    expect([401, 403], foreign.text).toContain(foreign.status)
    expect(foreign.text).not.toContain('<p>hi</p>')
    expectError(await call(request, dana, 'GET', `/api/library/${NO_FILE}/preview`), 404, 'not_found')
  })

  test('S-20: an SVG upload is kept cleaned (no script, handler, foreignObject or outside address) and its picture comes from the preview', async ({ request }) => {
    const sent = '<svg onload="alert(1)"><script>alert(2)</script><foreignObject><div>x</div></foreignObject>' +
      '<a href="javascript:alert(3)"><rect fill="url(https://x.test/f)" width="4" height="4"/></a><image href="https://x.test/p.png"/><use href="#r"/></svg>'
    const r = await upload(request, dana, `E2E logo ${run}.svg`, sent)
    expect(r.status, r.text).toBe(201)
    expect(r.json).toMatchObject({ type: 'SVG', kind: 'images', src: `/api/library/${r.json.id}/preview` })
    const clean = '<svg xmlns="http://www.w3.org/2000/svg"><a><rect fill="none" width="4" height="4"/></a><image/><use href="#r"/></svg>'
    expect((await call(request, leo, 'GET', `/api/library/${r.json.id}/download`)).bytes.toString()).toBe(clean)
    const shown = await call(request, leo, 'GET', `/api/library/${r.json.id}/preview`)
    expect(shown.bytes.toString()).toBe(clean)
    expect(shown.headers['content-type']).toBe('image/svg+xml')
    expect(shown.headers['content-security-policy']).toBe("default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; frame-ancestors 'self'; sandbox")
  })

  test('S-20: a CSV whose first cell opens with a tag stays a CSV, kept as sent', async ({ request }) => {
    const body = '<p>Soft linen shirt</p>,12\n<b>Mug</b>,3\n'
    const r = await upload(request, dana, `E2E products ${run}.csv`, body)
    expect(r.status, r.text).toBe(201)
    expect(r.json).toMatchObject({ type: 'CSV', text: body })
    expect((await call(request, leo, 'GET', `/api/library/${r.json.id}/download`)).bytes.toString()).toBe(body)
  })

  test('a file over the 50 MiB cap by one byte is refused and nothing is kept', { tag: '@remote' }, async ({ request }) => {
    // As attachments.spec.ts: wrangler dev's proxy drops the connection of a client still sending after an early refusal, so
    // only a deployed test build runs this; locally the library's own unit test proves the cap.
    test.skip(!process.env.E2E_TEST_BUILD_REMOTE, "wrangler dev's proxy drops an early refusal of a large body; covered by the library unit tests locally")
    const before = await ids(request, dana)
    const r = await upload(request, dana, `E2E big ${run}.csv`, Buffer.alloc(50 * 1024 * 1024 + 1, 0x61))
    expect(r.status, r.text.slice(0, 200)).toBe(400)
    expect(r.json.error.code).toBe('invalid')
    expect(await ids(request, dana)).toEqual(before)
  })

  test('delete and restore: a stale revision fails the whole batch and changes nothing; a deleted file leaves the list and the download and shows only in the trash', async ({ request }) => {
    const other = (await upload(request, leo, `E2E other ${run}.csv`, 'o,1\n')).json as File_
    // One unknown id fails the batch (404) and the known one stays as it was.
    expectError(await write(request, dana, 'delete', [{ id: csv.id, ifRev: 1 }, { id: NO_FILE, ifRev: 1 }]), 404, 'not_found')
    expect((await page(request, dana)).items.find(f => f.id === csv.id)?.rev).toBe(1)
    // A duplicate id, no id, and more than 100 are refused before anything changes.
    for (const items of [[{ id: csv.id, ifRev: 1 }, { id: csv.id, ifRev: 1 }], [], Array.from({ length: 101 }, () => ({ id: csv.id, ifRev: 1 }))]) {
      expect((await write(request, dana, 'delete', items)).status).toBe(400)
    }
    // A stale revision on one of two files: 409 with both as they are, and neither changed.
    const stale = await write(request, leo, 'delete', [{ id: csv.id, ifRev: 1 }, { id: other.id, ifRev: 7 }])
    const current = expectConflict(stale) as { items: File_[] }
    expect(current.items.map(f => [f.id, f.rev]).sort()).toEqual([[csv.id, 1], [other.id, 1]].sort())
    expect(await ids(request, dana)).toEqual(expect.arrayContaining([csv.id, other.id]))

    const gone = await write(request, leo, 'delete', [{ id: csv.id, ifRev: 1 }])
    expect(gone.status, gone.text).toBe(200)
    expect(gone.json.items[0]).toMatchObject({ id: csv.id, rev: 2 })
    expect(await ids(request, dana)).not.toContain(csv.id)
    const trash = (await pagesOf(request, dana, true)).find(f => f.id === csv.id)
    expect(trash, 'the trash lists it').toMatchObject({ id: csv.id, rev: 2 })
    expect(trash?.text, 'the trash holds no contents').toBeUndefined()
    expectError(await call(request, dana, 'GET', `/api/library/${csv.id}/download`), 404, 'not_found')
    // Deleting it again with the old revision is a conflict, not a second delete.
    expectConflict(await write(request, dana, 'delete', [{ id: csv.id, ifRev: 1 }]))

    const back = await write(request, dana, 'restore', [{ id: csv.id, ifRev: 2 }])
    expect(back.status, back.text).toBe(200)
    expect(back.json.items[0]).toMatchObject({ id: csv.id, rev: 3 })
    expect(await ids(request, leo)).toContain(csv.id)
    expect((await call(request, leo, 'GET', `/api/library/${csv.id}/download`)).bytes.toString()).toBe(CSV)
    // A restore of a file that was never deleted is a no-op that answers the file as it is.
    const noop = await write(request, dana, 'restore', [{ id: other.id, ifRev: 1 }])
    expect(noop.status, noop.text).toBe(200)
    expect(noop.json.items[0]).toMatchObject({ id: other.id, rev: 1 })
    // Inhouse under a grant may delete and restore too (route patterns in PR0 #237); the delete is audited and Activity says who.
    expect((await call(request, admin, 'POST', '/api/grants', { json: { hours: 1 } })).status).toBe(201)
    const byInhouse = await write(request, inhouse, 'delete', [{ id: other.id, ifRev: 1 }])
    expect(byInhouse.status, `a 503 here means support.access lacks the write pattern (PR0 #237): ${byInhouse.text}`).toBe(200)
    await endLiveGrants(request)
    expect((await write(request, dana, 'restore', [{ id: other.id, ifRev: 2 }])).status).toBe(200)
  })
})

test.describe('what a person attaches never reaches the Library', () => {
  test.describe.configure({ mode: 'serial' })
  needsLocalD1()
  let danaId: string

  test.beforeAll(async ({ request }) => {
    await endLiveGrants(request)
    danaId = (await me(request, dana)).memberId as string
  })
  test.afterAll(async ({ request }) => {
    await endLiveGrants(request)
  })

  test('a chat\'s attachment is never listed, served or deleted through the Library, by anyone else or by its owner', async ({ request }) => {
    const chat = `e2e-lib-${run}`
    const now = Date.now()
    writeSql('INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, ?, ?, ?, ?)', chat, danaId, 'Private attachment chat', now, now)
    const att = await call(request, dana, 'POST', `/api/chats/${chat}/attachments`, { bytes: Buffer.from('secret,1\n'), headers: { 'X-File-Name': encodeURIComponent(`E2E private ${run}.csv`) } })
    expect(att.status, att.text).toBe(201)
    const id = att.json.fileId as string
    for (const who of [dana, leo, admin]) {
      expect(await ids(request, who), 'an input is never listed').not.toContain(id)
      expectError(await call(request, who, 'GET', `/api/library/${id}/download`), 404, 'not_found')
      expectError(await write(request, who, 'delete', [{ id, ifRev: 1 }]), 404, 'not_found')
    }
    expectError(await call(request, leo, 'GET', `/api/files/${id}`), 404, 'not_found')
    expect((await call(request, dana, 'GET', `/api/files/${id}`)).bytes.toString(), 'the owner still has it through route 41').toBe('secret,1\n')
    writeSql('DELETE FROM chat_files WHERE chat_id = ?', chat)
    writeSql('DELETE FROM chats WHERE id = ?', chat)
  })
})

test.describe('what a chat makes is the team\'s', () => {
  test.describe.configure({ mode: 'serial', timeout: 600_000 })
  needsWatchBuild()

  test.afterAll(async ({ request }) => {
    await endLiveGrants(request)
  })

  test('an agent-made file is the team\'s: only its chat\'s owner sees the chat\'s title and link; a Library delete withdraws it from route 41 for everyone but the owner; restoring reopens it', async ({ request }) => {
    const chat = await createChat(request, dana, undefined, `E2E output chat ${run}`)
    const sent = await send(request, dana, chat, 'scenario:write-output save the table')
    await answerOf(request, dana, chat, sent.turnId)
    const files = await call(request, dana, 'GET', `/api/chats/${chat}/files`)
    expect(files.status, files.text).toBe(200)
    const output = (files.json.items as { fileId: string; kind: string; name: string }[]).find(f => f.kind === 'output' && f.name === 'table.csv')
    expect(output, 'the turn saved outputs/table.csv').toBeTruthy()
    const id = output!.fileId

    const own = (await page(request, dana)).items.find(f => f.id === id) ?? (await pagesOf(request, dana)).find(f => f.id === id)
    expect(own).toMatchObject({ place: 'chats', from: `Chat: E2E output chat ${run}`, by: 'Inhouse agent', madeByAgent: true, link: { to: 'chat', id: chat } })
    for (const who of [leo, admin]) {
      const theirs = (await pagesOf(request, who)).find(f => f.id === id)
      expect(theirs, 'listed to everyone').toMatchObject({ place: 'chats', from: 'From a chat by Dana Kim', madeByAgent: true })
      expect(theirs?.link, 'no link, no title for anyone but the owner').toBeUndefined()
      expect(JSON.stringify(theirs)).not.toContain('E2E output chat')
    }
    const viaLibrary = await call(request, leo, 'GET', `/api/library/${id}/download`)
    expect(viaLibrary.status, viaLibrary.text).toBe(200)
    expect(viaLibrary.bytes.toString()).toBe('sku,qty\nA1,3\n')
    expect((await call(request, leo, 'GET', `/api/files/${id}`)).status, 'route 41 serves an output to any person').toBe(200)

    const gone = await write(request, leo, 'delete', [{ id, ifRev: 1 }])
    expect(gone.status, gone.text).toBe(200)
    expectError(await call(request, leo, 'GET', `/api/files/${id}`), 404, 'not_found')
    expectError(await call(request, admin, 'GET', `/api/files/${id}`), 404, 'not_found')
    expect((await call(request, dana, 'GET', `/api/files/${id}`)).status, 'the owner still sees it in the chat').toBe(200)
    expectError(await call(request, dana, 'GET', `/api/library/${id}/download`), 404, 'not_found')
    const back = await write(request, dana, 'restore', [{ id, ifRev: gone.json.items[0].rev }])
    expect(back.status, back.text).toBe(200)
    expect((await call(request, leo, 'GET', `/api/files/${id}`)).status, 'a restore reopens it').toBe(200)
  })
})
