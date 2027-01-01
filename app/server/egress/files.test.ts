// The egress's files route (p3-design 8.5) on the real D1 and R2, and the scope property extended to files (acceptance
// 6). Ways it can fail, written down first:
//  1. a PUT outside `outputs/` is kept; a refused PUT (hash, type, size) keeps its slot or its row;
//  2. a pending output is listed or served before `confirm`;
//  3. chat A's token reads, lists or writes chat B's files, whatever path or header it sends;
//  4. a race for a turn's last slot gives two saves.
import { fc } from '@fast-check/vitest'
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import { createRunTokens } from '../do/brand-agent/tokens.ts'
import { HTML_STAMP } from '../../shared/files/safe-markup.ts'
import { FILE_CAPS, TOOL_VIDEO_TYPES } from '../files-io/caps.ts'
import { fileStore } from '../files-io/store.ts'
import { gif, gifComment, png, tEXt, zTXt, bytes as utf8Bytes } from '../files-io/testing/images.ts'
import { handleEgress } from './index.ts'
import { egressRequest, FakeEgressRpc, GRANT, harness, NO_CAPTURE } from './testing/harness.ts'

const db = env.DB
const files = fileStore({ db, bucket: env.FILES })
const enc = new TextEncoder()
const sha = async (s: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)))].map(x => x.toString(16).padStart(2, '0')).join('')
let n = 0
const uniq = () => `${++n}-${Math.random().toString(36).slice(2, 8)}`

beforeAll(async () => {
  await db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, name, email_norm, created_at_ms) VALUES ('m_egress_files', 'person', 'member', 'active', 'Ada', 'egress-files@example.com', 1)").run()
})
const newChat = async () => {
  const id = `chat-${uniq()}`
  await db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, 'm_egress_files', 'Files', 1, 1)").bind(id).run()
  return id
}
const setup = async () => {
  const grant = { ...GRANT, chatId: await newChat(), turnId: `t_${uniq()}` }
  const h = await harness({ files, bucket: env.FILES, newFileId: () => `f_e_${uniq()}` }, grant)
  return { grant, h }
}
const putFile = async (h: Awaited<ReturnType<typeof harness>>, path: string, body: string, hash?: string) =>
  handleEgress(egressRequest(`/files/${path}`, { method: 'PUT', body, headers: { 'x-inhouse-sha256': hash ?? (await sha(body)), 'content-type': 'text/csv' } }), h.deps, NO_CAPTURE)
const outputsOf = async (turnId: string) => (await db.prepare("SELECT COUNT(*) AS n FROM chat_files WHERE turn_id = ? AND kind = 'output'").bind(turnId).first<number>('n'))

describe('PUT (failure 1)', () => {
  it('only under outputs/; a wrong hash, a refused type or an oversized body frees its slot', async () => {
    const { grant, h } = await setup()
    expect((await putFile(h, 'inputs/x.csv', 'a,1\n')).status).toBe(403)
    expect((await putFile(h, 'outputs/t.csv', 'a,1\n', 'a'.repeat(64))).status).toBe(400)
    expect((await putFile(h, 'outputs/p.gif', 'GIF89a')).status).toBe(415)
    // The runner sends HTML already stamped (safe-markup.ts); one that isn't is refused, never changed under its hash.
    expect((await putFile(h, 'outputs/p.html', '<html><script>1</script>')).status).toBe(415)
    const big = 'x'.repeat(FILE_CAPS.maxFileBytes + 1)
    expect((await putFile(h, 'outputs/big.txt', big)).status).toBe(413)
    expect((await putFile(h, 'outputs/..%2Fescape.csv', 'a,1\n')).status).toBe(400)
    expect(await outputsOf(grant.turnId)).toBe(0)
    const ok = await putFile(h, 'outputs/sub%20dir/t%231.csv', 'a,1\n')
    expect(ok.status).toBe(400)
    const good = await putFile(h, 'outputs/sub%20dir/t1.csv', 'a,1\n')
    expect(good.status).toBe(201)
    expect(await good.json()).toEqual({ path: 'outputs/sub dir/t1.csv', bytes: 4, contentType: 'text/csv' })
    expect(await outputsOf(grant.turnId)).toBe(1)
  })
})

describe('an R2 write that fails (failure 1)', () => {
  it('answers 502 save_failed and frees the slot', async () => {
    const { grant, h } = await setup()
    h.deps.files = { ...files, putBytes: async () => { throw new Error('r2 down') } }
    const res = await putFile(h, 'outputs/z.csv', 'z,1\n')
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({ error: 'save_failed' })
    expect(await outputsOf(grant.turnId)).toBe(0)
  })
  it('a body without its declared length, or a length that lies, is refused and frees the slot', async () => {
    const { grant, h } = await setup()
    const sha1 = await sha('a,1\n')
    for (const headers of [{ 'content-length': '3' }, { 'content-length': '9' }]) {
      const res = await handleEgress(egressRequest('/files/outputs/l.csv', { method: 'PUT', body: 'a,1\n', headers: { 'x-inhouse-sha256': sha1, ...headers } }), h.deps, NO_CAPTURE)
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({ error: 'length_mismatch' })
    }
    expect(await outputsOf(grant.turnId)).toBe(0)
  })
})

describe('a slot row gone while the bytes were written (failure 1)', () => {
  it('answers 409 conflict, not 201: nothing the runner could confirm was kept', async () => {
    const { grant, h } = await setup()
    // The sweep's pending expiry (or a purge) deletes the pending row between the reserve and the complete.
    let written = ''
    h.deps.files = { ...files, putBytes: async (key, body, hash, type) => {
      await files.putBytes(key, body, hash, type)
      written = key
      await db.prepare('DELETE FROM chat_files WHERE turn_id = ?').bind(grant.turnId).run()
    } }
    const res = await putFile(h, 'outputs/gone.csv', 'g,1\n')
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'conflict' })
    expect(await outputsOf(grant.turnId)).toBe(0)
    // The bytes the unconfirmable slot got are deleted, not left in R2.
    expect(written).not.toBe('')
    expect(await env.FILES.head(written)).toBeNull()
  })
})

