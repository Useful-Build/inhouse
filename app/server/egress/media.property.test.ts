// The save of a connected tool's media (egress/media.ts) on the real D1 and R2, the network faked. Ways it could go
// wrong, written first:
//  1. host: a request goes to a host the review doesn't list (a subdomain, a look-alike, an address literal, another
//     port, a user in front, plain http), to one of Inhouse's own hosts, or to a listed name that resolves to a private address;
//  2. redirect: a listed host hands the request to another host; a loop is followed without end; a hop goes unchecked
//     or unrecorded;
//  3. size: a body with no declared length, a wrong one or one over the cap is kept, or leaves a row or an object behind;
//     the answer's room is passed;
//  4. type: markup, a document or text is kept because of its name or the type the server claims, or a refused body
//     leaves something behind;
//  5. a poll that names the same files again saves copies, or a read with many files saves without bound;
//  6. one bad file stops the rest, or takes their turn on this read and every later one; a turn that is over still gets a file shown;
//  7. two reads at once, or a poll before the first save is confirmed, save and show one file twice;
//  8. a resolver or a host that never answers holds the tool's answer past the time one read's saves may take.
import { fc, test } from '@fast-check/vitest'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import { sniffType } from '../../shared/files/sniff.ts'
import { runs } from '../../shared/testing/prop-runs.ts'
import { chatFileKey } from '../db/r2-keys.ts'
import { newFileId } from '../files-io/bytes.ts'
import { FILE_CAPS, TOOL_MEDIA_TYPES } from '../files-io/caps.ts'
import { fileStore } from '../files-io/store.ts'
import { concat, gif, JPEG, noise, png, webp, bytes as utf8 } from '../files-io/testing/images.ts'
import { HubTurnCache } from './hub.ts'
import { MEDIA_FILE_MS, MEDIA_HEADERS, MEDIA_MAX_REDIRECTS, MEDIA_READ_BUDGET_MS, MEDIA_SAVES_PER_READ, MEDIA_SAVING_MS, mediaFileName, saveToolMedia, type MediaDeps } from './media.ts'
import { DOH_URL } from './webfetch.ts'

const numRuns = runs('default')
const db = env.DB
const files = fileStore({ db, bucket: env.FILES })
const HOST = 'media-bucket.storage.example'
const OTHER = 'cdn.studio.example'
const OWN = 'brand.inhouse.example'
const PUBLIC_IP = '93.184.216.34'
let n = 0
const uniq = () => `${++n}-${Math.random().toString(36).slice(2, 8)}`
const hexBytes = (h: string) => Uint8Array.from(h.match(/../g)!.map(b => parseInt(b, 16)))
/** The opening of a real MP4 (an `ftyp` box, then `moov`) and of a WebM (EBML with the `webm` DocType). */
const MP4 = hexBytes('0000002066747970' + '69736f6d00000200' + '69736f6d69736f32' + '617663316d703431' + '000007f66d6f6f76')
const WEBM = concat(hexBytes('1a45dfa39f42868101' + '42f78101' + '42f28104' + '42f38108' + '428284'), utf8('webm'), hexBytes('4287810242858102'))

beforeAll(async () => {
  await db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, name, email_norm, created_at_ms) VALUES ('m_egress_media', 'person', 'member', 'active', 'Ada', 'egress-media@example.com', 1)").run()
})

type Served = (url: URL, init: RequestInit | undefined) => Response
/** A body with its true length declared, as a storage host answers. */
const file = (body: Uint8Array, headers: Record<string, string> = {}) => () => new Response(body as Uint8Array<ArrayBuffer>, { headers: { 'content-length': String(body.length), ...headers } })
const redirect = (to: string, status = 302) => () => new Response(null, { status, headers: { location: to } })

/** The network: DNS over HTTPS answers `dns[name]` (a public address unless said), and each media address answers its route. */
function net(routes: Record<string, Served>, dns: Record<string, string> = {}) {
  const asked: { url: URL; init: RequestInit | undefined }[] = []
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    if (`${url.origin}${url.pathname}` === DOH_URL) {
      return Response.json({ Status: 0, Answer: url.searchParams.get('type') === 'A' ? [{ type: 1, data: dns[url.searchParams.get('name')!] ?? PUBLIC_IP }] : [] })
    }
    asked.push({ url, init })
    return (routes[`${url.origin}${url.pathname}`] ?? (() => new Response('gone', { status: 404 })))(url, init)
  }) as typeof fetch
  return { f, asked }
}

async function setup(over: Partial<MediaDeps> = {}) {
  const chatId = `chat-${uniq()}`
  await db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, 'm_egress_media', 'Media', 1, 1)").bind(chatId).run()
  const grant = { chatId, turnId: `t_${uniq()}` }
  const recorded: string[] = []
  const shown: string[] = []
  const logs: Record<string, unknown>[] = []
  // Each reading is a millisecond on, so the rows a read saves keep the order it named them in.
  let clock = 1_000
  // One isolate's memory of what failed, kept across this chat's reads.
  const tried = new HubTurnCache()
  const deps = (f: typeof fetch): MediaDeps => ({
    files, fetch: f, ownHosts: () => [OWN], record: async r => void recorded.push(r.host),
    // The BrandAgent's part: the store's own confirm, then the `file` event.
    emit: async (turnId, path, sha256) => {
      const kept = await files.confirm(chatId, turnId, path, sha256, 2)
      if (kept) shown.push(path)
      return kept !== null
    },
    tried, timeout: ms => AbortSignal.timeout(ms), newFileId, now: () => ++clock, log: e => void logs.push(e), ...over,
  })
  const rows = async () => (await db.prepare("SELECT path, state, content_type, bytes, r2_key FROM chat_files WHERE chat_id = ? AND kind = 'output' ORDER BY created_at_ms, id").bind(chatId).all<{ path: string; state: string; content_type: string; bytes: number; r2_key: string }>()).results
  const objects = async () => (await env.FILES.list({ prefix: chatFileKey(chatId, '') })).objects.length
  /** Nothing of a refused file is left: no row, no object. */
  const clean = async () => {
    expect(await rows()).toEqual([])
    expect(await objects()).toBe(0)
  }
  return { grant, deps, recorded, shown, logs, rows, objects, clean }
}
const save = (s: Awaited<ReturnType<typeof setup>>, f: typeof fetch, urls: string[], hosts: string[] = [HOST]) => saveToolMedia(s.grant, 'mcp:studio', { hosts, urls }, s.deps(f))
const at = (path: string, sig = 'a1') => `https://${HOST}/${path}?X-Sig=${sig}&X-Expires=7200`
const nameOf = (url: string) => mediaFileName('mcp:studio', new URL(url))

