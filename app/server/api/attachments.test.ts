// Routes 39 to 41 on the real migrations, D1 and R2. Expected headers are literals. Ways they can
// fail, written down first:
//  1. an upload to another person's chat is kept, or answers anything but 404; a bad name or type is kept;
//  2. a person lists another's chat files (an Admin a Member's or another Admin's);
//  3. an input downloads to someone who isn't its chat's owner (an Admin included); an output doesn't
//     download to a colleague;
//  4. a download goes out without `attachment`, the sandbox CSP or `private, no-store`, or with a sniffed type, or the
//     API's wrap drops one of them.
import { fc, test } from '@fast-check/vitest'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import type { Principal } from '../auth/principal.ts'
import { openStores } from '../db/stores.ts'
import { ctx, personPrincipal } from '../db/test-support.ts'
import { newFileId } from '../files-io/bytes.ts'
import { TYPE_EXTENSIONS, downloadName } from '../files-io/caps.ts'
import { fileStore } from '../files-io/store.ts'
import { SECURITY_HEADERS, keepPhotoHeaders } from '../http.ts'
import { withSecurityHeaders } from '../../shared/security-headers.ts'
import { HTML_STAMP } from '../../shared/files/safe-markup.ts'
import { getFile, listChatFiles, uploadAttachment } from './attachments.ts'

const db = env.DB
const stores = openStores(env)
const files = fileStore({ db, bucket: env.FILES })
const enc = new TextEncoder()
let n = 0
const uniq = () => `${++n}-${Math.random().toString(36).slice(2, 8)}`
const OWNER = 'm_att_owner'
const OTHER = 'm_att_other'
const ADMIN = 'm_att_admin'
const ADMIN2 = 'm_att_admin2'

beforeAll(async () => {
  for (const [id, email, role] of [[OWNER, 'att-owner@example.com', 'member'], [OTHER, 'att-other@example.com', 'member'], [ADMIN, 'att-admin@example.com', 'admin'], [ADMIN2, 'att-admin2@example.com', 'admin']]) {
    await db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, name, email_norm, created_at_ms) VALUES (?, 'person', ?, 'active', 'Pat', ?, 1)").bind(id, role, email).run()
  }
})
const newChat = async (owner = OWNER) => {
  const id = `chat-${uniq()}`
  await db.prepare('INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, ?, ?, 1, 1)').bind(id, owner, 'Files').run()
  return id
}

/** A handler call with a raw body and headers (ctx's JSON body doesn't fit an upload). */
const call = async (handler: typeof getFile, principal: Principal, init: { method: string; path: string; params: Record<string, string>; bytes?: string; name?: string }, s: typeof stores = stores) => {
  const { c } = ctx(s, principal, { method: init.method, path: init.path, params: init.params })
  const headers = new Headers()
  if (init.name !== undefined) headers.set('X-File-Name', init.name)
  const body = init.bytes === undefined ? undefined : enc.encode(init.bytes)
  if (body !== undefined) headers.set('Content-Length', String(body.length))
  const request = new Request(`https://brand.example.test${init.path}`, { method: init.method, headers, body })
  return handler({ ...c, request } as never)
}
const upload = (chatId: string, bytes: string, name: string, who = OWNER) =>
  call(uploadAttachment, personPrincipal(who, who === ADMIN || who === ADMIN2 ? 'admin' : 'member'), { method: 'POST', path: `/api/chats/${chatId}/attachments`, params: { id: chatId }, bytes, name })