describe('a completion that throws after R2 took the object (failure 5)', () => {
  const failing = async (cleanup: 'ok' | 'fails') => {
    const { grant, h } = await setup()
    let written = ''
    h.deps.files = {
      ...files,
      putBytes: async (key, body, hash, type) => { await files.putBytes(key, body, hash, type); written = key },
      completeOutput: async () => { throw new Error('d1 down') },
      ...(cleanup === 'fails' ? { deleteBytes: async () => { throw new Error('r2 down') } } : {}),
    }
    return { grant, h, written: () => written }
  }
  it('the row is dropped and the object deleted, and the caller gets the 500, not a 201', async () => {
    const { grant, h, written } = await failing('ok')
    expect((await putFile(h, 'outputs/t.csv', 't,1\n')).status).toBe(500)
    expect(written()).not.toBe('')
    expect(await env.FILES.head(written())).toBeNull()
    expect(await outputsOf(grant.turnId)).toBe(0)
  })
  it('a cleanup that fails is logged, not swallowed: the object is left for the sweep and the caller still gets the 500', async () => {
    const { grant, h, written } = await failing('fails')
    expect((await putFile(h, 'outputs/t.csv', 't,1\n')).status).toBe(500)
    expect(await env.FILES.head(written())).not.toBeNull()
    expect(await outputsOf(grant.turnId)).toBe(0)
    expect(h.logs).toContainEqual({ event: 'egress_file_cleanup_failed', route: 'files', error: 'Error' })
  })
  it('an object whose row turned out saved (the completion committed, then threw) is never deleted', async () => {
    const { grant, h } = await setup()
    let written = ''
    h.deps.files = {
      ...files,
      putBytes: async (key, body, hash, type) => { await files.putBytes(key, body, hash, type); written = key },
      completeOutput: async (id, f) => {
        await files.completeOutput(id, f)
        await db.prepare("UPDATE chat_files SET state = 'saved' WHERE id = ?").bind(id).run()
        throw new Error('the reply was lost')
      },
    }
    expect((await putFile(h, 'outputs/t.csv', 't,1\n')).status).toBe(500)
    expect(await env.FILES.head(written)).not.toBeNull()
    expect(await outputsOf(grant.turnId)).toBe(1)
  })
})

describe('a drop that throws after its delete committed (#913)', () => {
  it('is logged on its own, the object is deleted (the row is confirmed gone), and the caller still gets the 500', async () => {
    const { grant, h } = await setup()
    let written = ''
    h.deps.files = {
      ...files,
      putBytes: async (key, body, hash, type) => { await files.putBytes(key, body, hash, type); written = key },
      completeOutput: async () => { throw new Error('d1 down') },
      dropOutput: async id => { await files.dropOutput(id); throw new Error('the reply was lost') },
    }
    expect((await putFile(h, 'outputs/t.csv', 't,1\n')).status).toBe(500)
    expect(h.logs).toContainEqual({ event: 'egress_file_drop_failed', route: 'files', error: 'Error' })
    expect(await env.FILES.head(written)).toBeNull()
    expect(await outputsOf(grant.turnId)).toBe(0)
  })
  it('a drop that failed before deleting leaves the row pending, so its object stays for the sweep', async () => {
    const { grant, h } = await setup()
    let written = ''
    h.deps.files = {
      ...files,
      putBytes: async (key, body, hash, type) => { await files.putBytes(key, body, hash, type); written = key },
      completeOutput: async () => { throw new Error('d1 down') },
      dropOutput: async () => { throw new Error('d1 down') },
    }
    expect((await putFile(h, 'outputs/t.csv', 't,1\n')).status).toBe(500)
    expect(h.logs).toContainEqual({ event: 'egress_file_drop_failed', route: 'files', error: 'Error' })
    expect(await env.FILES.head(written)).not.toBeNull()
    expect(await outputsOf(grant.turnId)).toBe(1)
  })
})

describe('a stamped HTML PUT (#914)', () => {
  it('is reserved at its declared bytes and kept as sent, never a byte short', async () => {
    const { grant, h } = await setup()
    const body = `<!DOCTYPE html>${HTML_STAMP}<p>hi</p>`
    const res = await handleEgress(egressRequest('/files/outputs/p.html', { method: 'PUT', body, headers: { 'x-inhouse-sha256': await sha(body), 'content-type': 'text/html' } }), h.deps, NO_CAPTURE)
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual({ path: 'outputs/p.html', bytes: enc.encode(body).length, contentType: 'text/html' })
    expect(await files.turnOutputs(grant.turnId)).toEqual({ count: 1, bytes: enc.encode(body).length })
  })
  it('with a UTF-8 BOM is refused 415 and frees its slot, nothing in R2', async () => {
    const { grant, h } = await setup()
    const body = `\uFEFF<!DOCTYPE html>${HTML_STAMP}<p>hi</p>`
    const res = await handleEgress(egressRequest('/files/outputs/p.html', { method: 'PUT', body, headers: { 'x-inhouse-sha256': await sha(body), 'content-type': 'text/html' } }), h.deps, NO_CAPTURE)
    expect(res.status).toBe(415)
    expect(await outputsOf(grant.turnId)).toBe(0)
  })
})