describe('a named file is fetched once and kept as the chat\'s own', () => {
  it('a picture and a video are saved by their bytes, shown, and recorded by host; the request carries only our headers', async () => {
    const s = await setup()
    const image = concat(await png(), noise(300))
    const clip = concat(MP4, noise(900))
    const w = net({ [`https://${HOST}/runs/7/1.png`]: file(image, { 'content-type': 'binary/octet-stream' }), [`https://${HOST}/runs/7/clip.mp4`]: file(clip) })
    const out = await save(s, w.f, [at('runs/7/1.png'), at('runs/7/clip.mp4')])
    const names = [await nameOf(at('runs/7/1.png')), await nameOf(at('runs/7/clip.mp4'))]
    expect(out).toEqual({ saved: names, already: [], failed: 0, retry: 0, left: 0, cut: 0, deleted: 0 })
    expect(names[0]).toMatch(/^studio-[0-9a-f]{10}\.png$/)
    expect(names[1]).toMatch(/^studio-[0-9a-f]{10}\.mp4$/)
    expect((await s.rows()).map(r => [r.path, r.state, r.content_type, r.bytes])).toEqual([
      [`outputs/${names[0]}`, 'saved', 'image/png', image.length], [`outputs/${names[1]}`, 'saved', 'video/mp4', clip.length],
    ])
    for (const [i, body] of [image, clip].entries()) {
      const kept = await env.FILES.get((await s.rows())[i]!.r2_key)
      expect(new Uint8Array(await kept!.arrayBuffer())).toEqual(body)
    }
    expect(s.shown).toEqual(names.map(x => `outputs/${x}`))
    expect(s.recorded).toEqual([HOST, HOST])
    expect(w.asked.map(a => [a.url.href, a.init?.method, a.init?.redirect, a.init?.headers])).toEqual([[at('runs/7/1.png'), 'GET', 'manual', MEDIA_HEADERS], [at('runs/7/clip.mp4'), 'GET', 'manual', MEDIA_HEADERS]])
  })

  it('the name is the file\'s, not the signature\'s: a poll that signs the same files anew fetches nothing and names them as held', async () => {
    const s = await setup()
    const w = net({ [`https://${HOST}/runs/7/1.png`]: file(await png()), [`https://${HOST}/runs/7/2.webm`]: file(concat(WEBM, noise(64))) })
    const first = await save(s, w.f, [at('runs/7/1.png', 'a1'), at('runs/7/2.webm', 'a1')])
    expect(first.saved).toHaveLength(2)
    const again = net({})
    expect(await save(s, again.f, [at('runs/7/1.png', 'b2'), at('runs/7/2.webm', 'b2')])).toEqual({ saved: [], already: first.saved, failed: 0, retry: 0, left: 0, cut: 0, deleted: 0 })
    expect(again.asked).toEqual([])
    expect(await s.rows()).toHaveLength(2)
    expect(await s.objects()).toBe(2)
    // Two files never share a name; an ending that isn't a media one is left off (the type is read from the bytes).
    expect(await nameOf(at('runs/7/1.png'))).not.toBe(await nameOf(at('runs/8/1.png')))
    expect(await nameOf(`https://${HOST}/files/abc.svg`)).toMatch(/^studio-[0-9a-f]{10}$/)
    expect(await nameOf(`https://${HOST}/files/abc`)).toMatch(/^studio-[0-9a-f]{10}$/)
  })

  it('an address with no query that every read of a job repeats is saved once per chat, never once per read', async () => {
    const cdn = 'cdn-files.studio.example'
    const image = `https://${cdn}/user_x1/hf_20261217_223012_job-a.png`
    const video = `https://${cdn}/user_x1/hf_20261217_223012_job-b.mp4`
    const w = net({ [image]: file(await png()), [video]: file(concat(MP4, noise(64))) })
    const s = await setup()
    const first = await save(s, w.f, [image, video], [cdn])
    expect([first.saved.length, first.already]).toEqual([2, []])
    for (let i = 0; i < 2; i++) expect(await save(s, w.f, [image, video], [cdn])).toMatchObject({ saved: [], already: first.saved, failed: 0 })
    expect(w.asked).toHaveLength(2)
    expect(await s.rows()).toHaveLength(2)
    // Another chat that reads the same job keeps its own copy: each chat's files are its own.
    const t = await setup()
    expect((await save(t, w.f, [image], [cdn])).saved).toEqual([first.saved[0]])
    expect(w.asked).toHaveLength(3)
  })

  it('a file the person deleted in the Library is neither named as held nor fetched again; restored, it is held again', async () => {
    const s = await setup()
    const w = net({ [`https://${HOST}/runs/7/1.png`]: file(await png()), [`https://${HOST}/runs/7/2.png`]: file(concat(await png(), noise(40))) })
    const first = await save(s, w.f, [at('runs/7/1.png'), at('runs/7/2.png')])
    expect(first.saved).toHaveLength(2)
    const [gone] = await db.prepare("SELECT id FROM chat_files WHERE chat_id = ? AND path = ?").bind(s.grant.chatId, `outputs/${first.saved[0]}`).raw<[string]>()
    // The Library's delete: a mark on the file, which waits in the trash; its chat row stays saved.
    await db.prepare("INSERT INTO library_marks (file_id, source, deleted_at_ms, deleted_by, rev) VALUES (?, 'chat', 5, 'm_egress_media', 2)").bind(gone![0]).run()
    const again = net({})
    expect(await save(s, again.f, [at('runs/7/1.png', 'b2'), at('runs/7/2.png', 'b2')])).toEqual({ saved: [], already: [first.saved[1]], failed: 0, retry: 0, left: 0, cut: 0, deleted: 1 })
    expect(again.asked).toEqual([])
    expect(await s.rows()).toHaveLength(2)
    expect(s.logs.at(-1)).toMatchObject({ event: 'egress_media', already: 1, deleted: 1 })
    await db.prepare('UPDATE library_marks SET deleted_at_ms = NULL, deleted_by = NULL, rev = 3 WHERE file_id = ?').bind(gone![0]).run()
    expect(await save(s, again.f, [at('runs/7/1.png', 'c3')])).toEqual({ saved: [], already: [first.saved[0]], failed: 0, retry: 0, left: 0, cut: 0, deleted: 0 })
    expect(again.asked).toEqual([])
  })

  it('a read with many files saves the first few and counts the rest as left; the next read saves them', async () => {
    const s = await setup()
    const body = await png()
    const urls = Array.from({ length: MEDIA_SAVES_PER_READ + 3 }, (_, i) => at(`runs/9/${i}.png`))
    const w = net(Object.fromEntries(urls.map(u => [u.split('?')[0]!, file(body)])))
    const first = await save(s, w.f, urls)
    expect([first.saved.length, first.already.length, first.failed, first.left]).toEqual([MEDIA_SAVES_PER_READ, 0, 0, 3])
    expect(w.asked).toHaveLength(MEDIA_SAVES_PER_READ)
    const second = await save(s, w.f, urls)
    expect([second.saved.length, second.already.length, second.failed, second.left]).toEqual([3, MEDIA_SAVES_PER_READ, 0, 0])
    expect(await s.rows()).toHaveLength(urls.length)
  })

  it('one file that fails leaves the others saved: a link that has run out, a network that throws, a body that breaks part-way', async () => {
    const s = await setup()
    const good = await png()
    const broken = () => new Response(new ReadableStream<Uint8Array>({ start(c) { c.enqueue(good.subarray(0, 20)); c.error(new Error('reset')) } }), { headers: { 'content-length': String(good.length) } })
    const w = net({
      [`https://${HOST}/a.png`]: () => new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403 }),
      [`https://${HOST}/b.png`]: () => { throw new Error('connection reset') },
      [`https://${HOST}/c.png`]: broken,
      [`https://${HOST}/d.png`]: file(good),
    })
    const out = await save(s, w.f, [at('a.png'), at('b.png'), at('c.png'), at('d.png'), 'not an address'])
    expect(out).toEqual({ saved: [await nameOf(at('d.png'))], already: [], failed: 1, retry: 3, left: 0, cut: 0, deleted: 0 })
    expect((await s.rows()).map(r => r.state)).toEqual(['saved'])
    expect(await s.objects()).toBe(1)
    expect(s.logs.filter(l => l.event === 'egress_media_refused').map(l => l.why)).toEqual(['unavailable', 'body', 'body'])
    expect(s.logs.at(-1)).toMatchObject({ event: 'egress_media', connection: 'mcp:studio', saved: 1, already: 0, failed: 1, retry: 3, left: 0, cut: 0, deleted: 0 })
    // No log line carries an address.
    expect(JSON.stringify(s.logs)).not.toContain(HOST)
  })

  it('a request whose record can\'t be written never goes out; a turn that is over shows nothing and counts as not saved', async () => {
    const unrecorded = await setup({ record: async () => { throw new Error('d1 down') } })
    const w = net({ [`https://${HOST}/a.png`]: file(await png()) })
    expect(await save(unrecorded, w.f, [at('a.png')])).toMatchObject({ saved: [], failed: 0, retry: 1 })
    expect(w.asked).toEqual([])
    await unrecorded.clean()
    const over = await setup({ emit: async () => false })
    expect(await save(over, w.f, [at('a.png')])).toMatchObject({ saved: [], failed: 1, retry: 0 })
    expect(over.shown).toEqual([])
    await over.clean()
  })

  it('the BrandAgent\'s answer is lost: a file it had confirmed stays, one it never heard of is dropped, and the next read is right about both', async () => {
    const w = net({ [`https://${HOST}/a.png`]: file(await png()) })
    const unheard = await setup({ emit: async () => { throw new Error('object reset') } })
    expect(await save(unheard, w.f, [at('a.png')])).toMatchObject({ saved: [], failed: 0, retry: 1 })
    await unheard.clean()
    const heard = await setup()
    const path = `outputs/${await nameOf(at('a.png'))}`
    const lost: MediaDeps = { ...heard.deps(w.f), emit: async (turnId, p, sha256) => { await files.confirm(heard.grant.chatId, turnId, p, sha256, 2); throw new Error('object reset') } }
    expect(await saveToolMedia(heard.grant, 'mcp:studio', { hosts: [HOST], urls: [at('a.png')] }, lost)).toMatchObject({ saved: [], failed: 0, retry: 1 })
    expect((await heard.rows()).map(r => [r.path, r.state])).toEqual([[path, 'saved']])
    expect(await heard.objects()).toBe(1)
    expect(await save(heard, w.f, [at('a.png', 'b2')])).toMatchObject({ saved: [], already: [await nameOf(at('a.png'))], failed: 0, retry: 0 })
  })

  it('the files store failing for one file counts it as not saved and the others are still saved', async () => {
    const s = await setup()
    const bad = `outputs/${await nameOf(at('a.png'))}`
    const body = await png()
    const w = net({ [`https://${HOST}/a.png`]: file(body), [`https://${HOST}/b.png`]: file(body) })
    const d: MediaDeps = { ...s.deps(w.f), files: { ...files, outputAt: async (slot, since) => { if (slot.path === bad) throw new Error('d1 down'); return files.outputAt(slot, since) } } }
    expect(await saveToolMedia(s.grant, 'mcp:studio', { hosts: [HOST], urls: [at('a.png'), at('b.png')] }, d)).toEqual({ saved: [await nameOf(at('b.png'))], already: [], failed: 0, retry: 1, left: 0, cut: 0, deleted: 0 })
  })
})

