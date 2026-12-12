// A turn's start says `noFiles` when the chat holds no file, so the runner skips listing them. The answer is read from
// the files table the run's list reads (the real D1 store here), at each placement. Ways it could fail, written first:
// - a chat with a file is told it has none: one saved by the turn before, whose confirm hasn't landed when the next
//   turn starts (the confirm is drained after that turn ended), an upload, or one added while the turn waited in the
//   placement queue (a stale answer from the first try);
// - another chat's files count for this one;
// - a read that fails gives "none" (the turn's files never come in) or fails the turn (it only costs the list);
// - `noFiles` is stored in `start_json`, so a later placement reuses an old answer.
import { env } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vitest'
import { fileStore } from '../../files-io/store.ts'
import { MEMBER, d1Chat, ev, fullAnswer, inAgent, settle, type Harness } from '../../testing/brand-agent/core-harness.ts'

const files = fileStore({ db: env.DB, bucket: env.FILES })
let n = 0
const newChat = async () => {
  const id = `c-nofiles-${++n}-${Math.random().toString(36).slice(2, 8)}`
  await d1Chat(id, MEMBER)
  return id
}
/** The harness's file ledger answers from the real files table. */
const realHolds = (h: Harness) => {
  h.files.holdsAny = chatId => files.holdsAny(chatId)
}
const starts = (h: Harness) => h.pool.calls.filter(c => c.method === 'place').map(c => c.args[0] as Record<string, unknown>)
const ok = <T>(r: T) => {
  if (typeof r !== 'object' || r === null || !('turnId' in r)) throw new Error(JSON.stringify(r))
  return r as T & { turnId: string; runId: string }
}
const body = (text: string) => {
  const b = new TextEncoder().encode(text)
  return new Request('https://files.test/', { method: 'POST', body: b, headers: { 'content-length': String(b.length) } })
}

describe("a turn's start and the chat's files", () => {
  it('none: noFiles; a file the turn before saved (its confirm still to come): not; another chat is not this one', () => inAgent(async h => {
    realHolds(h)
    const chat = await newChat()
    const a = ok(await h.submit(chat, 'key-nf001'))
    await settle()
    expect(starts(h)[0]).toMatchObject({ runId: a.turnId, noFiles: true })

    // The turn saves a file: the files route's PUT left it pending; its confirm is drained after the turn ends.
    const id = `f_nf_${n}`
    expect(await files.reserveOutput({ id, chatId: chat, turnId: a.turnId, path: 'outputs/a.csv', name: 'a.csv', r2Key: `files/${chat}/${id}`, nowMs: 1 }, 20)).toBe(true)
    expect(await files.completeOutput(id, { contentType: 'text/csv', bytes: 4, sha256: 'a'.repeat(64) })).toBe(true)
    expect(await files.listCurrent(chat)).toEqual([])
    const b = ok(await h.submit(chat, 'key-nf002'))
    h.push(a.turnId, ev.started(), ev.fileSaved('outputs/a.csv', 'a'.repeat(64)), ...fullAnswer('one', 2).slice(1))
    await settle()
    expect(starts(h)[1]).toMatchObject({ runId: b.turnId })
    expect(starts(h)[1]).not.toHaveProperty('noFiles')

    // Saved now: the list has it, and the next start is still told to list.
    expect(await files.confirm(chat, a.turnId, 'outputs/a.csv', 'a'.repeat(64), 2)).toMatchObject({ id })
    expect((await files.listCurrent(chat)).map(f => f.id)).toEqual([id])
    h.push(b.turnId, ...fullAnswer('two', 4))
    const c = ok(await h.submit(chat, 'key-nf003'))
    await settle()
    expect(starts(h)[2]).toMatchObject({ runId: c.turnId })
    expect(starts(h)[2]).not.toHaveProperty('noFiles')

    // Another chat with none of its own.
    const d = ok(await h.submit(await newChat(), 'key-nf004'))
    await settle()
    expect(starts(h)[3]).toMatchObject({ runId: d.turnId, noFiles: true })
    for (const r of h.sql.exec<{ start_json: string }>('SELECT start_json FROM turns').toArray()) expect(r.start_json).not.toContain('noFiles')
  }))

  it('an upload while the turn waited in the placement queue: the retry reads again and lists', () => inAgent(async h => {
    realHolds(h)
    const chat = await newChat()
    h.pool.placeAnswer = { queued: true }
    const a = ok(await h.submit(chat, 'key-nf005'))
    await settle()
    expect(starts(h)[0]).toMatchObject({ noFiles: true })
    const up = await files.saveInput({ chatId: chat, name: 'brief.md', request: body('# brief'), createdBy: MEMBER, nowMs: 3 })
    expect(up).toHaveProperty('id')
    h.pool.placeAnswer = { admitted: 'runner-0' }
    await h.core.retryPlacement(a.turnId)
    expect(starts(h)).toHaveLength(2)
    expect(starts(h)[1]).not.toHaveProperty('noFiles')
  }))

  it('a read that fails: no noFiles (the runner lists, as always), the turn still placed, the failure logged', () => inAgent(async h => {
    h.files.holdsAny = async () => { throw new Error('D1 down') }
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const a = ok(await h.submit(await newChat(), 'key-nf006'))
      await settle()
      expect(starts(h)[0]).toMatchObject({ runId: a.turnId })
      expect(starts(h)[0]).not.toHaveProperty('noFiles')
      expect(error).toHaveBeenCalledWith({ event: 'turn_files_held_unread', turnId: a.turnId, error: 'Error' })
    } finally {
      error.mockRestore()
    }
  }))
})