describe('a streamed PUT (p3-design 8.5, a streamed size)', () => {
  const MiB3 = 3_145_728
  // Letters by position (`0x61 + (i * 7 % 26)`): a reordered or repeated chunk changes the hash (shasum literal).
  const SHA_3MIB_C = '6f97f83d8f09e4a4ff2346a040e4cdb2bdbec92c42547d6cf600e231e2396d26'
  const stream = (total: number) => {
    let at = 0
    return new ReadableStream<Uint8Array>({
      pull(c) {
        if (at >= total) return c.close()
        const len = Math.min(65_536, total - at)
        const b = new Uint8Array(len)
        for (let i = 0; i < len; i++) b[i] = 0x61 + (((at + i) * 7) % 26)
        at += len
        c.enqueue(b)
      },
    }, { highWaterMark: 0 })
  }
  const put = (h: Awaited<ReturnType<typeof harness>>, path: string, body: ReadableStream<Uint8Array>, declared: number, hash: string) =>
    // egressRequest's bodies are strings; a stream body goes on a copy of its request.
    handleEgress(new Request(egressRequest(`/files/${path}`, { method: 'PUT', headers: { 'x-inhouse-sha256': hash, 'content-length': String(declared) } }), { body }), h.deps, NO_CAPTURE)
  it('3 MiB: the row records the literal hash and size, pending; R2 holds the bytes with that checksum', async () => {
    const { grant, h } = await setup()
    const res = await put(h, 'outputs/big.csv', stream(MiB3), MiB3, SHA_3MIB_C)
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual({ path: 'outputs/big.csv', bytes: MiB3, contentType: 'text/csv' })
    const row = await db.prepare("SELECT bytes, sha256, content_type, state, r2_key FROM chat_files WHERE turn_id = ? AND kind = 'output'").bind(grant.turnId).first<{ r2_key: string }>()
    expect(row).toMatchObject({ bytes: MiB3, sha256: SHA_3MIB_C, content_type: 'text/csv', state: 'pending' })
    const head = await env.FILES.head(row!.r2_key)
    expect(head?.size).toBe(MiB3)
    expect([...new Uint8Array(head!.checksums.sha256!)].map(x => x.toString(16).padStart(2, '0')).join('')).toBe(SHA_3MIB_C)
    const back = await (await env.FILES.get(row!.r2_key))!.arrayBuffer()
    expect([...new Uint8Array(await crypto.subtle.digest('SHA-256', back))].map(x => x.toString(16).padStart(2, '0')).join('')).toBe(SHA_3MIB_C)
  })
  it('short, long or wrong-hash 3 MiB bodies: 400 with their code, the slot freed, nothing in R2', async () => {
    const { grant, h } = await setup()
    const cases: [ReadableStream<Uint8Array>, number, string, string][] = [
      [stream(MiB3 - 1), MiB3, SHA_3MIB_C, 'length_mismatch'],
      [stream(MiB3 + 1), MiB3, SHA_3MIB_C, 'length_mismatch'],
      [stream(MiB3), MiB3, 'b'.repeat(64), 'hash'],
    ]
    for (const [body, declared, hash, error] of cases) {
      const res = await put(h, 'outputs/big.csv', body, declared, hash)
      expect([res.status, await res.json()]).toEqual([400, { error }])
    }
    expect(await outputsOf(grant.turnId)).toBe(0)
    expect((await env.FILES.list({ prefix: `files/${grant.chatId}/` })).objects).toEqual([])
  })
})

describe('pending until confirm (failure 2)', () => {
  it('a saved output is listed and served only after confirm', async () => {
    const { grant, h } = await setup()
    await putFile(h, 'outputs/r.csv', 'q,9\n')
    const list = async () => (await handleEgress(egressRequest('/files/', { method: 'GET' }), h.deps, NO_CAPTURE)).json()
    expect(await list()).toEqual({ files: [] })
    expect((await handleEgress(egressRequest('/files/outputs/r.csv', { method: 'GET' }), h.deps, NO_CAPTURE)).status).toBe(404)
    await files.confirm(grant.chatId, grant.turnId, 'outputs/r.csv', await sha('q,9\n'), 5)
    expect(await list()).toEqual({ files: [{ path: 'outputs/r.csv', bytes: 4 }] })
    const got = await handleEgress(egressRequest('/files/outputs/r.csv', { method: 'GET' }), h.deps, NO_CAPTURE)
    expect(await got.text()).toBe('q,9\n')
    expect(got.headers.get('content-type')).toBe('text/csv')
  })

  it("a file in the Library's trash isn't brought into the next run's folder, and a restored one is; the chat still counts as holding files, so the run asks", async () => {
    const { grant, h } = await setup()
    for (const [name, at] of [['outputs/a.csv', 5], ['outputs/b.csv', 6]] as const) {
      await putFile(h, name, `${name}\n`)
      await files.confirm(grant.chatId, grant.turnId, name, await sha(`${name}\n`), at)
    }
    const listed = async () => (await (await handleEgress(egressRequest('/files/', { method: 'GET' }), h.deps, NO_CAPTURE)).json<{ files: { path: string }[] }>()).files.map(f => f.path).sort()
    expect(await listed()).toEqual(['outputs/a.csv', 'outputs/b.csv'])
    await db.prepare("INSERT INTO library_marks (file_id, source, deleted_at_ms, deleted_by, rev) SELECT id, 'chat', 10, 'm_egress_files', 2 FROM chat_files WHERE chat_id = ?").bind(grant.chatId).run()
    expect(await listed()).toEqual([])
    // Said to hold none, a run's start would skip the list, and a warm folder would keep the deleted copies.
    expect(await files.holdsAny(grant.chatId)).toBe(true)
    // The chat's own list of files (route 40) is as it was.
    expect(await files.listCurrent(grant.chatId)).toHaveLength(2)
    await db.prepare("UPDATE library_marks SET deleted_at_ms = NULL, deleted_by = NULL, rev = 3 WHERE file_id IN (SELECT id FROM chat_files WHERE chat_id = ? AND name = 'a.csv')").bind(grant.chatId).run()
    expect(await listed()).toEqual(['outputs/a.csv'])
  })

  it('the listing a run restores from names videos last, whatever their age: the restore budget is spent on them last', async () => {
    const { grant, h } = await setup()
    const row = (kind: 'input' | 'output', name: string, type: string, at: number) =>
      db.prepare(`INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, turn_id, created_at_ms) VALUES (?, ?, ?, ?, ?, ?, 9, ?, ?, 'saved', ?, ?)`)
        .bind(`v-${uniq()}`, grant.chatId, kind, `${kind}s/${name}`, name, type, name, `files/${grant.chatId}/${name}`, kind === 'output' ? grant.turnId : null, at)
    await db.batch([
      row('output', 'old.csv', 'text/csv', 1), row('output', 'clip.mp4', 'video/mp4', 2), row('output', 'shot.png', 'image/png', 3),
      row('output', 'loop.webm', 'video/webm', 4), row('input', 'brief.pdf', 'application/pdf', 5),
    ])
    const listed = await (await handleEgress(egressRequest('/files/', { method: 'GET' }), h.deps, NO_CAPTURE)).json<{ files: { path: string }[] }>()
    expect(listed.files.map(f => f.path)).toEqual(['inputs/brief.pdf', 'outputs/shot.png', 'outputs/old.csv', 'outputs/loop.webm', 'outputs/clip.mp4'])
  })
})

