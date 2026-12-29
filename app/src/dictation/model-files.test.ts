// The model's download. Ways it can fail, written down first:
//  1. a resumed download repeats or skips bytes, wherever and however often it was cut;
//  2. a file that isn't the one on the list is kept, or marked as checked;
//  3. a page that isn't the file (an expired sign-in, a 503) is written into it;
//  4. a full disk reads as a broken server, or loses what had arrived;
//  5. the progress goes past the total, or a finished model is fetched again.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import type { ModelFile } from '../../shared/dictation/model'
import { bytesHere, download, DownloadStopped, filesReady, type Folder } from './model-files'

const hashOf = async (bytes: Uint8Array<ArrayBuffer>) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('')
const content = (seed: number, size: number) => Uint8Array.from({ length: size }, (_, i) => (i * 31 + seed * 17) % 251)

async function model(sizes: readonly number[]) {
  const contents: Record<string, Uint8Array<ArrayBuffer>> = {}
  const files: Record<string, ModelFile> = {}
  for (const [i, size] of sizes.entries()) {
    contents[`f${i}`] = content(i, size)
    files[`f${i}`] = { source: '', bytes: size, sha256: await hashOf(contents[`f${i}`]!) }
  }
  return { contents, files, total: sizes.reduce((a, b) => a + b, 0) }
}

/** A folder in memory that holds at most `room` bytes. */
function memory(room = Infinity) {
  const kept = new Map<string, number[]>()
  const folder: Folder = {
    size: async name => kept.get(name)?.length ?? 0,
    async open(name) {
      const file = kept.get(name) ?? []
      kept.set(name, file)
      return {
        write(bytes, at) {
          const used = [...kept.values()].reduce((sum, f) => sum + f.length, 0)
          if (used + bytes.length > room) throw new DOMException('full', 'QuotaExceededError')
          for (const [i, b] of bytes.entries()) file[at + i] = b
        },
        truncate: size => { file.length = Math.min(file.length, size) },
        close: () => {},
      }
    },
    read: async name => new Blob([Uint8Array.from(kept.get(name) ?? [])]),
    remove: async name => { kept.delete(name) },
  }
  return { folder, kept }
}

/** A server with ranges, whose connection drops after each number of bytes in `cuts` (then holds). */
function server(contents: Record<string, Uint8Array<ArrayBuffer>>, cuts: number[] = []) {
  const asked: { name: string; from: number }[] = []
  const answer = (async (path: string, init?: RequestInit) => {
    const all = contents[path]!
    const range = new Headers(init?.headers).get('Range')
    const from = range ? Number(/^bytes=(\d+)-$/.exec(range)![1]) : 0
    asked.push({ name: path, from })
    const rest = all.subarray(from)
    const cut = cuts.shift()
    const upTo = cut === undefined ? rest.length : Math.min(cut, rest.length)
    let sent = 0
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        if (sent < upTo) c.enqueue(rest.slice(sent, sent = Math.min(sent + 7, upTo)))
        else if (cut !== undefined) c.error(new TypeError('connection lost'))
        else c.close()
      },
    }, { highWaterMark: 0 })
    return new Response(body, { status: range ? 206 : 200, headers: { 'Content-Length': String(rest.length) } })
  }) as typeof fetch
  return { answer, asked }
}

const run = (files: Record<string, ModelFile>, folder: Folder, answer: typeof fetch, onBytes: (n: number) => void = () => {}) =>
  download({ files, folder, pathOf: name => name, fetch: answer, signal: new AbortController().signal, onBytes })

describe('the model download', () => {
  test.prop([fc.array(fc.integer({ min: 1, max: 120 }), { minLength: 1, maxLength: 3 }), fc.array(fc.integer({ min: 0, max: 80 }), { maxLength: 6 })])('ends with exactly the listed files, however often the connection drops, and its progress never goes back or past the end', async (sizes, cuts) => {
    const m = await model(sizes)
    const { folder, kept } = memory()
    const s = server(m.contents, [...cuts])
    const seen: number[] = []
    for (let tries = 0; ; tries++) {
      expect(tries).toBeLessThanOrEqual(cuts.length)
      try { await run(m.files, folder, s.answer, n => seen.push(n)); break } catch (e) { expect(e).toBeInstanceOf(TypeError) }
    }
    for (const [name, bytes] of Object.entries(m.contents)) expect(Uint8Array.from(kept.get(name)!)).toEqual(bytes)
    expect(await filesReady(m.files, folder)).toBe(true)
    expect(seen).toEqual([...seen].sort((a, b) => a - b))
    expect(seen.at(-1)).toBe(m.total)
  })

  it('carries on from the byte it stopped at', async () => {
    const m = await model([70])
    const { folder } = memory()
    const s = server(m.contents, [35])
    await expect(run(m.files, folder, s.answer)).rejects.toThrow('connection lost')
    expect(await bytesHere(m.files, folder)).toBe(35)
    await run(m.files, folder, s.answer)
    expect(s.asked.map(a => a.from)).toEqual([0, 35])
  })

  it('starts the file again when the server answers a resume with the whole file', async () => {
    const m = await model([70])
    const { folder, kept } = memory()
    await expect(run(m.files, folder, server(m.contents, [35]).answer)).rejects.toThrow()
    await run(m.files, folder, (async () => new Response(m.contents.f0, { headers: { 'Content-Length': '70' } })) as typeof fetch)
    expect(Uint8Array.from(kept.get('f0')!)).toEqual(m.contents.f0)
  })

  it('drops a file that is not the listed one, and fetches it whole the next time', async () => {
    const m = await model([50])
    const { folder } = memory()
    const wrong = server({ f0: content(9, 50) })
    await expect(run(m.files, folder, wrong.answer)).rejects.toMatchObject({ reason: 'server' })
    expect(await bytesHere(m.files, folder)).toBe(0)
    expect(await filesReady(m.files, folder)).toBe(false)
    const right = server(m.contents)
    await run(m.files, folder, right.answer)
    expect(right.asked).toEqual([{ name: 'f0', from: 0 }])
  })

  it.each([[200, 'a sign-in page'], [503, 'unavailable'], [404, 'not found']])('writes nothing of a %i that is not the file', async (status, body) => {
    const m = await model([50])
    const { folder } = memory()
    const answer = (async () => new Response(body, { status, headers: { 'Content-Length': String(body.length) } })) as typeof fetch
    await expect(run(m.files, folder, answer)).rejects.toBeInstanceOf(DownloadStopped)
    expect(await bytesHere(m.files, folder)).toBe(0)
  })

  it('says the disk is full, and keeps what arrived', async () => {
    const m = await model([70])
    const { folder } = memory(40)
    await expect(run(m.files, folder, server(m.contents).answer)).rejects.toMatchObject({ reason: 'space' })
    expect(await bytesHere(m.files, folder)).toBe(35)
  })

  it('fetches nothing when the model is already here', async () => {
    const m = await model([20, 30])
    const { folder } = memory()
    await run(m.files, folder, server(m.contents).answer)
    const again = server(m.contents)
    await run(m.files, folder, again.answer)
    expect(again.asked).toEqual([])
  })
})