describe('files that fail never keep the others from their turn (failure 6)', () => {
  const names = (urls: string[]) => Promise.all(urls.map(nameOf))
  const oversized = () => new Response('', { headers: { 'content-length': String(FILE_CAPS.maxFileBytes + 1) } })

  it('more files than one read saves are refused first, and the good ones after them are saved by that same read', async () => {
    const s = await setup()
    const bad = Array.from({ length: MEDIA_SAVES_PER_READ }, (_, i) => at(`big/${i}.mp4`))
    const good = [at('a.png'), at('b.png')]
    const body = await png()
    const w = net(Object.fromEntries([...bad.map(u => [u.split('?')[0]!, oversized] as const), ...good.map(u => [u.split('?')[0]!, file(body)] as const)]))
    expect(await save(s, w.f, [...bad, ...good])).toEqual({ saved: await names(good), already: [], failed: bad.length, retry: 0, left: 0, cut: 0, deleted: 0 })
    expect(await save(s, w.f, [...bad, ...good])).toEqual({ saved: [], already: await names(good), failed: bad.length, retry: 0, left: 0, cut: 0, deleted: 0 })
  })

  it('a host that answers for a moment badly is tried again; one that says the file is gone is not promised', async () => {
    for (const [status, passing] of [[500, true], [503, true], [429, true], [408, true], [403, true], [404, false], [410, false], [204, false]] as const) {
      const s = await setup()
      const w = net({ [`https://${HOST}/a.png`]: () => new Response(null, { status }) })
      expect(await save(s, w.f, [at('a.png')]), String(status)).toMatchObject({ saved: [], failed: passing ? 0 : 1, retry: passing ? 1 : 0 })
      await s.clean()
    }
  })

  /** A body that sends its first bytes and then nothing, and never hears that its request was given up. */
  const stalls = (body: Uint8Array) => () => new Response(new ReadableStream<Uint8Array>({ start(c) { c.enqueue(body.subarray(0, 20)) } }), { headers: { 'content-length': String(body.length) } })

  it('a first file that stalls, before its headers or after them, takes only its own time: the next one is saved by the same read', async () => {
    const body = await png()
    for (const after of [false, true]) {
      const asked: number[] = []
      const s = await setup({ timeout: ms => { asked.push(ms); return AbortSignal.timeout(asked.length === 1 ? 30 : ms) } })
      const w = net({ [`https://${HOST}/stall.png`]: stalls(body), [`https://${HOST}/b.png`]: file(body) })
      const f = ((input: RequestInfo | URL, init?: RequestInit) => {
        if (after || !String(input).includes('/stall.png')) return w.f(input, init)
        return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))))
      }) as typeof fetch
      expect(await save(s, f, [at('stall.png'), at('b.png')]), String(after)).toEqual({ saved: [await nameOf(at('b.png'))], already: [], failed: 0, retry: 1, left: 0, cut: 0, deleted: 0 })
      expect(asked).toEqual([MEDIA_FILE_MS, MEDIA_FILE_MS])
      expect(MEDIA_FILE_MS * 2).toBeLessThan(MEDIA_READ_BUDGET_MS)
      // The stalled file leaves no row and no object.
      expect((await s.rows()).map(r => r.path)).toEqual([`outputs/${await nameOf(at('b.png'))}`])
      expect(await s.objects()).toBe(1)
    }
  })

  it('with more stalled files ahead than one read has time for, every good file is still saved within a few reads', async () => {
    // A stalled file costs its whole limit on this clock; everything else is free.
    let clock = 1_000
    const s = await setup({ now: () => clock, timeout: ms => Object.assign(AbortSignal.timeout(60_000), { ms }) })
    const stuck = Array.from({ length: 9 }, (_, i) => at(`stuck/${i}.mp4`))
    const good = [at('a.png'), at('b.png')]
    const w = net(Object.fromEntries(good.map(u => [u.split('?')[0]!, file(JPEG)])))
    const requests: string[] = []
    const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).includes('/stuck/')) return w.f(input, init)
      requests.push(new URL(String(input)).pathname)
      clock += (init!.signal as AbortSignal & { ms: number }).ms
      throw new Error('timed out')
    }) as typeof fetch
    const reads = []
    for (let i = 0; i < 4; i++) reads.push(await save(s, f, [...stuck, ...good]))
    // Three stalls fill a read. The files not tried yet come before the ones that failed.
    expect(reads.map(o => [o.saved.length, o.retry, o.left])).toEqual([[0, 3, 8], [0, 3, 8], [0, 3, 8], [2, 3, 6]])
    // Then the one tried longest ago comes first, so one that recovers isn't kept waiting by the others either.
    expect(requests).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 0, 1, 2].map(i => `/stuck/${i}.mp4`))
  })

  it('what the hub cut off is passed on as it came', async () => {
    const s = await setup()
    const w = net({ [`https://${HOST}/a.png`]: file(await png()) })
    expect(await saveToolMedia(s.grant, 'mcp:studio', { hosts: [HOST], urls: [at('a.png')], cut: 8 }, s.deps(w.f))).toEqual({ saved: [await nameOf(at('a.png'))], already: [], failed: 0, retry: 0, left: 0, cut: 8, deleted: 0 })
  })
})