/** Saved output rows for a turn, written straight to D1 (as many as `sizes` has; each of that many bytes). */
const give = async (turnId: string, chatId: string, sizes: number[], state: 'pending' | 'saved' = 'saved') => {
  await db.batch(sizes.map((bytes, i) => {
    const id = `g${i}-${uniq()}`
    return db.prepare("INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, turn_id, created_at_ms) VALUES (?, ?, 'output', ?, ?, 'text/csv', ?, ?, ?, ?, ?, 1)")
      .bind(id, chatId, `outputs/${id}.csv`, `${id}.csv`, bytes, id, `files/${chatId}/${id}`, state, turnId)
  }))
}
/** A PUT whose body is a counting stream (`pulled` is how many bytes anything read from it) of the declared length. */
const streamedPut = (h: Awaited<ReturnType<typeof harness>>, path: string, text: string) => {
  const bytes = enc.encode(text)
  const probe = { pulled: 0 }
  const body = new ReadableStream<Uint8Array>({ pull(c) { probe.pulled += bytes.length; c.enqueue(bytes); c.close() } }, { highWaterMark: 0 })
  return sha(text).then(hash => ({
    probe,
    response: handleEgress(new Request(egressRequest(`/files/${path}`, { method: 'PUT', headers: { 'x-inhouse-sha256': hash, 'content-length': String(bytes.length) } }), { body, duplex: 'half' } as RequestInit), h.deps, NO_CAPTURE),
  }))
}
/** The files store over an R2 bucket that counts the puts it gets. */
const countingFiles = () => {
  const puts: string[] = []
  const bucket = { put: (key: string, ...rest: [never, never?]) => (puts.push(key), env.FILES.put(key, ...(rest as unknown as [ReadableStream])) ), get: env.FILES.get.bind(env.FILES), delete: env.FILES.delete.bind(env.FILES) }
  return { puts, files: fileStore({ db, bucket: bucket as never }) }
}

describe('the last slot (failure 4)', () => {
  it('two concurrent PUTs for the last of 50 slots: exactly one 201, the other 409', async () => {
    const { grant, h } = await setup()
    expect(FILE_CAPS.maxFilesPerTurn).toBe(50)
    // 49 files already in the answer (rows written directly: 49 PUTs would only prove the slot count slowly).
    await give(grant.turnId, grant.chatId, Array.from({ length: 49 }, () => 4))
    const statuses = (await Promise.all([putFile(h, 'outputs/a.csv', 'a,1\n'), putFile(h, 'outputs/b.csv', 'b,1\n')])).map(r => r.status).sort()
    expect(statuses).toEqual([201, 409])
    expect(await outputsOf(grant.turnId)).toBe(50)
  })
})