describe('route 39 (failure 1)', () => {
  it("keeps an attachment in the owner's chat; another person's chat is 404; bad names and types are 400", async () => {
    const chatId = await newChat()
    const res = await upload(chatId, 'sku,qty\nA1,3\n', encodeURIComponent('stock list.csv'))
    expect(res.status).toBe(201)
    const body = (await res.json()) as { fileId: string; path: string; name: string; kind: string; contentType: string; bytes: number }
    expect(body).toMatchObject({ kind: 'input', name: 'stock list.csv', contentType: 'text/csv', bytes: 13 })
    expect(body.path).toBe(`inputs/${body.fileId}-stock list.csv`)
    expect((await upload(chatId, 'x', 'a.txt', OTHER)).status).toBe(404)
    expect((await upload('chat-missing', 'x', 'a.txt')).status).toBe(404)
    // One door: an Admin's upload into another Admin's chat is refused the same way and keeps nothing.
    const adminChat = await newChat(ADMIN2)
    expect((await upload(adminChat, 'x', 'a.txt', ADMIN)).status).toBe(404)
    expect(await db.prepare('SELECT COUNT(*) AS n FROM chat_files WHERE chat_id = ?').bind(adminChat).first('n')).toBe(0)
    expect((await upload(adminChat, 'x', 'a.txt', ADMIN2)).status).toBe(201)
    for (const name of ['a%2Fb.txt', '..', 'a%5Cb.txt', '', 'x'.repeat(201), '%E0%A4%A']) {
      const r = await upload(chatId, 'x', name)
      expect(r.status, name).toBe(400)
    }
    expect((await upload(chatId, 'GIF89a', 'anim.gif')).status).toBe(400)
  })

  it('an HTML or SVG attachment is kept as made safe: the CSP stamped in, the SVG cleaned; it downloads under its own name as an attachment', async () => {
    const chatId = await newChat()
    const page = await upload(chatId, '<html><script>1</script>', 'page.html')
    expect(page.status).toBe(201)
    const p = (await page.json()) as { fileId: string; contentType: string; bytes: number }
    expect(p.contentType).toBe('text/html')
    const got = await get(personPrincipal(OWNER, 'member'), p.fileId)
    expect(await got.text()).toBe(`${HTML_STAMP}<html><script>1</script>`)
    expect(got.headers.get('content-disposition')).toBe(`attachment; filename="page.html"; filename*=UTF-8''page.html`)
    // Never with its own type, so nothing can show it as a page or a picture from here.
    expect(got.headers.get('content-type')).toBe('application/octet-stream')
    const svg = await upload(chatId, '<svg onload="x"/>', 'pic.svg')
    expect(svg.status).toBe(201)
    const s = (await svg.json()) as { fileId: string; contentType: string }
    expect(s.contentType).toBe('image/svg+xml')
    const pic = await get(personPrincipal(OWNER, 'member'), s.fileId)
    expect(await pic.text()).toBe('<svg xmlns="http://www.w3.org/2000/svg"/>')
    expect(pic.headers.get('content-type')).toBe('application/octet-stream')
  })
})

describe('route 39: a # in the name (S-14)', () => {
  it('"Invoice #1042.pdf" is kept as "Invoice No. 1042.pdf": the stored name, the path and the download all say so', async () => {
    const chatId = await newChat()
    const pdf = '%PDF-1.7\n%test\n'
    const res = await upload(chatId, pdf, encodeURIComponent('Invoice #1042.pdf'))
    expect(res.status).toBe(201)
    const body = (await res.json()) as { fileId: string; path: string; name: string }
    expect(body.name).toBe('Invoice No. 1042.pdf')
    expect(body.path).toBe(`inputs/${body.fileId}-Invoice No. 1042.pdf`)
    expect(((await (await list(personPrincipal(OWNER, 'member'), chatId)).json()) as { items: { name: string }[] }).items.map(i => i.name)).toEqual(['Invoice No. 1042.pdf'])
    const got = await call(getFile, personPrincipal(OWNER, 'member'), { method: 'GET', path: `/api/files/${body.fileId}`, params: { fileId: body.fileId } })
    expect(got.headers.get('content-disposition')).toContain('filename="Invoice No. 1042.pdf"')
  })
  it('still refuses a backslash, a slash, dot segments and control characters (only the # is rewritten)', async () => {
    const chatId = await newChat()
    for (const name of ['a%5Cb %23.txt', 'a%2Fb %23.txt', '..', '.', 'a%00%23.txt', 'a%0A%23.txt']) {
      expect((await upload(chatId, 'x', name)).status, name).toBe(400)
    }
  })
})