describe('one file, read twice at once (failure 7)', () => {
  it('two reads that name the same files under different signatures save and show each once', async () => {
    const s = await setup()
    const body = await png()
    const paths = ['a.png', 'b.png', 'c.png']
    const w = net(Object.fromEntries(paths.map(p => [`https://${HOST}/${p}`, file(body)])))
    const reads = await Promise.all(['a1', 'b2', 'c3'].map(sig => save(s, w.f, paths.map(p => at(p, sig)))))
    const names = await Promise.all(paths.map(p => nameOf(at(p))))
    // Each file is saved by exactly one read; another names it as held or as left, never as failed.
    expect(reads.flatMap(r => r.saved).sort()).toEqual([...names].sort())
    for (const r of reads) expect([r.failed, r.saved.length + r.already.length + r.left]).toEqual([0, paths.length])
    expect([...s.shown].sort()).toEqual(names.map(x => `outputs/${x}`).sort())
    expect((await s.rows()).map(r => r.state)).toEqual(['saved', 'saved', 'saved'])
    expect(await s.objects()).toBe(3)
  })

  it('a file whose bytes are in but whose confirm still waits is held: the next poll doesn\'t fetch it', async () => {
    const s = await setup({ emit: async () => true })
    const w = net({ [`https://${HOST}/a.png`]: file(await png()) })
    expect((await save(s, w.f, [at('a.png')])).saved).toHaveLength(1)
    expect((await s.rows()).map(r => r.state)).toEqual(['pending'])
    expect(await save(s, w.f, [at('a.png', 'b2')])).toEqual({ saved: [], already: [await nameOf(at('a.png'))], failed: 0, retry: 0, left: 0, cut: 0, deleted: 0 })
    expect(w.asked).toHaveLength(1)
  })

  it('a save another read has under way is left, and one that died part-way frees its path after a while', async () => {
    const s = await setup()
    const w = net({ [`https://${HOST}/a.png`]: file(await png()) })
    const name = await nameOf(at('a.png'))
    const id = newFileId()
    expect(await files.reserveOutput({ id, chatId: s.grant.chatId, turnId: s.grant.turnId, path: `outputs/${name}`, name, r2Key: chatFileKey(s.grant.chatId, id), nowMs: 1_000, bytes: 10 }, FILE_CAPS.maxFilesPerTurn)).toBe(true)
    expect(await save(s, w.f, [at('a.png')])).toEqual({ saved: [], already: [], failed: 0, retry: 0, left: 1, cut: 0, deleted: 0 })
    expect(w.asked).toEqual([])
    const later: MediaDeps = { ...s.deps(w.f), now: () => 1_001 + MEDIA_SAVING_MS }
    expect(await saveToolMedia(s.grant, 'mcp:studio', { hosts: [HOST], urls: [at('a.png')] }, later)).toMatchObject({ saved: [name], left: 0 })
    // The same when its bytes were in and it died before the BrandAgent heard of it.
    const t = await setup()
    const silent = newFileId()
    const slot = { chatId: t.grant.chatId, turnId: t.grant.turnId, path: `outputs/${name}` }
    expect(await files.reserveOutput({ ...slot, id: silent, name, r2Key: chatFileKey(slot.chatId, silent), nowMs: 1_000, bytes: 10 }, FILE_CAPS.maxFilesPerTurn)).toBe(true)
    expect(await files.completeOutput(silent, { contentType: 'image/png', bytes: 10, sha256: 'a'.repeat(64) })).toBe(true)
    expect(await save(t, w.f, [at('a.png')])).toMatchObject({ saved: [], already: [name] })
    expect(await saveToolMedia(t.grant, 'mcp:studio', { hosts: [HOST], urls: [at('a.png')] }, { ...t.deps(w.f), now: () => 1_001 + MEDIA_SAVING_MS })).toMatchObject({ saved: [name], already: [] })
    expect(t.shown).toEqual([`outputs/${name}`])
  })
})