describe("an answer's total bytes (S-16)", () => {
  const MAX = FILE_CAPS.maxAnswerBytes
  const slotOf = (turnId: string, chatId: string, bytes: number) => ({ id: `s${uniq()}`, chatId, turnId, path: 'outputs/s.csv', name: 's.csv', r2Key: `files/${chatId}/s`, nowMs: 1, bytes })

  it('reserveOutput takes the declared bytes with the slot: the last byte fits, one more is refused and changes nothing; other answers are not counted', async () => {
    const chatId = await newChat()
    const turnId = `t_${uniq()}`
    expect(MAX).toBe(209_715_200)
    // Three saved files of 50 MiB (the per-file cap) and one reserved, still pending, at its declared size.
    await give(turnId, chatId, [FILE_CAPS.maxFileBytes, FILE_CAPS.maxFileBytes, FILE_CAPS.maxFileBytes])
    const fit = slotOf(turnId, chatId, FILE_CAPS.maxFileBytes)
    expect(await files.reserveOutput(fit, 50, { max: MAX })).toBe(true)
    expect(await db.prepare('SELECT bytes FROM chat_files WHERE id = ?').bind(fit.id).first<number>('bytes')).toBe(FILE_CAPS.maxFileBytes)
    const over = slotOf(turnId, chatId, 1)
    expect(await files.reserveOutput(over, 50, { max: MAX })).toBe(false)
    expect(await db.prepare('SELECT COUNT(*) AS n FROM chat_files WHERE id = ?').bind(over.id).first<number>('n')).toBe(0)
    // A released reservation gives its bytes back; another answer's files are not counted.
    await files.dropOutput(fit.id)
    expect(await files.reserveOutput(slotOf(turnId, chatId, FILE_CAPS.maxFileBytes), 50, { max: MAX })).toBe(true)
    expect(await files.reserveOutput(slotOf(`t_${uniq()}`, chatId, FILE_CAPS.maxFileBytes), 50, { max: MAX })).toBe(true)
    // Without a total only the slot count holds.
    expect(await files.reserveOutput(slotOf(turnId, chatId, MAX), 50)).toBe(true)
  })

  it('two concurrent PUTs for the last bytes: one is kept; the other is refused 413 before its body is read and before R2 is called', async () => {
    const { grant } = await setup()
    const { puts, files: counted } = countingFiles()
    const h = await harness({ files: counted, bucket: env.FILES, newFileId: () => `f_r_${uniq()}` }, grant)
    // The answer holds all but 6 bytes of its total: two files of 4 bytes can't both fit.
    await give(grant.turnId, grant.chatId, [FILE_CAPS.maxFileBytes, FILE_CAPS.maxFileBytes, FILE_CAPS.maxFileBytes, FILE_CAPS.maxFileBytes - 6])
    const [a, b] = await Promise.all([streamedPut(h, 'outputs/a.csv', 'a,1\n'), streamedPut(h, 'outputs/b.csv', 'b,1\n')])
    const [ra, rb] = await Promise.all([a.response, b.response])
    expect([ra.status, rb.status].sort()).toEqual([201, 413])
    const [winner, loser] = ra.status === 201 ? [a, b] : [b, a]
    expect(await (ra.status === 201 ? rb : ra).json()).toEqual({ error: 'answer_too_large' })
    expect(winner.probe.pulled).toBeGreaterThan(0)
    expect(loser.probe.pulled, "the loser's body was never read").toBe(0)
    expect(puts, 'only the winner reached R2').toHaveLength(1)
    expect(await outputsOf(grant.turnId)).toBe(5)
    expect((await env.FILES.list({ prefix: `files/${grant.chatId}/` })).objects).toHaveLength(1)
  })

  it('the PUT answers 413 answer_too_large when the answer has no room, never opens its body, and keeps no slot', async () => {
    const { grant } = await setup()
    const { puts, files: counted } = countingFiles()
    const h = await harness({ files: counted, bucket: env.FILES, newFileId: () => `f_f_${uniq()}` }, grant)
    await give(grant.turnId, grant.chatId, [FILE_CAPS.maxAnswerBytes])
    const { probe, response } = await streamedPut(h, 'outputs/more.csv', 'a,1\n')
    const res = await response
    expect([res.status, await res.json()]).toEqual([413, { error: 'answer_too_large' }])
    expect(probe.pulled).toBe(0)
    expect(puts).toEqual([])
    expect(await outputsOf(grant.turnId)).toBe(1)
  })

  it('a PUT with no length or one over the per-file cap is refused before a slot is taken or R2 is called', async () => {
    const { grant } = await setup()
    const { puts, files: counted } = countingFiles()
    const h = await harness({ files: counted, bucket: env.FILES, newFileId: () => `f_l_${uniq()}` }, grant)
    const overCap = await handleEgress(egressRequest('/files/outputs/o.csv', { method: 'PUT', body: 'a', headers: { 'x-inhouse-sha256': await sha('a'), 'content-length': String(FILE_CAPS.maxFileBytes + 1) } }), h.deps, NO_CAPTURE)
    expect([overCap.status, await overCap.json()]).toEqual([413, { error: 'too_large' }])
    const noLength = await handleEgress(new Request('http://egress.internal/files/outputs/n.csv', { method: 'PUT', headers: { 'x-inhouse-sha256': await sha('a'), ...Object.fromEntries(egressRequest('/x').headers) } }), h.deps, NO_CAPTURE)
    expect([noLength.status, await noLength.json()]).toEqual([400, { error: 'length_required' }])
    expect(puts).toEqual([])
    expect(await outputsOf(grant.turnId)).toBe(0)
  })
})

describe('a text file stored too big to leak-check whole (S-16: the door now refuses them, so only an old row can be one)', () => {
  it('is not served; the same size as a PDF is (the listing still names it)', async () => {
    const { grant, h } = await setup()
    const big = FILE_CAPS.maxFileBytes
    const row = async (id: string, type: string, path: string) => {
      const key = `files/${grant.chatId}/${id}`
      await env.FILES.put(key, 'tiny', { httpMetadata: { contentType: type } })
      await db.prepare("INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, turn_id, created_at_ms) VALUES (?, ?, 'output', ?, ?, ?, ?, 'h', ?, 'saved', ?, 1)")
        .bind(id, grant.chatId, path, path.slice(8), type, big, key, grant.turnId).run()
    }
    await row(`f_t_${uniq()}`, 'text/csv', 'outputs/huge.csv')
    await row(`f_p_${uniq()}`, 'application/pdf', 'outputs/huge.pdf')
    const text = await handleEgress(egressRequest('/files/outputs/huge.csv', { method: 'GET' }), h.deps, NO_CAPTURE)
    expect([text.status, await text.json()]).toEqual([422, { error: 'too_big_to_check' }])
    const pdf = await handleEgress(egressRequest('/files/outputs/huge.pdf', { method: 'GET' }), h.deps, NO_CAPTURE)
    expect(pdf.status).toBe(200)
    await pdf.body?.cancel()
  })
})