describe('route 40 (failure 2)', () => {
  it("the owner's list; another person's is 404", async () => {
    const chatId = await newChat()
    await upload(chatId, '# a', 'a.md')
    const own = await list(personPrincipal(OWNER, 'member'), chatId)
    expect(own.status).toBe(200)
    expect(((await own.json()) as { items: { name: string }[] }).items.map(i => i.name)).toEqual(['a.md'])
    expect((await list(personPrincipal(OTHER, 'admin'), chatId)).status).toBe(404)
  })

  // One door (plan 2.5): an Admin gets the same 404 as a Member on a Member's chat files and on another Admin's.
  it("an Admin gets the same refusal as a Member on a Member's chat files and on another Admin's", async () => {
    for (const owner of [OWNER, ADMIN2]) {
      const chatId = await newChat(owner)
      expect((await upload(chatId, '# a', 'a.md', owner)).status).toBe(201)
      const asMember = await answer(list(personPrincipal(OTHER, 'member'), chatId))
      expect(asMember, owner).toEqual({ status: 404, body: { error: { code: 'not_found' } } })
      expect(await answer(list(personPrincipal(ADMIN, 'admin'), chatId)), owner).toEqual(asMember)
    }
  })
})

/** A handler's response as the API sends it: the site headers, then the route's own kept (api.ts's last step). */
const wrapped = (res: Response) => keepPhotoHeaders(res, withSecurityHeaders(SECURITY_HEADERS, res))
/** What every download carries after the wrap, whatever the file. */
const expectDownloadHeaders = (res: Response) => {
  expect(res.headers.get('cache-control')).toBe('private, no-store')
  expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox")
  expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  expect(res.headers.get('content-disposition')).toMatch(/^attachment; /)
}

describe('route 41 (failures 3, 4)', () => {
  it('an input to its owner only; an output to any person on the brand; literal download headers', async () => {
    const chatId = await newChat()
    const upRes = await upload(chatId, 'sku,qty\n', encodeURIComponent('stock "Q1".csv'))
    expect(upRes.status).toBe(201)
    const up = (await upRes.json()) as { fileId: string }
    expect((await get(personPrincipal(OTHER, 'admin'), up.fileId)).status).toBe(404)
    const res = await get(personPrincipal(OWNER, 'member'), up.fileId)
    expect(res.status).toBe(200)
    expect(Object.fromEntries(res.headers)).toEqual({
      'content-type': 'text/csv',
      'content-length': '8',
      'content-disposition': `attachment; filename="stock _Q1_.csv"; filename*=UTF-8''stock%20%22Q1%22.csv`,
      'content-security-policy': "default-src 'none'; sandbox",
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
      'accept-ranges': 'bytes',
      // The hash of the bytes sent, quoted: a strong validator a player's If-Range can name.
      etag: '"dce9c4edef1260ed3bd4aea515dbb901e4b1c1070487c862dc845bbb8f631022"',
    })
    expect(await res.text()).toBe('sku,qty\n')
    expectDownloadHeaders(wrapped(await get(personPrincipal(OWNER, 'member'), up.fileId)))

    // An output another person on the brand may download.
    const turnId = `t_${uniq()}`
    const id = newFileId()
    await files.reserveOutput({ id, chatId, turnId, path: 'outputs/r.csv', name: 'r.csv', r2Key: `files/${chatId}/${id}`, nowMs: 1 }, 20)
    const bytes = enc.encode('r,1\n') as Uint8Array<ArrayBuffer>
    const h = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(x => x.toString(16).padStart(2, '0')).join('')
    await files.putBytes(`files/${chatId}/${id}`, bytes, h, 'text/csv')
    await files.completeOutput(id, { contentType: 'text/csv', bytes: 4, sha256: h })
    expect((await get(personPrincipal(OTHER, 'member'), id)).status).toBe(404)
    await files.confirm(chatId, turnId, 'outputs/r.csv', h, 2)
    const colleague = wrapped(await get(personPrincipal(OTHER, 'member'), id))
    expect(colleague.status).toBe(200)
    expectDownloadHeaders(colleague)
    expect(await colleague.text()).toBe('r,1\n')
    expect((await get(personPrincipal(OWNER, 'member'), 'f_not_a_real_id')).status).toBe(404)
  })
})

