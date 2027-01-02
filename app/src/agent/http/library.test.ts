// The Library over a fake `fetch` (rows 62 to 66). Ways it could show a person the wrong thing, written down first:
//  - a page dropped or repeated;
//  - a delete that leaves the file on screen, sends a revision it doesn't hold, or an Undo that sends the revision from
//    before its delete answered (a 409 on every quick Undo);
//  - a refusal or conflict that leaves the files where the write put them, or loses the revision a conflict carries;
//  - an upload refusal told as a bare code instead of what to do; a file kept before a refusal dropped from the list;
//  - a download URL that isn't row 64's, or an id that breaks out of its path segment.
import { describe, expect, test } from 'vitest'
import { HttpAgent } from './client'
import { readLibrary } from './library'
import { Transport } from './transport'
import { iso, openLibrary, reads, refusal, server } from './testing/fake-server'
import type { Routes } from './testing/fake-server'

/** A file id as the server makes them (`f_` + 22): `F('1')` is `f_1xxxxxxxxxxxxxxxxxxxxx`. */
const F = (k: string) => `f_${k.padEnd(22, 'x')}`
const file = (k: string, ms: number, rev = 1, o: Record<string, unknown> = {}) => ({
  id: F(k), name: `${k}.csv`, type: 'CSV', kind: 'documents', place: 'chats', from: 'From a task by Ann Lee', by: 'Inhouse agent', madeByAgent: true,
  size: '4 B', at: iso(ms), rev, canDelete: true, ...o,
})
async function loaded(routes: Routes) {
  const s = server(routes)
  const agent = new HttpAgent({ fetch: s.fetch, now: () => 10_000 })
  await agent.whenLoaded()
  await openLibrary(agent)
  return { agent, ...s }
}
const bodyOf = (calls: { method: string; path: string; body?: string }[], path: string) => calls.filter(c => c.method === 'POST' && c.path === path).map(c => JSON.parse(c.body ?? '{}'))

describe('reading the Library', () => {
  test('every page, in order, nothing twice', async () => {
    const s = server({
      'GET /api/library?limit=100': { body: { items: [file('f3', 3), file('f2', 2)], nextCursor: 'c1' } },
      'GET /api/library?limit=100&cursor=c1': { body: { items: [file('f1', 1)], nextCursor: null } },
    })
    expect((await readLibrary(new Transport({ fetch: s.fetch }))).map(f => f.id)).toEqual([F('f3'), F('f2'), F('f1')])
  })
  test('the client lists them and the places', async () => {
    const { agent } = await loaded(reads({ library: [file('f2', 2), file('f1', 1)] }))
    expect(agent.listFiles().map(f => f.id)).toEqual([F('f2'), F('f1')])
    expect(agent.listFiles(), 'stable between changes').toBe(agent.listFiles())
    expect(agent.read().library.places.map(p => p.id)).toEqual(['chats', 'routines', 'approvals', 'uploads'])
    expect(agent.read().resources.library).toEqual({ status: 'ready' })
  })
})

describe('asking about a file before the browser reads it by its address', () => {
  const path = `GET /api/library/${F('f1')}/download`
  test('a file that would download answers, and the sign-in stays as it was', async () => {
    const { agent } = await loaded({ ...reads({ library: [file('f1', 1)] }), [path]: { body: {} } })
    await expect(agent.checkLibraryFile(F('f1'))).resolves.toBeUndefined()
    expect(agent.read().resources.meta.status).toBe('ready')
  })
  test('an ended sign-in is the signed-out state; a file that is gone is only refused', async () => {
    const ended = await loaded({ ...reads({ library: [file('f1', 1)] }), [path]: refusal(401, 'unauthorized') })
    await expect(ended.agent.checkLibraryFile(F('f1'))).rejects.toMatchObject({ code: 'unauthorized' })
    expect(ended.agent.read().resources.meta).toMatchObject({ status: 'error', error: 'unauthorized' })
    const gone = await loaded({ ...reads({ library: [file('f1', 1)] }), [path]: refusal(404, 'not_found') })
    await expect(gone.agent.checkLibraryFile(F('f1'))).rejects.toMatchObject({ code: 'not_found' })
    expect(gone.agent.read().resources.meta.status).toBe('ready')
  })
})