// Review of #916 (H1): a warm runner names the bytes it holds; only a binary file of exactly those bytes skips the read.
// A text file (a CSV whose first sku is GIF800, which looks like a GIF to a runner reading its first bytes) is always
// served, and captured, whatever the runner holds.
describe("a runner's held copy (x-inhouse-sha256 on a GET)", () => {
  it('a binary file with that hash answers 304 with no body; a text file is served and captured; another hash is served', async () => {
    const { grant, h } = await setup()
    const row = async (path: string, type: string, body: string) => {
      const id = `f_h_${uniq()}`
      const key = `files/${grant.chatId}/${id}`
      await env.FILES.put(key, body, { httpMetadata: { contentType: type } })
      await db.prepare("INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, turn_id, created_at_ms) VALUES (?, ?, 'output', ?, ?, ?, ?, ?, ?, 'saved', ?, 1)")
        .bind(id, grant.chatId, path, path.slice(8), type, enc.encode(body).length, await sha(body), key, grant.turnId).run()
    }
    const pdf = '%PDF-1.7\n%held\n'
    const csv = 'GIF800,Mug,orders@kestrel-supply-example.net\n'
    await row('outputs/held.pdf', 'application/pdf', pdf)
    await row('outputs/gif-sku.csv', 'text/csv', csv)
    const captured: string[] = []
    const capture = { captureTaint: async (text: string) => void captured.push(text) }
    const get = async (path: string, held?: string) =>
      handleEgress(egressRequest(`/files/${path}`, { method: 'GET', ...(held ? { headers: { 'x-inhouse-sha256': held } } : {}) }), h.deps, capture)
    const same = await get('outputs/held.pdf', await sha(pdf))
    expect([same.status, await same.text()]).toEqual([304, ''])
    const other = await get('outputs/held.pdf', 'f'.repeat(64))
    expect([other.status, await other.text()]).toEqual([200, pdf])
    const text = await get('outputs/gif-sku.csv', await sha(csv))
    expect([text.status, await text.text()]).toEqual([200, csv])
    expect(captured).toEqual([csv])
  })

  it("the listing names a file's hash only when asked, and only for a file its GET would answer 304 with nothing read or captured, whatever its type", async () => {
    const { grant, h } = await setup()
    const types = [...FILE_CAPS.allowedTypes, ...TOOL_VIDEO_TYPES]
    const shas = new Map<string, string>()
    for (const [i, type] of types.entries()) {
      const [id, path, body] = [`f_h_${uniq()}`, `outputs/f${i}`, `body ${i}`]
      const key = `files/${grant.chatId}/${id}`
      shas.set(path, await sha(body))
      await env.FILES.put(key, body, { httpMetadata: { contentType: type } })
      await db.prepare("INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, turn_id, created_at_ms) VALUES (?, ?, 'output', ?, ?, ?, ?, ?, ?, 'saved', ?, 1)")
        .bind(id, grant.chatId, path, path.slice(8), type, enc.encode(body).length, await sha(body), key, grant.turnId).run()
    }
    let touched = 0
    h.deps.files = { ...files, readBytes: async f => (touched++, files.readBytes(f)) }
    const capture = { captureTaint: async () => void touched++ }
    const list = async (headers?: Record<string, string>) =>
      (await (await handleEgress(egressRequest('/files/', { method: 'GET', ...(headers ? { headers } : {}) }), h.deps, capture)).json<{ files: { path: string; bytes: number; sha256?: string }[] }>()).files
    // A runner that doesn't ask parses the listing strictly: a field it doesn't know would fail its every run.
    for (const f of await list()) expect(Object.keys(f)).toEqual(['path', 'bytes'])
    const named = (await list({ 'x-inhouse-probe': '1' })).filter(f => f.sha256 !== undefined)
    for (const f of named) expect(f.sha256).toBe(shas.get(f.path))
    const unread: string[] = []
    for (const [path, hash] of shas) {
      touched = 0
      const res = await handleEgress(egressRequest(`/files/${path}`, { method: 'GET', headers: { 'x-inhouse-sha256': hash } }), h.deps, capture)
      await res.body?.cancel()
      if (res.status === 304 && touched === 0) unread.push(path)
    }
    const typeOf = (path: string) => types[Number(path.slice('outputs/f'.length))]!
    expect(named.map(f => f.path).sort()).toEqual(unread.sort())
    expect(unread.map(typeOf).sort()).toEqual(['application/pdf', ...FILE_CAPS.allowedTypes.filter(t => t.includes('openxmlformats')), ...TOOL_VIDEO_TYPES].sort())
  })

  it('a stored value that is not a hash is left out of the listing and logged: that file is asked for, the others keep theirs', async () => {
    const { grant, h } = await setup()
    const good = await sha('good')
    const stored: Record<string, string> = { good, empty: '', short: 'abc123', upper: good.toUpperCase(), long: `${good}0` }
    for (const [name, value] of Object.entries(stored)) {
      const id = `f_h_${uniq()}`
      await db.prepare("INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, turn_id, created_at_ms) VALUES (?, ?, 'output', ?, ?, 'application/pdf', 4, ?, ?, 'saved', ?, 1)")
        .bind(id, grant.chatId, `outputs/${name}.pdf`, `${name}.pdf`, value, `files/${grant.chatId}/${id}`, grant.turnId).run()
    }
    const res = await handleEgress(egressRequest('/files/', { method: 'GET', headers: { 'x-inhouse-probe': '1' } }), h.deps, NO_CAPTURE)
    const { files: listed } = await res.json<{ files: { path: string; sha256?: string }[] }>()
    expect(listed.map(f => f.path).sort()).toEqual(Object.keys(stored).map(n => `outputs/${n}.pdf`).sort())
    expect(listed.filter(f => 'sha256' in f)).toEqual([{ path: 'outputs/good.pdf', bytes: 4, sha256: good }])
    expect(h.logs.filter(l => l.event === 'egress_file_hash_malformed')).toHaveLength(4)
  })

  it('an HTML or SVG file is text to the leak check: served and captured even with its own hash, never 304', async () => {
    const { grant, h } = await setup()
    const html = `<!DOCTYPE html>${HTML_STAMP}<p>orders@kestrel-supply-example.net</p>`
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>orders@kestrel-supply-example.net</text></svg>'
    const captured: string[] = []
    for (const [path, type, body] of [['outputs/page.html', 'text/html', html], ['outputs/logo.svg', 'image/svg+xml', svg]] as const) {
      const id = `f_h_${uniq()}`
      const key = `files/${grant.chatId}/${id}`
      await env.FILES.put(key, body, { httpMetadata: { contentType: type } })
      await db.prepare("INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, turn_id, created_at_ms) VALUES (?, ?, 'output', ?, ?, ?, ?, ?, ?, 'saved', ?, 1)")
        .bind(id, grant.chatId, path, path.slice(8), type, enc.encode(body).length, await sha(body), key, grant.turnId).run()
      const res = await handleEgress(egressRequest(`/files/${path}`, { method: 'GET', headers: { 'x-inhouse-sha256': await sha(body) } }), h.deps, { captureTaint: async (text: string) => void captured.push(text) })
      expect([res.status, await res.text()], path).toEqual([200, body])
    }
    expect(captured).toEqual([html, svg])
  })
})