// One door (plan 2.5): a chat input file is its chat owner's alone; outputs stay brand-wide.
describe('route 41: an Admin and a chat input file (one door)', () => {
  it("an Admin gets the same 404 as a Member on a Member's input file and on another Admin's", async () => {
    for (const owner of [OWNER, ADMIN2]) {
      const chatId = await newChat(owner)
      const upRes = await upload(chatId, 'sku,qty\n', 'stock.csv', owner)
      expect(upRes.status).toBe(201)
      const { fileId } = (await upRes.json()) as { fileId: string }
      const read = async (p: Principal) => {
        const res = await call(getFile, p, { method: 'GET', path: `/api/files/${fileId}`, params: { fileId } })
        return { status: res.status, body: await res.text() }
      }
      const asMember = await read(personPrincipal(OTHER, 'member'))
      expect(asMember, owner).toEqual({ status: 404, body: JSON.stringify({ error: { code: 'not_found' } }) })
      expect(await read(personPrincipal(ADMIN, 'admin')), owner).toEqual(asMember)
      expect((await read(personPrincipal(owner, owner === ADMIN2 ? 'admin' : 'member'))).status, owner).toBe(200)
    }
  })
})

// One door: a routine run's chat is the routine principal's (`m_system`), so no person, an Admin included, lists its
// files or reads its input. The same input written into a person's chat reads for its owner (the row is a real one).
describe("routes 40 and 41: a routine run's chat (one door)", () => {
  it("an Admin gets the same 404 as a Member on a routine run's chat files and on its input file", async () => {
    const inputIn = async (chatId: string, by: string) => {
      const fileId = newFileId()
      const r2Key = `files/${chatId}/${fileId}`
      const bytes = enc.encode('sku,qty\n') as Uint8Array<ArrayBuffer>
      const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(x => x.toString(16).padStart(2, '0')).join('')
      await files.putBytes(r2Key, bytes, sha, 'text/csv')
      await db.prepare(`INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, created_by, created_at_ms)
        VALUES (?, ?, 'input', ?, 'stock.csv', 'text/csv', ?, ?, ?, 'saved', ?, 1)`).bind(fileId, chatId, `inputs/${fileId}-stock.csv`, bytes.length, sha, r2Key, by).run()
      return fileId
    }
    const ask = (chatId: string, fileId: string) => ({
      list: (p: Principal) => answer(list(p, chatId)),
      read: async (p: Principal) => {
        const res = await call(getFile, p, { method: 'GET', path: `/api/files/${fileId}`, params: { fileId } })
        return { status: res.status, body: await res.text() }
      },
    })
    const ownChat = await newChat(OWNER)
    const own = ask(ownChat, await inputIn(ownChat, OWNER))
    expect((await own.list(personPrincipal(OWNER, 'member'))).status).toBe(200)
    expect(await own.read(personPrincipal(OWNER, 'member'))).toEqual({ status: 200, body: 'sku,qty\n' })
    const routineChat = await newChat('m_system')
    const routine = ask(routineChat, await inputIn(routineChat, 'm_system'))
    for (const what of ['list', 'read'] as const) {
      const asMember = await routine[what](personPrincipal(OTHER, 'member'))
      expect(asMember.status, what).toBe(404)
      expect(await routine[what](personPrincipal(ADMIN, 'admin')), what).toEqual(asMember)
      expect(await routine[what](personPrincipal(ADMIN2, 'admin')), what).toEqual(asMember)
    }
  })
})

/** Saves an output named by `path` with these bytes as `type` (bypassing the sniffer: what a stored row could hold). */
async function savedOutput(chatId: string, path: string, body: string, type: string, atMs = 1): Promise<string> {
  const turnId = `t_${uniq()}`
  const id = newFileId()
  const bytes = enc.encode(body) as Uint8Array<ArrayBuffer>
  const h = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(x => x.toString(16).padStart(2, '0')).join('')
  await files.reserveOutput({ id, chatId, turnId, path, name: path.split('/').pop()!, r2Key: `files/${chatId}/${id}`, nowMs: atMs }, 20)
  await files.putBytes(`files/${chatId}/${id}`, bytes, h, type)
  await files.completeOutput(id, { contentType: type, bytes: bytes.length, sha256: h })
  await files.confirm(chatId, turnId, path, h, 2)
  return id
}
const list = (p: Principal, chatId: string) => call(listChatFiles, p, { method: 'GET', path: `/api/chats/${chatId}/files`, params: { id: chatId } })
const answer = async (asked: Promise<Response>) => { const res = await asked; return { status: res.status, body: await res.json() } }
const get = (p: Principal, fileId: string) => call(getFile, p, { method: 'GET', path: `/api/files/${fileId}`, params: { fileId } })