describe('time (failure 8)', () => {
  /** Never answers, and gives up only when its signal says so, as the runtime's fetch does. */
  const hangs = (init: RequestInit | undefined) => new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))))
  /** A clock that has used all but 30 ms of the read's time once the first file is looked at. */
  const nearlyOver = () => { let reads = 0; return () => (reads++ === 0 ? 1_000 : 1_000 + MEDIA_READ_BUDGET_MS - 30) }

  it('a resolver or a host that never answers fails its file within the read\'s time', async () => {
    const resolver = await setup({ now: nearlyOver() })
    expect(await save(resolver, ((_: RequestInfo | URL, init?: RequestInit) => hangs(init)) as typeof fetch, [at('a.png')])).toMatchObject({ saved: [], failed: 0, retry: 1 })
    await resolver.clean()
    const host = await setup({ now: nearlyOver() })
    const w = net({})
    const f = ((input: RequestInfo | URL, init?: RequestInit) => (String(input).startsWith(DOH_URL) ? w.f(input, init) : hangs(init))) as typeof fetch
    expect(await save(host, f, [at('a.png')])).toMatchObject({ saved: [], failed: 0, retry: 1 })
    await host.clean()
  })
})

describe('host (failure 1)', () => {
  const variants = (path: string) => [
    `https://x.${HOST}/${path}`, `https://${HOST}.evil.example/${path}`, `https://evil.example/${path}`, `https://evil.example/${HOST}/${path}`,
    `https://${HOST}:8443/${path}`, `https://user@${HOST}/${path}`, `https://user:pw@${HOST}/${path}`, `http://${HOST}/${path}`,
    `https://10.0.0.8/${path}`, `https://93.184.216.34/${path}`, `https://[::1]/${path}`, `https://${OWN}/${path}`, `https://${OTHER}/${path}`,
  ]

  // Half the picks are the listed host itself, so a save and a refusal meet in most reads.
  test.prop([fc.array(fc.tuple(fc.nat(25), fc.stringMatching(/^[a-z0-9]{1,8}\.(png|mp4)$/)), { minLength: 1, maxLength: MEDIA_SAVES_PER_READ })], {
    numRuns,
    // The listed host's file, then the same file with a user in front: one file, so the second is the one already held.
    examples: [[[[13, 'z.mp4'], [5, 'z.mp4'], [0, 'a.mp4']]]],
  })(
    'whatever addresses a read hands on, a request only ever goes to an exact listed host over https, and only those are saved', async picks => {
      const s = await setup()
      const body = await png()
      // Every host answers a real picture: only the check stands between an address and a save.
      const urls = [...new Set(picks.map(([i, path]) => variants(path)[i] ?? `https://${HOST}/${path}`))]
      const w = net(Object.fromEntries(urls.map(u => { const x = new URL(u); return [`${x.origin}${x.pathname}`, file(body)] })))
      // Inhouse's own host stays refused even when a list names it.
      const out = await save(s, w.f, urls, [HOST, OWN])
      const good = urls.filter(u => u.startsWith(`https://${HOST}/`))
      for (const a of w.asked) expect([a.url.protocol, a.url.host]).toEqual(['https:', HOST])
      expect(w.asked.map(a => a.url.href)).toEqual(good)
      // A refused address is the file before it when both have one origin and path (only a user in front differs, and the
      // origin leaves that out): that file is held by then, so it is named as held and still never asked for.
      const held = urls.filter((u, i) => !good.includes(u) && urls.slice(0, i).some(g => good.includes(g) && new URL(g).origin + new URL(g).pathname === new URL(u).origin + new URL(u).pathname))
      expect(out).toEqual({ saved: await Promise.all(good.map(nameOf)), already: await Promise.all(held.map(nameOf)), failed: urls.length - good.length - held.length, retry: 0, left: 0, cut: 0, deleted: 0 })
      expect(await s.rows()).toHaveLength(good.length)
      expect(s.recorded).toEqual(good.map(() => HOST))
    })

  it('a listed name that resolves to a private address, or doesn\'t resolve, is never asked', async () => {
    const body = await png()
    for (const dns of [{ [HOST]: '10.0.0.8' }, { [HOST]: '169.254.169.254' }, { [HOST]: '127.0.0.1' }]) {
      const s = await setup()
      const w = net({ [`https://${HOST}/a.png`]: file(body) }, dns)
      expect(await save(s, w.f, [at('a.png')])).toEqual({ saved: [], already: [], failed: 0, retry: 1, left: 0, cut: 0, deleted: 0 })
      expect(w.asked).toEqual([])
      expect(s.recorded).toEqual([])
      await s.clean()
    }
    const s = await setup()
    let asked = 0
    const nx = (async (input: RequestInfo | URL) => {
      if (String(input).startsWith(DOH_URL)) return Response.json({ Status: 3 })
      asked++
      return file(body)()
    }) as typeof fetch
    expect(await save(s, nx, [at('a.png')])).toMatchObject({ saved: [], failed: 0, retry: 1 })
    expect(asked).toBe(0)
    await s.clean()
  })

  it('own hosts that can\'t be read stop every fetch', async () => {
    const s = await setup({ ownHosts: () => { throw new Error('INHOUSE_ACCESS is missing or invalid') } })
    const w = net({ [`https://${HOST}/a.png`]: file(await png()) })
    expect(await save(s, w.f, [at('a.png')])).toMatchObject({ saved: [], failed: 0, retry: 1 })
    expect(w.asked).toEqual([])
  })
})