describe('a probe GET (a warm runner over its budget, #916)', () => {
  const stored = async (grant: { chatId: string; turnId: string }, path: string, type: string, body: string) => {
    const id = `f_p_${uniq()}`
    const key = `files/${grant.chatId}/${id}`
    await env.FILES.put(key, body, { httpMetadata: { contentType: type } })
    await db.prepare("INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, turn_id, created_at_ms) VALUES (?, ?, 'output', ?, ?, ?, ?, ?, ?, 'saved', ?, 1)")
      .bind(id, grant.chatId, path, path.slice(8), type, enc.encode(body).length, await sha(body), key, grant.turnId).run()
    return sha(body)
  }
  it('a text file is answered 204 with no body, read from R2 for nothing and captured for nothing, whatever hash comes with it', async () => {
    const { grant, h } = await setup()
    const hash = await stored(grant, 'outputs/t.csv', 'text/csv', 'a,1\n')
    let captured = 0
    let reads = 0
    h.deps.files = { ...files, readBytes: async f => (reads++, files.readBytes(f)) }
    for (const headers of [{ 'x-inhouse-sha256': hash }, { 'x-inhouse-sha256': 'f'.repeat(64) }]) {
      const res = await handleEgress(egressRequest('/files/outputs/t.csv', { method: 'GET', headers: { ...headers, 'x-inhouse-probe': '1' } }), h.deps, { captureTaint: async () => void captured++ })
      expect([res.status, await res.text()]).toEqual([204, ''])
    }
    expect([captured, reads]).toEqual([0, 0])
  })
  it('a binary file of the held bytes is still 304; one that differs is 204; no probe header serves the body as before', async () => {
    const { grant, h } = await setup()
    const hash = await stored(grant, 'outputs/a.pdf', 'application/pdf', '%PDF-1.7\n%x\n')
    const get = (headers: Record<string, string>) => handleEgress(egressRequest('/files/outputs/a.pdf', { method: 'GET', headers }), h.deps, NO_CAPTURE)
    expect((await get({ 'x-inhouse-sha256': hash, 'x-inhouse-probe': '1' })).status).toBe(304)
    expect((await get({ 'x-inhouse-sha256': 'f'.repeat(64), 'x-inhouse-probe': '1' })).status).toBe(204)
    expect((await get({ 'x-inhouse-sha256': 'f'.repeat(64) })).status).toBe(200)
  })
})