describe('route 41: a byte range', () => {
  it('is 206 with those bytes from the store under the file\'s ETag, 416 past the end, and still 404 for a person the file isn\'t for', async () => {
    const chatId = await newChat()
    const id = await savedOutput(chatId, 'outputs/clip.png', '0123456789', 'image/png')
    const ranged = (p: Principal, range: string, fileId = id) => getFile(ctx(stores, p, { path: `/api/files/${fileId}`, params: { fileId }, headers: { Range: range } }).c as never)
    const part = await ranged(personPrincipal(OWNER, 'member'), 'bytes=2-5')
    expect(part.status).toBe(206)
    expect(part.headers.get('content-range')).toBe('bytes 2-5/10')
    expect(part.headers.get('content-length')).toBe('4')
    expect(part.headers.get('etag')).toMatch(/^"[0-9a-f]{64}"$/)
    expect(part.headers.get('content-disposition')).toBe(`attachment; filename="clip.png"; filename*=UTF-8''clip.png`)
    expect(await part.text()).toBe('2345')
    const none = await ranged(personPrincipal(OWNER, 'member'), 'bytes=10-')
    expect(none.status).toBe(416)
    expect(none.headers.get('content-range')).toBe('bytes */10')
    const input = (await (await upload(chatId, 'sku,qty\n', 'mine.csv')).json()) as { fileId: string }
    expect((await ranged(personPrincipal(OTHER, 'member'), 'bytes=0-1', input.fileId)).status).toBe(404)
    expect((await ranged(personPrincipal(OTHER, 'member'), 'bytes=99-', input.fileId)).status).toBe(404)
  })
})

describe('route 41: the download name (round 1, the high)', () => {
  it('a text body named as markup or a program downloads with .txt added; its stored path is unchanged', async () => {
    const chatId = await newChat()
    const cases: [string, string][] = [
      ['page.html', 'page.html.txt'], ['pic.svg', 'pic.svg.txt'], ['run.js', 'run.js.txt'], ['a.hta', 'a.hta.txt'], ['b.bat', 'b.bat.txt'],
      ['notes.txt', 'notes.txt'], ['README', 'README.txt'],
    ]
    for (const [name, expected] of cases) {
      const id = await savedOutput(chatId, `outputs/${name}`, 'plain text', 'text/plain')
      const res = await get(personPrincipal(OWNER, 'member'), id)
      expect(res.headers.get('content-disposition'), name).toBe(`attachment; filename="${expected}"; filename*=UTF-8''${expected}`)
      expect((await db.prepare('SELECT path FROM chat_files WHERE id = ?').bind(id).first<string>('path')), name).toBe(`outputs/${name}`)
    }
  })
  // The extension lists of the chat file types, written here apart from caps.ts.
  const EXT: Record<string, string[]> = {
    'application/pdf': ['pdf'], 'image/png': ['png'], 'image/jpeg': ['jpg', 'jpeg'], 'image/webp': ['webp'], 'image/gif': ['gif'], 'text/csv': ['csv'],
    'text/plain': ['txt', 'tsv', 'log', 'yaml', 'yml', 'ini', 'toml', 'ics', 'vcf', 'sql'], 'text/markdown': ['md', 'markdown'], 'application/json': ['json'],
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['xlsx'],
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['docx'],
    'application/vnd.openxmlformats-officedocument.presentationml.presentation': ['pptx'],
    'text/html': ['html', 'htm'], 'image/svg+xml': ['svg'],
    // A connected tool's saved video: kept and served, not on the list a person or the agent is held to.
    'video/mp4': ['mp4'], 'video/webm': ['webm'],
  }
  it("caps.ts's extension table is exactly this one", () => {
    expect(TYPE_EXTENSIONS).toEqual(EXT)
  })
  it('a name in capitals keeps its extension when it is the type\'s (REPORT.PDF), and is never lower-cased', () => {
    expect(downloadName('REPORT.PDF', 'application/pdf')).toBe('REPORT.PDF')
    expect(downloadName('Photo.JPEG', 'image/jpeg')).toBe('Photo.JPEG')
    expect(downloadName('NOTES.HTML', 'text/plain')).toBe('NOTES.HTML.txt')
    // The last extension decides, not the first.
    expect(downloadName('report.v2.pdf', 'application/pdf')).toBe('report.v2.pdf')
    expect(downloadName('data.2026.csv', 'text/csv')).toBe('data.2026.csv')
  })
  const RISKY = ['html', 'htm', 'svg', 'xml', 'js', 'mjs', 'py', 'sh', 'command', 'hta', 'bat', 'cmd', 'ps1', 'vbs', 'lnk', 'exe', 'msi', 'jar', 'scr']
  // HTML and SVG are stored made safe, so their own extensions are theirs to keep; every other type still never ends in one.
  test.prop([fc.constantFrom(...Object.keys(EXT).filter(t => t !== 'text/html' && t !== 'image/svg+xml')), fc.string({ minLength: 1, maxLength: 20 }), fc.constantFrom(...RISKY), fc.boolean()])(
    'every allowed type but HTML and SVG: a name ending in a risky extension (any case) never downloads with it last',
    (type, stem, risky, upper) => {
      const out = downloadName(`${stem}.${upper ? risky.toUpperCase() : risky}`, type)
      const ext = out.slice(out.lastIndexOf('.') + 1).toLowerCase()
      expect(RISKY).not.toContain(ext)
      expect(EXT[type]).toContain(ext)
    },
  )
  it('every allowed type: the download name ends in one of its own extensions', () => {
    for (const type of Object.keys(EXT)) {
      for (const name of ['report', 'report.pdf', 'photo.JPEG', 'notes.md', 'sheet.xlsx', 'page.html', 'clip.mp4']) {
        const out = downloadName(name, type)
        const ext = out.slice(out.lastIndexOf('.') + 1).toLowerCase()
        expect(out.lastIndexOf('.')).toBeGreaterThan(0)
        expect(EXT[type]).toContain(ext)
        expect(out.startsWith(name)).toBe(true)
      }
    }
  })
})