describe('delete and restore', () => {
  test("a delete leaves at once and sends each file's rev; an Undo sends the rev the delete's answer gave", async () => {
    const { agent, calls } = await loaded({
      ...reads({ library: [file('f2', 2), file('f1', 1)] }),
      'POST /api/library/delete': { body: { items: [file('f2', 2, 2)] } },
      'POST /api/library/restore': { body: { items: [file('f2', 2, 3)] } },
    })
    const del = agent.deleteFiles([F('f2')])
    expect(agent.listFiles().map(f => f.id)).toEqual([F('f1')])
    // The Undo before the delete has answered: it waits, then sends rev 2.
    const back = agent.restoreFiles([F('f2')])
    await Promise.all([del, back])
    expect(bodyOf(calls, '/api/library/delete')).toEqual([{ items: [{ id: F('f2'), ifRev: 1 }] }])
    expect(bodyOf(calls, '/api/library/restore')).toEqual([{ items: [{ id: F('f2'), ifRev: 2 }] }])
    expect(agent.listFiles().map(f => [f.id, f.rev])).toEqual([[F('f2'), 3], [F('f1'), 1]])
  })
  test('a refusal puts the files back', async () => {
    const refused = await loaded({ ...reads({ library: [file('f1', 1)] }), 'POST /api/library/delete': refusal(503, 'unavailable') })
    await expect(refused.agent.deleteFiles([F('f1')])).rejects.toMatchObject({ code: 'unavailable' })
    expect(refused.agent.listFiles().map(f => [f.id, f.rev])).toEqual([[F('f1'), 1]])
  })
  test("a conflict reads the Library again: a file someone else deleted doesn't come back as a ghost", async () => {
    let lists = 0
    const { agent } = await loaded({
      ...reads(),
      'GET /api/library?limit=100': () => ({ body: { items: ++lists === 1 ? [file('f2', 2), file('f1', 1)] : [file('f1', 1)], nextCursor: null } }),
      'POST /api/library/delete': refusal(409, 'conflict', { current: { items: [file('f2', 2, 3)] } }),
    })
    const relisted = new Promise<void>(done => {
      const off = agent.subscribe(() => { if (lists === 2 && agent.listFiles().length === 1) { off(); done() } })
    })
    await expect(agent.deleteFiles([F('f2')])).rejects.toMatchObject({ code: 'conflict' })
    await relisted
    expect(lists).toBe(2)
    expect(agent.listFiles().map(f => f.id)).toEqual([F('f1')])
  })
  test('no blink: a delete answering while its Undo is queued leaves the file live and folds in its rev; a failed Undo keeps that rev', async () => {
    let restores = 0
    const { agent, calls } = await loaded({
      ...reads({ library: [file('f1', 1)] }),
      'POST /api/library/delete': { body: { items: [file('f1', 1, 2)] } },
      'POST /api/library/restore': () => (++restores === 1 ? refusal(503, 'unavailable') : { body: { items: [file('f1', 1, 3)] } }),
    })
    const del = agent.deleteFiles([F('f1')])
    const back = agent.restoreFiles([F('f1')])
    // From the Undo's own apply until the delete has answered, every snapshot shows the file.
    const shown: boolean[] = []
    const off = agent.subscribe(() => shown.push(agent.listFiles().some(f => f.id === F('f1'))))
    await del
    off()
    expect(shown.every(Boolean), 'the file never left the list').toBe(true)
    expect(agent.listFiles().map(f => [f.id, f.rev]), 'live, at the rev the delete answered').toEqual([[F('f1'), 2]])
    await expect(back).rejects.toMatchObject({ code: 'unavailable' })
    expect(agent.listFiles().map(f => f.id), 'the refused Undo puts it back among the deleted').toEqual([])
    await agent.restoreFiles([F('f1')])
    expect(bodyOf(calls, '/api/library/restore')).toEqual([{ items: [{ id: F('f1'), ifRev: 2 }] }, { items: [{ id: F('f1'), ifRev: 2 }] }])
    expect(agent.listFiles().map(f => [f.id, f.rev])).toEqual([[F('f1'), 3]])
  })
  test('two deletes on different files, the first refused: that file comes back live, the other stays deleted', async () => {
    const { agent } = await loaded({
      ...reads({ library: [file('f2', 2), file('f1', 1)] }),
      'POST /api/library/delete': req => (req.body?.includes(F('f1')) ? refusal(503, 'unavailable') : { body: { items: [file('f2', 2, 2)] } }),
    })
    const first = agent.deleteFiles([F('f1')])
    const second = agent.deleteFiles([F('f2')])
    await expect(first).rejects.toMatchObject({ code: 'unavailable' })
    await second
    expect(agent.listFiles().map(f => f.id)).toEqual([F('f1')])
  })
  test("a conflict's fresh read waits for the Library writes queued behind it, so it can't bring a ghost back", async () => {
    // The server's own state: f2 is deleted by the queued write; the list answers from that state when it is read.
    let f2Deleted = false
    let lists = 0
    const { agent, calls } = await loaded({
      ...reads(),
      'GET /api/library?limit=100': () => {
        lists++
        return { body: { items: [...(f2Deleted ? [] : [file('f2', 2, 1)]), file('f1', 1, 3)], nextCursor: null } }
      },
      'POST /api/library/delete': req => {
        if (req.body?.includes(F('f1'))) return refusal(409, 'conflict', { current: { items: [file('f1', 1, 3)] } })
        f2Deleted = true
        return { body: { items: [file('f2', 2, 2)] } }
      },
      'POST /api/library/restore': { body: { items: [file('f2', 2, 3)] } },
    })
    const settled = new Promise<void>(done => { const off = agent.subscribe(() => { if (lists === 2) { off(); done() } }) })
    const a = agent.deleteFiles([F('f1')])
    const b = agent.deleteFiles([F('f2')])
    await expect(a).rejects.toMatchObject({ code: 'conflict' })
    await b
    await settled
    const order = calls.map(c => `${c.method} ${c.path}`).filter(c => c.includes('/api/library'))
    expect(order.slice(-2), 'the fresh read comes after the queued delete').toEqual(['POST /api/library/delete', 'GET /api/library?limit=100'])
    expect(agent.listFiles().map(f => [f.id, f.rev])).toEqual([[F('f1'), 3]])
    // f2 is still this client's to undo.
    await agent.restoreFiles([F('f2')])
    expect(agent.listFiles().map(f => f.id)).toEqual([F('f2'), F('f1')])
  })
  test('nothing is sent for an id the list lacks, an id twice, or over 100', async () => {
    const { agent, calls } = await loaded(reads({ library: [file('f1', 1)] }))
    await expect(agent.deleteFiles(['nope'])).rejects.toMatchObject({ code: 'not_found' })
    await expect(agent.deleteFiles([F('f1'), F('f1')])).rejects.toMatchObject({ code: 'invalid' })
    await expect(agent.deleteFiles([])).rejects.toMatchObject({ code: 'invalid' })
    // A restore of a file this client doesn't hold as deleted (an Undo joined to a refused delete) skips it: nothing to send.
    await agent.restoreFiles([F('f1')])
    expect(calls.filter(c => c.method === 'POST')).toEqual([])
  })
})