describe('redirect (failure 2)', () => {
  /** One hop: to the same host (absolute or relative), to another listed host, to an unlisted one, or with no address. */
  const hop = fc.constantFrom('same', 'relative', 'same', 'relative', 'listed', 'unlisted', 'none')
  test.prop([fc.array(hop, { maxLength: MEDIA_MAX_REDIRECTS + 2 }), fc.constantFrom(301, 302, 303, 307, 308)], { numRuns })(
    'a chain is followed only while every hop stays on the host that sent it, at most a few hops; each request is checked and recorded', async (hops, status) => {
      const s = await setup()
      const body = await png()
      const routes: Record<string, Served> = { [`https://${OTHER}/stolen.png`]: file(body), 'https://evil.example/stolen.png': file(body) }
      hops.forEach((kind, i) => {
        const next = `/hop/${i + 1}.png`
        const to = kind === 'same' ? `https://${HOST}${next}?X-Sig=n` : kind === 'relative' ? `${next}?X-Sig=n` : kind === 'listed' ? `https://${OTHER}/stolen.png` : kind === 'unlisted' ? 'https://evil.example/stolen.png' : null
        routes[`https://${HOST}/hop/${i}.png`] = to === null ? () => new Response(null, { status }) : redirect(to, status)
      })
      routes[`https://${HOST}/hop/${hops.length}.png`] = file(body)
      const w = net(routes)
      // Both hosts are listed: a redirect still can't move the request from one to the other.
      const out = await save(s, w.f, [`https://${HOST}/hop/0.png?X-Sig=a`], [HOST, OTHER])
      const leaves = hops.findIndex(k => k !== 'same' && k !== 'relative')
      const followed = leaves === -1 ? hops.length : leaves
      const ok = leaves === -1 && hops.length <= MEDIA_MAX_REDIRECTS
      expect(out.saved).toHaveLength(ok ? 1 : 0)
      expect(out.failed).toBe(ok ? 0 : 1)
      for (const a of w.asked) expect(a.url.host).toBe(HOST)
      expect(w.asked.length).toBe(Math.min(followed, MEDIA_MAX_REDIRECTS) + 1)
      expect(s.recorded).toEqual(w.asked.map(() => HOST))
      if (ok) expect((await s.rows()).map(r => [r.path, r.state])).toEqual([[`outputs/${await nameOf(`https://${HOST}/hop/0.png`)}`, 'saved']])
      else await s.clean()
    })

  it('a loop ends at the hop limit', async () => {
    const s = await setup()
    const loop = net({ [`https://${HOST}/a.png`]: redirect(`https://${HOST}/a.png`) })
    expect(await save(s, loop.f, [at('a.png')])).toMatchObject({ saved: [], failed: 1, retry: 0 })
    expect(loop.asked).toHaveLength(MEDIA_MAX_REDIRECTS + 1)
    await s.clean()
    expect(s.logs.find(l => l.event === 'egress_media_refused')).toEqual({ event: 'egress_media_refused', why: 'redirect' })
  })

  it('a hop to the same name is checked again: one that now resolves to a private address is refused', async () => {
    const s = await setup()
    const dns: Record<string, string> = {}
    const w = net({
      // The name's answer changes between the first request and the hop.
      [`https://${HOST}/a.png`]: () => { dns[HOST] = '10.0.0.8'; return redirect(`https://${HOST}/b.png`)() },
      [`https://${HOST}/b.png`]: file(await png()),
    }, dns)
    expect(await save(s, w.f, [at('a.png')])).toMatchObject({ saved: [], failed: 0, retry: 1 })
    expect(w.asked.map(a => a.url.pathname)).toEqual(['/a.png'])
    await s.clean()
  })
})

describe('size (failure 3)', () => {
  /** What the body declares, against the bytes it really sends. */
  const declares = fc.constantFrom('true', 'true', 'short', 'long', 'none', 'zero', 'over', 'junk')
  test.prop([fc.integer({ min: 1, max: 2000 }), declares, fc.boolean()], { numRuns })(
    'a file is kept only when its body is exactly the length it declared, within the cap; anything else leaves no row and no object', async (extra, declared, chunked) => {
      const s = await setup()
      const body = concat(await png(), noise(extra))
      const length = { true: String(body.length), short: String(body.length - 1), long: String(body.length + 7), none: null, zero: '0', over: String(FILE_CAPS.maxFileBytes + 1), junk: `${body.length}.0` }[declared]
      let pulled = 0
      const stream = () => new ReadableStream<Uint8Array>({
        pull(c) {
          const step = chunked ? 97 : body.length
          if (pulled >= body.length) return c.close()
          c.enqueue(body.subarray(pulled, pulled + step))
          pulled += step
        },
      }, { highWaterMark: 0 })
      const w = net({ [`https://${HOST}/a.png`]: () => new Response(stream(), { headers: length === null ? {} : { 'content-length': length } }) })
      const out = await save(s, w.f, [at('a.png')])
      if (declared === 'true') {
        expect(out).toMatchObject({ saved: [await nameOf(at('a.png'))], failed: 0 })
        expect((await s.rows()).map(r => [r.state, r.content_type, r.bytes])).toEqual([['saved', 'image/png', body.length]])
        expect(await s.objects()).toBe(1)
      } else {
        // A body cut short (or longer than it said) may come whole next time; a length that can't be used won't change.
        const passing = declared === 'short' || declared === 'long'
        expect(out).toMatchObject({ saved: [], failed: passing ? 0 : 1, retry: passing ? 1 : 0 })
        await s.clean()
        // A body that can't be counted first, or is over the cap, is refused before a byte of it is read.
        if (['none', 'zero', 'over', 'junk'].includes(declared)) expect(pulled).toBe(0)
      }
    })

  it('a file the answer has no room for is refused before its body is read, and the next one that fits is saved', async () => {
    const s = await setup()
    // Another output of this turn already holds nearly all of the answer's bytes.
    const held = newFileId()
    expect(await files.reserveOutput({ id: held, chatId: s.grant.chatId, turnId: s.grant.turnId, path: 'outputs/big.bin', name: 'big.bin', r2Key: chatFileKey(s.grant.chatId, held), nowMs: 1, bytes: FILE_CAPS.maxAnswerBytes - 500 }, FILE_CAPS.maxFilesPerTurn, { max: FILE_CAPS.maxAnswerBytes })).toBe(true)
    const large = concat(await png(), noise(600))
    const small = await png()
    expect(small.length).toBeLessThan(500)
    let read = false
    const w = net({ [`https://${HOST}/large.png`]: () => new Response(new ReadableStream<Uint8Array>({ pull(c) { read = true; c.enqueue(large); c.close() } }, { highWaterMark: 0 }), { headers: { 'content-length': String(large.length) } }), [`https://${HOST}/small.png`]: file(small) })
    expect(await save(s, w.f, [at('large.png'), at('small.png')])).toEqual({ saved: [await nameOf(at('small.png'))], already: [], failed: 1, retry: 0, left: 0, cut: 0, deleted: 0 })
    expect(read).toBe(false)
    expect(s.logs.find(l => l.event === 'egress_media_refused')).toEqual({ event: 'egress_media_refused', why: 'no_room' })
  })

  it('a turn with no output slot left saves nothing', async () => {
    const s = await setup()
    for (let i = 0; i < FILE_CAPS.maxFilesPerTurn; i++) {
      const id = newFileId()
      expect(await files.reserveOutput({ id, chatId: s.grant.chatId, turnId: s.grant.turnId, path: `outputs/${i}.csv`, name: `${i}.csv`, r2Key: chatFileKey(s.grant.chatId, id), nowMs: 1 }, FILE_CAPS.maxFilesPerTurn)).toBe(true)
    }
    const w = net({ [`https://${HOST}/a.png`]: file(await png()) })
    expect(await save(s, w.f, [at('a.png')])).toMatchObject({ saved: [], failed: 1, retry: 0 })
    expect(await s.rows()).toHaveLength(FILE_CAPS.maxFilesPerTurn)
    expect(await s.objects()).toBe(0)
  })
})

describe('type (failure 4)', () => {
  const SVG = utf8('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><script>alert(1)</script><rect width="8" height="8"/></svg>')
  const head = fc.constantFrom<Uint8Array>(
    hexBytes('89504e470d0a1a0a'), JPEG.subarray(0, 4), MP4, WEBM, SVG, utf8('<!doctype html><html><body><script>1</script></body></html>'),
    utf8('%PDF-1.7\n'), hexBytes('504b0304'), utf8('order,total\n1042,18.50\n'), utf8('{"a":1}'), new Uint8Array(0),
  )
  const ending = fc.constantFrom('png', 'jpg', 'gif', 'webp', 'mp4', 'webm', 'svg', 'html', 'bin', '')
  const claimed = fc.constantFrom('image/png', 'video/mp4', 'image/svg+xml', 'text/html', 'application/octet-stream', '')

  test.prop([head, fc.uint8Array({ maxLength: 200 }), ending, claimed], { numRuns })(
    'a body is kept only when its own bytes are a picture or a video, as the type they sniff to, whatever its name or its claimed type; a refused one leaves nothing', async (start, tail, end, type) => {
      const body = concat(start, tail)
      fc.pre(body.length > 0)
      const s = await setup()
      const address = `https://${HOST}/made/file${end === '' ? '' : `.${end}`}`
      const w = net({ [address]: file(body, type === '' ? {} : { 'content-type': type }) })
      const out = await save(s, w.f, [`${address}?X-Sig=a`])
      const name = await nameOf(address)
      // The oracle is the shared sniffer over the whole body, with the name the file is saved under.
      const sniffed = sniffType(body, name)
      if (TOOL_MEDIA_TYPES.includes(sniffed)) {
        expect(out).toMatchObject({ saved: [name], failed: 0 })
        expect((await s.rows()).map(r => [r.state, r.content_type, r.bytes])).toEqual([['saved', sniffed, body.length]])
      } else {
        expect(out).toMatchObject({ saved: [], failed: 1 })
        await s.clean()
      }
      expect(['image/svg+xml', 'text/html']).not.toContain((await s.rows())[0]?.content_type)
    })

  it('each kind of picture and video is kept under its own type; an SVG, a page and a document are not, even named as pictures', async () => {
    const s = await setup()
    const bodies: [string, Uint8Array, string | null][] = [
      ['a.png', await png(), 'image/png'], ['b.jpg', JPEG, 'image/jpeg'], ['c.webp', webp(), 'image/webp'], ['d.gif', gif(), 'image/gif'], ['e.mp4', concat(MP4, noise(64)), 'video/mp4'], ['f.webm', concat(WEBM, noise(64)), 'video/webm'],
      ['g.png', SVG, null], ['h.mp4', utf8('<!doctype html><html></html>'), null], ['i.jpg', utf8('%PDF-1.7\n%âãÏÓ\n'), null], ['j.gif', utf8('order,total\n1042,18.50\n'), null],
    ]
    const w = net(Object.fromEntries(bodies.map(([name, body]) => [`https://${HOST}/${name}`, file(body)])))
    const out = await save(s, w.f, bodies.slice(0, 6).map(([name]) => at(name)))
    expect(out.saved).toHaveLength(6)
    expect((await s.rows()).map(r => r.content_type)).toEqual(bodies.slice(0, 6).map(([, , type]) => type))
    const refused = await save(s, w.f, bodies.slice(6).map(([name]) => at(name)))
    expect(refused).toEqual({ saved: [], already: [], failed: 4, retry: 0, left: 0, cut: 0, deleted: 0 })
    expect(await s.rows()).toHaveLength(6)
    expect(await s.objects()).toBe(6)
  })
})