describe('route 41: refusals (round 1)', () => {
  it('a file in a deleted chat, a stored type off the allowed list, and a service principal are 404', async () => {
    const chatId = await newChat()
    const ok = await savedOutput(chatId, 'outputs/ok.csv', 'a,1\n', 'text/csv')
    // HTML, SVG and GIF are on the list; a zip is still off it.
    const zip = await savedOutput(chatId, 'outputs/x.zip', 'PK', 'application/zip')
    expect((await get(personPrincipal(OWNER, 'member'), ok)).status).toBe(200)
    expect((await get(personPrincipal(OWNER, 'member'), zip)).status).toBe(404)
    expect((await get({ kind: 'service', name: 'smoke', memberId: 'm_smoke', requestId: 'r-s' }, ok)).status).toBe(404)
    await db.prepare('UPDATE chats SET deleted_at_ms = 5 WHERE id = ?').bind(chatId).run()
    expect((await get(personPrincipal(OWNER, 'member'), ok)).status).toBe(404)
  })
})

describe('route 39: the name as stored, and the declared length (round 2)', () => {
  it('a 230-byte name is kept; 231 is refused (inputs/<fileId>-<name> is one 255-byte segment)', async () => {
    const chatId = await newChat()
    // f_ + 22 + '-' = 25 bytes of the segment, so 230 are left for the name. '€' is 3 bytes, so these stay under the
    // 200-character cap: 75 × 3 + 'a.csv' = 230 bytes in 80 characters; 'ab.csv' makes 231.
    expect(new TextEncoder().encode(`${'€'.repeat(75)}a.csv`).length).toBe(230)
    expect((await upload(chatId, 'a,1\n', encodeURIComponent(`${'€'.repeat(75)}a.csv`))).status).toBe(201)
    expect((await upload(chatId, 'a,1\n', encodeURIComponent(`${'€'.repeat(75)}ab.csv`))).status).toBe(400)
  })
  it('a file declared one byte over the 50 MiB cap is refused too_large before any byte is read, and nothing is kept', async () => {
    const chatId = await newChat()
    const { c } = ctx(stores, personPrincipal(OWNER, 'member'), { method: 'POST', path: `/api/chats/${chatId}/attachments`, params: { id: chatId } })
    const body = new ReadableStream({ start: ctl => { ctl.enqueue(enc.encode('x')); ctl.close() } })
    const request = new Request(`https://brand.example.test/api/chats/${chatId}/attachments`, { method: 'POST', headers: { 'X-File-Name': 'big.csv', 'Content-Length': String(50 * 1024 * 1024 + 1) }, body, duplex: 'half' } as RequestInit)
    expect(request.headers.get('content-length')).toBe(String(50 * 1024 * 1024 + 1))
    const res = await uploadAttachment({ ...c, request } as never)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: { code: 'invalid', reason: 'too_large' } })
    expect(request.body?.locked, 'the body was never opened for reading').toBe(false)
    expect(await db.prepare('SELECT COUNT(*) AS n FROM chat_files WHERE chat_id = ?').bind(chatId).first<number>('n')).toBe(0)
  })
  it('a CSV declared 20 MiB + 1 is refused too_large after its first 1 MiB only (the leak check reads text up to 20 MiB), and nothing is kept', async () => {
    const chatId = await newChat()
    const { c } = ctx(stores, personPrincipal(OWNER, 'member'), { method: 'POST', path: `/api/chats/${chatId}/attachments`, params: { id: chatId } })
    const chunk = enc.encode('a,1\n'.repeat(16_384))
    let pulled = 0
    const body = new ReadableStream({ pull: ctl => { pulled += chunk.byteLength; ctl.enqueue(chunk) } }, { highWaterMark: 0 })
    const request = new Request(`https://brand.example.test/api/chats/${chatId}/attachments`, { method: 'POST', headers: { 'X-File-Name': 'big.csv', 'Content-Length': String(20 * 1024 * 1024 + 1) }, body, duplex: 'half' } as RequestInit)
    const res = await uploadAttachment({ ...c, request } as never)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: { code: 'invalid', reason: 'too_large' } })
    expect(pulled).toBeLessThanOrEqual(1024 * 1024 + chunk.byteLength)
    expect(await db.prepare('SELECT COUNT(*) AS n FROM chat_files WHERE chat_id = ?').bind(chatId).first<number>('n')).toBe(0)
  })
  it('a body with no Content-Length is refused length_required, and nothing is kept', async () => {
    const chatId = await newChat()
    const { c } = ctx(stores, personPrincipal(OWNER, 'member'), { method: 'POST', path: `/api/chats/${chatId}/attachments`, params: { id: chatId } })
    const body = new ReadableStream({ start: ctl => { ctl.enqueue(enc.encode('a,1\n')); ctl.close() } })
    const request = new Request(`https://brand.example.test/api/chats/${chatId}/attachments`, { method: 'POST', headers: { 'X-File-Name': 'a.csv' }, body, duplex: 'half' } as RequestInit)
    expect(request.headers.get('content-length')).toBeNull()
    const res = await uploadAttachment({ ...c, request } as never)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: { code: 'invalid', reason: 'length_required' } })
    expect(await db.prepare('SELECT COUNT(*) AS n FROM chat_files WHERE chat_id = ?').bind(chatId).first<number>('n')).toBe(0)
  })
})