describe('upload and download', () => {
  test('each file is sent with its name percent-encoded and joins the list newest first; a refusal stops the rest with what to do', async () => {
    let n = 0
    const { agent, calls } = await loaded({
      ...reads({ library: [file('f1', 1)] }),
      'POST /api/library/uploads': () => (++n === 1
        ? { status: 201, body: file('u1', 50, 1, { name: 'stock list.csv', place: 'uploads', madeByAgent: false }) }
        : { status: 400, body: { error: { code: 'invalid', reason: 'type_not_allowed' } } }),
    })
    const heard: string[] = []
    agent.onNotice(x => { if (x.type === 'error') heard.push(x.text) })
    const files = [new File(['a,1\n'], 'stock list.csv'), new File(['<html>'], 'page.pdf'), new File(['x'], 'never.csv')]
    await expect(agent.uploadFiles(files)).rejects.toMatchObject({ code: 'invalid', reason: 'type_not_allowed' })
    const sent = calls.filter(c => c.path === '/api/library/uploads')
    expect(sent.map(c => c.headers['X-File-Name'])).toEqual(['stock%20list.csv', 'page.pdf'])
    expect(heard).toEqual(["page.pdf isn't a type Inhouse can read. It can read PDF, PNG, JPEG, WEBP, GIF, CSV, plain text, Markdown, JSON, Excel (.xlsx), Word (.docx), PowerPoint (.pptx), HTML and SVG."])
    expect(agent.listFiles().map(f => f.id)).toEqual([F('u1'), F('f1')])
  })
  test("an empty file's refusal keeps its reason (PR 312 review, L7) and says what to do", async () => {
    const { agent } = await loaded({
      ...reads({ library: [] }),
      'POST /api/library/uploads': { status: 400, body: { error: { code: 'invalid', reason: 'empty' } } },
    })
    const heard: string[] = []
    agent.onNotice(x => { if (x.type === 'error') heard.push(x.text) })
    await expect(agent.uploadFiles([new File([], 'blank.csv')])).rejects.toMatchObject({ code: 'invalid', reason: 'empty' })
    expect(heard).toEqual(['blank.csv is empty. Pick a file with something in it.'])
  })
  test("the download URL is row 64's, the id kept in one segment", async () => {
    const { agent } = await loaded(reads())
    expect(agent.fileDownloadUrl('f_abc')).toBe('/api/library/f_abc/download')
    expect(agent.fileDownloadUrl('../x?y')).toBe('/api/library/..%2Fx%3Fy/download')
  })
  test("an answer's own picture shows from its task's file route, which still has a version the Library's replaced", async () => {
    const { agent } = await loaded(reads())
    expect(agent.taskFileUrl('f_abc')).toBe('/api/files/f_abc')
    expect(agent.taskFileUrl('../x?y')).toBe('/api/files/..%2Fx%3Fy')
  })
  test("the preview URL is row 172's, the id kept in one segment", async () => {
    const { agent } = await loaded(reads())
    expect(agent.filePreviewUrl('f_abc')).toBe('/api/library/f_abc/preview')
    expect(agent.filePreviewUrl('../x?y')).toBe('/api/library/..%2Fx%3Fy/preview')
  })
})

