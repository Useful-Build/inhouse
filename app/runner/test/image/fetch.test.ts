// The pinned download of the Dockerfile's libreoffice stage (image/libreoffice/fetch.mjs). Ways it could fail, written first:
//  1. bytes other than the pinned ones are kept (a wrong answer's file is left for the unpack to read);
//  2. a file that has really changed gets through on a later try, or its failure reads like a network fault;
//  3. a wrong answer that lasts a moment still fails the build;
//  4. a failed try says nothing about what the host sent;
//  5. a host that goes quiet holds one try until the build's own time limit, and the other tries are never made.
//  6. a download cut off while a chunk is still being written ends the script, and the other tries are never made.
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createWriteStream, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PAUSES_MS, drop, fetchPinned } from '../../image/libreoffice/fetch.mjs'

const URL_ = 'https://example.test/file.tgz'
const GOOD = Buffer.from('the pinned bytes, '.repeat(5000))
const PIN = createHash('sha256').update(GOOD).digest('hex')
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')

type Answer = Response | Error
/** A host that gives `answers` in order, and the last one from then on. */
function host(...answers: (() => Answer)[]) {
  let asked = 0
  const fetcher = async (): Promise<Response> => {
    const a = answers[Math.min(asked++, answers.length - 1)]!()
    if (a instanceof Error) throw a
    return a
  }
  return { fetcher, asked: () => asked }
}
const good = () => new Response(GOOD, { status: 200, headers: { 'content-type': 'application/octet-stream' } })
const page = (text: string, status = 200) => () => new Response(text, { status, headers: { 'content-type': 'text/html; charset=utf-8' } })

let dir: string
let out: string
let logged: string[]
let waited: number[]
const run = (h: ReturnType<typeof host>) => fetchPinned({ url: URL_, sha256: PIN, out }, { fetcher: h.fetcher, wait: async (ms: number) => { waited.push(ms) }, log: (l: string) => logged.push(l) })

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'fetch-pinned-'))
  out = path.join(dir, 'file.tgz')
  logged = []
  waited = []
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('the pinned download', () => {
  it('keeps the pinned bytes from a first good answer, with no wait and nothing logged', async () => {
    const h = host(good)
    expect(await run(h)).toEqual([])
    expect(readFileSync(out).equals(GOOD)).toBe(true)
    expect([h.asked(), waited, logged]).toEqual([1, [], []])
  })

  it('asks again after a wrong answer that lasts a moment, and says what the host sent (failures 3 and 4)', async () => {
    const h = host(page('<html>Sorry,\n  try again</html>'), good)
    const failed = await run(h)
    expect(readFileSync(out).equals(GOOD)).toBe(true)
    expect(failed).toHaveLength(1)
    expect([h.asked(), waited]).toEqual([2, [PAUSES_MS[0]]])
    expect(logged).toEqual([
      `fetch: try 1 of 3 did not give the pinned file: status 200, text/html; charset=utf-8, 31 bytes, sha256 ${sha('<html>Sorry,\n  try again</html>')}, starting "<html>Sorry, try again</html>"`,
      `fetch: try 2 of 3 gave the pinned file (${GOOD.length} bytes)`,
    ])
  })

  it('a download cut off part way is a failed try too, and the next one starts the file again', async () => {
    const cut = () => new Response(new ReadableStream({
      start(c) { c.enqueue(GOOD.subarray(0, 1000)); c.error(new Error('socket closed')) },
    }), { status: 200 })
    const h = host(() => new Error('getaddrinfo ENOTFOUND'), cut, good)
    await run(h)
    expect(readFileSync(out).equals(GOOD)).toBe(true)
    expect(waited).toEqual([...PAUSES_MS])
    expect(logged.slice(0, 2)).toEqual([
      'fetch: try 1 of 3 did not give the pinned file: the download failed (getaddrinfo ENOTFOUND)',
      'fetch: try 2 of 3 did not give the pinned file: the download failed (socket closed)',
    ])
  })

  it("a try's file dropped with a chunk still being written closes without an error of its own (failure 6)", async () => {
    // As a real download is cut: the file is open and holds chunks it hasn't written. A fake host can't hold a write
    // open, so the file is put there by hand. Without the drop, the file's error for those chunks ends the process.
    const file = createWriteStream(out)
    await once(file, 'open')
    file.write(GOOD.subarray(0, 8000))
    file.write(GOOD.subarray(0, 8000))
    await drop(file)
    expect(file.closed).toBe(true)
  })

  it('a file that has changed fails after the last try, says the file changed, and leaves nothing behind (failures 1 and 2)', async () => {
    const other = Buffer.from('other bytes of the same length'.repeat(3000))
    const h = host(() => new Response(other, { status: 200, headers: { 'content-type': 'application/gzip' } }))
    await expect(run(h)).rejects.toThrow(`fetch: every try gave the same other bytes (sha256 ${sha(other)}, wanted ${PIN}): the file at ${URL_} has changed. Check the release before touching the pin.`)
    expect(h.asked()).toBe(3)
    expect(existsSync(out)).toBe(false)
    expect(logged).toHaveLength(3)
    expect(logged[2]).toBe(`fetch: try 3 of 3 did not give the pinned file: status 200, application/gzip, ${other.length} bytes, sha256 ${sha(other)}`)
  })

  it('the same error page on every try is the host refusing, not a changed file', async () => {
    for (const status of [404, 503]) {
      const h = host(page('<html>No such file</html>', status))
      await expect(run(h), String(status)).rejects.toThrow(`fetch: every try was answered with status ${status}, not the file (wanted sha256 ${PIN}): the host refuses the download or the file is gone, the pin is not at fault: ${URL_}`)
      expect(existsSync(out)).toBe(false)
    }
  })

  it('a host that goes quiet ends the try at its limit, before or after the answer starts, and the next try is made (failure 5)', async () => {
    let asked = 0
    const fetcher = async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
      asked++
      // No answer at all: as fetch does, this ends only when its signal does.
      if (asked === 1) return new Promise((_, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason)))
      // An answer that starts and then sends nothing more.
      if (asked === 2) return new Response(new ReadableStream({ start(c) { c.enqueue(GOOD.subarray(0, 1000)) } }), { status: 200 })
      return good()
    }
    await fetchPinned({ url: URL_, sha256: PIN, out }, { fetcher, limitMs: 40, wait: async () => {}, log: (l: string) => logged.push(l) })
    expect(readFileSync(out).equals(GOOD)).toBe(true)
    expect(logged).toEqual([
      'fetch: try 1 of 3 did not give the pinned file: the download failed (not done after 0.04 s)',
      'fetch: try 2 of 3 did not give the pinned file: the download failed (not done after 0.04 s)',
      `fetch: try 3 of 3 gave the pinned file (${GOOD.length} bytes)`,
    ])
  })

  it('tries that differ fail as a failing download, not as a changed file', async () => {
    const h = host(page('one'), () => new Error('reset'), page('two', 503))
    await expect(run(h)).rejects.toThrow(`fetch: no try gave the pinned file (wanted sha256 ${PIN}) and the tries differed, so the download is failing, not the file: ${URL_}`)
    expect(existsSync(out)).toBe(false)
  })

  it('refuses a pin that is not a sha256 before asking the host', async () => {
    const h = host(good)
    await expect(fetchPinned({ url: URL_, sha256: PIN.toUpperCase(), out }, { fetcher: h.fetcher })).rejects.toThrow('the pin must be a sha256 in lowercase hex')
    expect(h.asked()).toBe(0)
  })
})