describe('route 39: an R2 write that fails (round 1)', () => {
  it('keeps no row', async () => {
    const chatId = await newChat()
    const failing = { ...stores, files: fileStore({ db, bucket: { put: async () => { throw new Error('r2 down') }, get: async () => null } as never }) }
    await expect(call(uploadAttachment, personPrincipal(OWNER, 'member'), { method: 'POST', path: `/api/chats/${chatId}/attachments`, params: { id: chatId }, bytes: 'a,1\n', name: 'a.csv' }, failing)).rejects.toThrow('r2 down')
    expect(await db.prepare('SELECT COUNT(*) AS n FROM chat_files WHERE chat_id = ?').bind(chatId).first<number>('n')).toBe(0)
  })
})

describe('route 41: a Library delete withdraws an output (P4 W5, line A answer 4)', () => {
  it("404 to everyone but the chat's owner while the delete mark is live; a restore reopens it", async () => {
    const chatId = await newChat()
    const id = await savedOutput(chatId, 'outputs/w.csv', 'w,1\n', 'text/csv')
    const colleague = personPrincipal(OTHER, 'member')
    const owner = personPrincipal(OWNER, 'member')
    expect((await get(colleague, id)).status).toBe(200)
    await db.prepare("INSERT INTO library_marks (file_id, source, deleted_at_ms, deleted_by, rev) VALUES (?, 'chat', 10, ?, 2)").bind(id, OTHER).run()
    expect((await get(colleague, id)).status).toBe(404)
    expect((await get(personPrincipal(OTHER, 'admin'), id)).status).toBe(404)
    const own = await get(owner, id)
    expect(own.status).toBe(200)
    expect(await own.text()).toBe('w,1\n')
    // A mark on another file withdraws nothing here, and neither does a deleted mark whose source is 'upload' on this
    // output's id (only a chat mark withdraws a chat output).
    const other = await savedOutput(chatId, 'outputs/v.csv', 'v,1\n', 'text/csv')
    expect((await get(colleague, other)).status).toBe(200)
    await db.prepare("INSERT INTO library_marks (file_id, source, deleted_at_ms, deleted_by, rev) VALUES (?, 'upload', 10, ?, 2)").bind(other, OTHER).run()
    expect((await get(colleague, other)).status).toBe(200)
    await db.prepare('UPDATE library_marks SET deleted_at_ms = NULL, deleted_by = NULL, rev = 3 WHERE file_id = ?').bind(id).run()
    expect((await get(colleague, id)).status).toBe(200)
  })
})