describe('the deleted files', () => {
  const GONE = 'GET /api/library?limit=100&deleted=1'
  test('every page of what the server holds as deleted, newest first, stable between changes; the live list is untouched', async () => {
    const { agent } = await loaded({
      ...reads({ library: [file('f1', 1)] }),
      // The oldest-made file was deleted last.
      [GONE]: { body: { items: [file('d1', 10, 3, { deletedAt: iso(900) }), file('d3', 30, 4, { deletedAt: iso(800) })], nextCursor: 'c1' } },
      'GET /api/library?limit=100&cursor=c1&deleted=1': { body: { items: [file('d2', 20, 2, { deletedAt: iso(700) })], nextCursor: null } },
    })
    expect(agent.listDeletedFiles()).toEqual([])
    await agent.loadDeletedFiles()
    expect(agent.listDeletedFiles().map(f => [f.id, f.rev, f.deletedAt?.ms])).toEqual([[F('d1'), 3, 900], [F('d3'), 4, 800], [F('d2'), 2, 700]])
    expect(agent.listDeletedFiles(), 'stable between changes').toBe(agent.listDeletedFiles())
    expect(agent.listFiles().map(f => f.id)).toEqual([F('f1')])
  })
  test("a restore of a file someone else deleted sends the rev the deleted listing gave and puts it back among the live files", async () => {
    const { agent, calls } = await loaded({
      ...reads({ library: [file('f1', 1)] }),
      [GONE]: { body: { items: [file('d2', 20, 5)], nextCursor: null } },
      'POST /api/library/restore': { body: { items: [file('d2', 20, 6)] } },
    })
    await agent.loadDeletedFiles()
    await agent.restoreFiles([F('d2')])
    expect(bodyOf(calls, '/api/library/restore')).toEqual([{ items: [{ id: F('d2'), ifRev: 5 }] }])
    expect(agent.listDeletedFiles()).toEqual([])
    expect(agent.listFiles().map(f => [f.id, f.rev])).toEqual([[F('d2'), 6], [F('f1'), 1]])
  })
  test('several files restore together, in one request', async () => {
    const { agent, calls } = await loaded({
      ...reads(),
      [GONE]: { body: { items: [file('d2', 20, 5), file('d1', 10, 2)], nextCursor: null } },
      'POST /api/library/restore': { body: { items: [file('d2', 20, 6), file('d1', 10, 3)] } },
    })
    await agent.loadDeletedFiles()
    await agent.restoreFiles([F('d2'), F('d1')])
    expect(bodyOf(calls, '/api/library/restore')).toEqual([{ items: [{ id: F('d2'), ifRev: 5 }, { id: F('d1'), ifRev: 2 }] }])
    expect(agent.listFiles().map(f => f.id)).toEqual([F('d2'), F('d1')])
  })
  test('a delete made here is among the deleted files at once, and a read replaces the list with the server\'s', async () => {
    const { agent } = await loaded({
      ...reads({ library: [file('f2', 2), file('f1', 1)] }),
      'POST /api/library/delete': { body: { items: [file('f2', 2, 2, { deletedAt: iso(500) })] } },
      [GONE]: { body: { items: [file('f2', 2, 2, { deletedAt: iso(500) }), file('d0', 5, 9, { deletedAt: iso(400) })], nextCursor: null } },
    })
    const sent = agent.deleteFiles([F('f2')])
    expect(agent.listDeletedFiles().map(f => [f.id, f.deletedAt?.ms]), 'dated before the server answers').toEqual([[F('f2'), 10_000]])
    await sent
    expect(agent.listDeletedFiles().map(f => [f.id, f.deletedAt?.ms])).toEqual([[F('f2'), 500]])
    await agent.loadDeletedFiles()
    expect(agent.listDeletedFiles().map(f => [f.id, f.rev])).toEqual([[F('f2'), 2], [F('d0'), 9]])
  })
  test('a file restored by someone else is dropped by the next Library read, not left as a deleted one', async () => {
    let lists = 0
    const { agent } = await loaded({
      ...reads(),
      'GET /api/library?limit=100': () => ({ body: { items: ++lists === 1 ? [] : [file('d1', 10, 3)], nextCursor: null } }),
      [GONE]: { body: { items: [file('d1', 10, 2)], nextCursor: null } },
    })
    await agent.loadDeletedFiles()
    expect(agent.listDeletedFiles().map(f => f.id)).toEqual([F('d1')])
    await agent.retry('library')
    expect(agent.listDeletedFiles()).toEqual([])
    expect(agent.listFiles().map(f => f.id)).toEqual([F('d1')])
  })
  test('a refused read rejects with its code, tells the person, and leaves the list as it was', async () => {
    const { agent } = await loaded({ ...reads(), [GONE]: refusal(503, 'unavailable') })
    const heard: string[] = []
    agent.onNotice(x => { if (x.type === 'error') heard.push(x.code) })
    await expect(agent.loadDeletedFiles()).rejects.toMatchObject({ code: 'unavailable' })
    expect(heard).toEqual(['unavailable'])
    expect(agent.listDeletedFiles()).toEqual([])
  })
})

