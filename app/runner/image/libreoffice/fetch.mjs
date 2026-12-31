#!/usr/bin/env node
// Downloads one file pinned by its sha256, for the Dockerfile's libreoffice stage: node fetch.mjs <url> <sha256> <out>.
//
// Only the pinned bytes are ever kept: every try is hashed as it is written, and a file with another hash is deleted.
// What this adds to a plain pinned download is a second and a third try. A release asset's host now and then answers
// with something else for a moment (the merge queue lost an image build to one such answer, 150 ms into the build),
// and a build that stops there throws its PR out of the queue for nothing the PR did. A file that has really changed
// gives the same other bytes on every try, and the build still fails, saying so.
//
// Each try that fails is printed with what came back (status, type, size, hash, and the start of a text answer), so the
// build's log says what the host sent. This file never reaches the image: the stage that runs it is not copied.
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createWriteStream } from 'node:fs'
import { rm } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { finished } from 'node:stream/promises'
import { setTimeout as pause } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

/** The waits before the second and the third try. */
export const PAUSES_MS = [3000, 15000]
/**
 * How long one try may take, answer and bytes together. Without it a host that goes quiet holds the try for as long as
 * fetch waits (minutes), and the build's own time limit ends it before the next try is made. The file comes in seconds.
 */
export const TRY_MS = 120_000
const SHA256 = /^[0-9a-f]{64}$/
/** How much of a text answer a failed try prints. */
const SHOWN_BYTES = 300

/**
 * What one try gave: an answer (its status, type, size and hash, and the start of a text one), or the fault that cut it off.
 * @typedef {{ status?: number, type?: string, bytes?: number, sha256?: string, text?: string, error?: string }} Try
 */

/**
 * One download into `out`: what came back, hashed as written. A text answer's first bytes are kept for the log.
 * @param {string} url
 * @param {string} out
 * @param {typeof fetch} [fetcher]
 * @param {number} [limitMs]
 * @returns {Promise<Try>}
 */
export async function fetchOnce(url, out, fetcher = fetch, limitMs = TRY_MS) {
  const signal = AbortSignal.timeout(limitMs)
  const res = await fetcher(url, { redirect: 'follow', signal })
  const type = res.headers.get('content-type') ?? ''
  const hash = createHash('sha256')
  let bytes = 0
  /** @type {Buffer[]} */
  const start = []
  const file = createWriteStream(out)
  try {
    for await (const chunk of res.body ? Readable.fromWeb(res.body, { signal }) : []) {
      hash.update(chunk)
      if (bytes < SHOWN_BYTES) start.push(chunk.subarray(0, SHOWN_BYTES - bytes))
      bytes += chunk.length
      if (!file.write(chunk)) await once(file, 'drain')
    }
    file.end()
    await finished(file)
  } catch (e) {
    // A download cut off part way: the next try opens the file again.
    await drop(file)
    throw e
  }
  const text = /^text\/|json|xml/.test(type) ? Buffer.concat(start).toString('utf8').replace(/\s+/g, ' ').trim() : ''
  return { status: res.status, type, bytes, sha256: hash.digest('hex'), text }
}

/**
 * Closes a try's file part way. A file destroyed with a chunk still being written fails with an error of its own for
 * the chunks behind it. That one is dropped: the try has failed already and its fault is the one to report, and left
 * unheard it ended the script before the next try. Returns once the file is closed, so deleting it comes after.
 * @param {import('node:fs').WriteStream} file
 */
export async function drop(file) {
  file.on('error', () => {})
  file.destroy()
  if (!file.closed) await new Promise(closed => file.once('close', closed))
}

/** @param {Try} t */
const say = t => t.error !== undefined
  ? `the download failed (${t.error})`
  : `status ${t.status}, ${t.type || 'no content type'}, ${t.bytes} bytes, sha256 ${t.sha256}${t.text ? `, starting ${JSON.stringify(t.text)}` : ''}`

/**
 * Downloads `url` into `out` and returns once its bytes have the pinned hash; throws after the last try, with `out`
 * deleted. The failed tries are returned (and logged), so a caller can tell a first-try download from a later one.
 * @param {{ url: string, sha256: string, out: string }} file
 * @param {{ fetcher?: typeof fetch, pauses?: number[], limitMs?: number, wait?: (ms: number) => Promise<unknown>, log?: (line: string) => void }} [how]
 * @returns {Promise<Try[]>}
 */
export async function fetchPinned({ url, sha256, out }, { fetcher = fetch, pauses = PAUSES_MS, limitMs = TRY_MS, wait = pause, log = console.error } = {}) {
  if (!SHA256.test(sha256)) throw new Error(`fetch: the pin must be a sha256 in lowercase hex; got ${JSON.stringify(sha256)}`)
  /** @type {Try[]} */
  const failed = []
  const tries = pauses.length + 1
  for (let n = 1; n <= tries; n++) {
    if (n > 1) await wait(pauses[n - 2] ?? 0)
    /** @type {Try} */
    let got
    try {
      got = await fetchOnce(url, out, fetcher, limitMs)
    } catch (e) {
      // fetch's own TypeError says only "fetch failed"; the fault is its cause.
      const fault = e instanceof Error && e.cause instanceof Error ? e.cause : e
      got = { error: fault instanceof Error && fault.name === 'TimeoutError' ? `not done after ${limitMs / 1000} s` : fault instanceof Error ? fault.message : String(fault) }
    }
    if (got.sha256 === sha256) {
      if (failed.length > 0) log(`fetch: try ${n} of ${tries} gave the pinned file (${got.bytes} bytes)`)
      return failed
    }
    await rm(out, { force: true })
    failed.push(got)
    log(`fetch: try ${n} of ${tries} did not give the pinned file: ${say(got)}`)
  }
  const first = failed[0]
  const same = first?.sha256 !== undefined && failed.every(t => t.sha256 === first.sha256 && t.status === first.status)
  // Only a file the host served is a changed file: an error page that stays the same (a 404, a 503) is the host's answer.
  throw new Error(same && first.status === 200
    ? `fetch: every try gave the same other bytes (sha256 ${first.sha256}, wanted ${sha256}): the file at ${url} has changed. Check the release before touching the pin.`
    : same
      ? `fetch: every try was answered with status ${first.status}, not the file (wanted sha256 ${sha256}): the host refuses the download or the file is gone, the pin is not at fault: ${url}`
      : `fetch: no try gave the pinned file (wanted sha256 ${sha256}) and the tries differed, so the download is failing, not the file: ${url}`)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [url, sha256, out] = process.argv.slice(2)
  if (!url || !sha256 || !out || process.argv.length !== 5) throw new Error('usage: node fetch.mjs <url> <sha256> <out>')
  await fetchPinned({ url, sha256, out })
}