// An image is kept by its signature, so text in its metadata is captured as a text file's body is.
describe("an image's metadata (#913)", () => {
  const SECRET = 'orders@kestrel-supply-example.net'
  const hex = async (b: Uint8Array<ArrayBuffer>) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', b))].map(x => x.toString(16).padStart(2, '0')).join('')
  const stored = async (grant: { chatId: string; turnId: string }, path: string, type: string, body: Uint8Array<ArrayBuffer>) => {
    const id = `f_i_${uniq()}`
    const key = `files/${grant.chatId}/${id}`
    await env.FILES.put(key, body, { httpMetadata: { contentType: type } })
    await db.prepare("INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, turn_id, created_at_ms) VALUES (?, ?, 'output', ?, ?, ?, ?, ?, ?, 'saved', ?, 1)")
      .bind(id, grant.chatId, path, path.slice(8), type, body.length, await hex(body), key, grant.turnId).run()
    return hex(body)
  }
  const reading = async () => {
    const { grant, h } = await setup()
    const captured: { text: string; contentType: string }[] = []
    let reads = 0
    h.deps.files = { ...files, readBytes: async f => (reads++, files.readBytes(f)) }
    const get = (path: string, headers: Record<string, string> = {}) =>
      handleEgress(egressRequest(`/files/${path}`, { method: 'GET', headers }), h.deps, {
        captureTaint: async (text: string, source) => void captured.push({ text, contentType: source.route === 'files' ? source.contentType : '' }),
      })
    return { grant, h, get, captured, reads: () => reads }
  }

  it('a PNG text chunk and a GIF comment are captured before the image is served, as the file\'s own type', async () => {
    const r = await reading()
    const p = await png([tEXt('Comment', SECRET)])
    const g = gif([gifComment(SECRET)])
    await stored(r.grant, 'outputs/a.png', 'image/png', p)
    await stored(r.grant, 'outputs/a.gif', 'image/gif', g)
    for (const [path, type, body] of [['outputs/a.png', 'image/png', p], ['outputs/a.gif', 'image/gif', g]] as const) {
      const res = await r.get(path)
      expect(res.status).toBe(200)
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(body)
      expect(r.captured.at(-1)?.contentType).toBe(type)
      expect(r.captured.at(-1)?.text).toContain(SECRET)
    }
  })

  it('text in a region that is only scanned (a JPEG scan behind a 6-byte wrapper) is captured too, then served', async () => {
    const r = await reading()
    const body = new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2, ...utf8Bytes(` ${SECRET} `), 0xff, 0xd9])
    await stored(r.grant, 'outputs/wrapped.jpg', 'image/jpeg', body)
    const res = await r.get('outputs/wrapped.jpg')
    expect(res.status).toBe(200)
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(body)
    expect(r.captured.at(-1)?.text).toContain(SECRET)
  })

  it("the runner's own copy is captured, then answered 304; a probe for another copy reads nothing (204)", async () => {
    const r = await reading()
    const hash = await stored(r.grant, 'outputs/held.png', 'image/png', await png([await zTXt('Comment', utf8Bytes(SECRET))]))
    const same = await r.get('outputs/held.png', { 'x-inhouse-sha256': hash, 'x-inhouse-probe': '1' })
    expect([same.status, await same.text()]).toEqual([304, ''])
    expect(r.captured.map(c => c.text.includes(SECRET))).toEqual([true])
    const other = await r.get('outputs/held.png', { 'x-inhouse-sha256': 'f'.repeat(64), 'x-inhouse-probe': '1' })
    expect([other.status, await other.text()]).toEqual([204, ''])
    expect([r.captured.length, r.reads()]).toEqual([1, 1])
  })

  it('an image whose metadata is over the cap, or that is not well formed, is not served: 422 too_big_to_check, nothing captured', async () => {
    const r = await reading()
    await stored(r.grant, 'outputs/bomb.png', 'image/png', await png([await zTXt('Comment', new Uint8Array(8 * 1_048_576))]))
    await stored(r.grant, 'outputs/cut.png', 'image/png', (await png([tEXt('Comment', SECRET)])).slice(0, -12))
    await stored(r.grant, 'outputs/fake.jpg', 'image/jpeg', new Uint8Array([0xff, 0xd8, 0xff, ...utf8Bytes(` ${SECRET}`)]))
    for (const path of ['outputs/bomb.png', 'outputs/cut.png', 'outputs/fake.jpg']) {
      const res = await r.get(path)
      expect([res.status, await res.json()], path).toEqual([422, { error: 'too_big_to_check' }])
    }
    expect(r.captured).toEqual([])
    expect(r.h.logs.filter(l => l.event === 'egress_taint_capture_refused').map(l => l.image)).toEqual(['cap', 'malformed', 'malformed'])
  })

  it('a capture that fails refuses the image (fail closed)', async () => {
    const { grant, h } = await setup()
    await stored(grant, 'outputs/a.png', 'image/png', await png([tEXt('Comment', SECRET)]))
    const res = await handleEgress(egressRequest('/files/outputs/a.png', { method: 'GET' }), h.deps, { captureTaint: async () => { throw new Error('d1 down') } })
    expect([res.status, await res.json()]).toEqual([500, { error: 'internal' }])
  })
})

describe('scope on the real run tokens, files too (failure 3, acceptance 6)', () => {
  it("chat A's token never reads, lists or writes chat B's files", async () => {
    await runInDurableObject(env.BRAND_AGENT.getByName('w3-files-scope'), async (_i, state) => {
      const now = 1_800_000_000_000
      const tokens = createRunTokens(state.storage.sql, () => now)
      const chatA = await newChat()
      const chatB = await newChat()
      const base = { runId: 'r_f', model: 'claude-sonnet-5-6', sideModel: 'claude-haiku-5-5', sessionId: GRANT.sessionId }
      const tokenA = await tokens.mint({ ...base, turnId: 't_fa', chatId: chatA, memberId: 'm_a' }, now)
      const tokenB = await tokens.mint({ ...base, turnId: 't_fb', chatId: chatB, memberId: 'm_b' }, now)
      const h = await harness({ files, bucket: env.FILES, rpc: new FakeEgressRpc(tokens, () => now), newFileId: () => `f_s_${uniq()}` })
      const marker = 'secret,of-b\n'
      expect((await handleEgress(egressRequest('/files/outputs/b.csv', { method: 'PUT', body: marker, token: tokenB, headers: { 'x-inhouse-sha256': await sha(marker) } }), h.deps, NO_CAPTURE)).status).toBe(201)
      await files.confirm(chatB, 't_fb', 'outputs/b.csv', await sha(marker), now)
      const rowsB = async () => (await db.prepare('SELECT * FROM chat_files WHERE chat_id = ? ORDER BY id').bind(chatB).all()).results
      const before = await rowsB()
      const op = fc.record({
        method: fc.constantFrom('GET', 'PUT'),
        path: fc.constantFrom('/files/', '/files/outputs/b.csv', `/files/${encodeURIComponent(`../${chatB}`)}/outputs/b.csv`, '/files/outputs/new.csv'),
        headers: fc.dictionary(fc.constantFrom('x-chat-id', 'x-inhouse-chat'), fc.constant(chatB)),
      })
      await fc.assert(fc.asyncProperty(fc.array(op, { maxLength: 6 }), async ops => {
        for (const o of ops) {
          const body = o.method === 'PUT' ? 'from,a\n' : undefined
          const headers = o.method === 'PUT' ? { ...o.headers, 'x-inhouse-sha256': await sha('from,a\n') } : o.headers
          const res = await handleEgress(egressRequest(o.path, { method: o.method, body, headers, token: tokenA }), h.deps, NO_CAPTURE)
          expect(await res.text()).not.toContain('of-b')
        }
        expect(await rowsB()).toEqual(before)
      }), { numRuns: 25 })
    })
  })
})