describe('the live and the deleted lists agree by revision', () => {
  const GONE = 'GET /api/library?limit=100&deleted=1'
  const LIVE = 'GET /api/library?limit=100'
  const text = (k: string, ms: number, rev: number) => file(k, ms, rev, { text: 'hello' })
  test('a file the deleted read lists at a newer revision leaves All files at once', async () => {
    const { agent } = await loaded({ ...reads({ library: [text('a', 5, 1)] }), [GONE]: { body: { items: [text('a', 5, 2)], nextCursor: null } } })
    expect(agent.listFiles().map(f => f.id)).toEqual([F('a')])
    await agent.loadDeletedFiles()
    expect(agent.listFiles()).toEqual([])
    expect(agent.listDeletedFiles().map(f => [f.id, f.rev])).toEqual([[F('a'), 2]])
  })
  test('an older live answer arriving after the deleted read leaves the file deleted', async () => {
    let live = 0
    const { agent } = await loaded({
      ...reads(),
      [LIVE]: () => ({ body: { items: ++live === 1 ? [] : [text('a', 5, 1)], nextCursor: null } }),
      [GONE]: { body: { items: [text('a', 5, 2)], nextCursor: null } },
    })
    await agent.loadDeletedFiles()
    await agent.retry('library')
    expect(live).toBe(2)
    expect(agent.listFiles()).toEqual([])
    expect(agent.listDeletedFiles().map(f => [f.id, f.rev])).toEqual([[F('a'), 2]])
  })
  test('a restore newer than the deleted read wins in either order', async () => {
    // The live read (rev 3) lands before the deleted read that still lists rev 2: the late deleted answer is ignored.
    const first = await loaded({ ...reads({ library: [text('a', 5, 3)] }), [GONE]: { body: { items: [text('a', 5, 2)], nextCursor: null } } })
    await first.agent.loadDeletedFiles()
    expect(first.agent.listDeletedFiles()).toEqual([])
    expect(first.agent.listFiles().map(f => [f.id, f.rev])).toEqual([[F('a'), 3]])
    // The deleted read (rev 2) lands first, then the live read that shows the restore: the file leaves the deleted list.
    let live = 0
    const second = await loaded({
      ...reads(),
      [LIVE]: () => ({ body: { items: ++live === 1 ? [] : [text('a', 5, 3)], nextCursor: null } }),
      [GONE]: { body: { items: [text('a', 5, 2)], nextCursor: null } },
    })
    await second.agent.loadDeletedFiles()
    expect(second.agent.listDeletedFiles().map(f => f.id)).toEqual([F('a')])
    await second.agent.retry('library')
    expect(second.agent.listDeletedFiles()).toEqual([])
    expect(second.agent.listFiles().map(f => [f.id, f.rev])).toEqual([[F('a'), 3]])
  })
  test('a live answer at the deleted revision or older drops nothing from either list that it should keep', async () => {
    const { agent } = await loaded({ ...reads({ library: [text('b', 4, 1), text('a', 5, 1)] }), [GONE]: { body: { items: [text('c', 6, 2)], nextCursor: null } } })
    const before = agent.listFiles()
    await agent.loadDeletedFiles()
    expect(agent.listFiles(), 'untouched when nothing moves').toBe(before)
    expect(agent.listDeletedFiles().map(f => f.id)).toEqual([F('c')])
  })
})