describe('route 41: an older version of an output', () => {
  it('still opens as it was saved, so the answer that saved it can show it', async () => {
    const chatId = await newChat()
    const first = await savedOutput(chatId, 'outputs/logo.csv', 'v,1\n', 'text/csv')
    const second = await savedOutput(chatId, 'outputs/logo.csv', 'v,2\n', 'text/csv')
    expect(await db.prepare('SELECT replaced_at_ms IS NOT NULL AS replaced FROM chat_files WHERE id = ?').bind(first).first('replaced')).toBe(1)
    const owner = personPrincipal(OWNER, 'member')
    expect(await (await get(owner, first)).text()).toBe('v,1\n')
    expect(await (await get(owner, second)).text()).toBe('v,2\n')
  })
})

describe("route 41: an output its task made once it had read a customer's details", () => {
  it("opens for its chat's owner alone, an Admin included; an output from before the read, and another task's, still open for anyone on the brand", async () => {
    const chatId = await newChat()
    const elsewhere = await newChat()
    const before = await savedOutput(chatId, 'outputs/before.csv', 'a,1\n', 'text/csv', 1_000)
    await db.prepare("INSERT INTO customer_data_reads (at_ms, member_id, chat_id, turn_id, tool, customer_id) VALUES (2000, ?, ?, 't_att_cd', 'customer_lookup', '7001')").bind(OWNER, chatId).run()
    const same = await savedOutput(chatId, 'outputs/same.csv', 'Ada Example\n', 'text/csv', 2_000)
    const after = await savedOutput(chatId, 'outputs/after.csv', 'Ada Example, again\n', 'text/csv', 3_000)
    const other = await savedOutput(elsewhere, 'outputs/other.csv', 'b,1\n', 'text/csv', 3_000)
    const own = await get(personPrincipal(OWNER, 'member'), after)
    expect(own.status).toBe(200)
    expect(await own.text()).toBe('Ada Example, again\n')
    expect((await get(personPrincipal(OWNER, 'member'), same)).status).toBe(200)
    for (const p of [personPrincipal(OTHER, 'member'), personPrincipal(ADMIN, 'admin')]) {
      for (const id of [same, after]) {
        const res = await get(p, id)
        expect(res.status).toBe(404)
        expect(await res.json()).toEqual({ error: { code: 'not_found' } })
      }
      for (const id of [before, other]) expect((await get(p, id)).status).toBe(200)
    }
  })
})

describe("route 41: a routine run's output under a Library delete (P4 W5)", () => {
  it('has no person as its owner (m_system), so everyone gets 404 while it is marked', async () => {
    const chatId = await newChat('m_system')
    const id = await savedOutput(chatId, 'outputs/r.csv', 'r,1\n', 'text/csv')
    expect((await get(personPrincipal(OWNER, 'member'), id)).status).toBe(200)
    await db.prepare("INSERT INTO library_marks (file_id, source, deleted_at_ms, deleted_by, rev) VALUES (?, 'chat', 10, ?, 2)").bind(id, OWNER).run()
    for (const p of [personPrincipal(OWNER, 'member'), personPrincipal(OTHER, 'admin')]) expect((await get(p, id)).status).toBe(404)
  })
})
