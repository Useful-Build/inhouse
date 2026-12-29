// The speech model's files on this computer: downloaded once, kept in the browser's own file storage (OPFS), checked
// against the list in the repo before anything reads them. Runs in dictation's worker, where a file can be written in
// place, so whatever arrived is still there after a crash, a closed tab or a lost connection.
import type { ModelFile } from '../../shared/dictation/model.ts'

/** The part of OPFS this needs (a fake one in the tests). */
export interface Folder {
  /** How many bytes of it are here: 0 when there's no such file. */
  size(name: string): Promise<number>
  open(name: string): Promise<{ write(bytes: Uint8Array, at: number): void; truncate(size: number): void; close(): void }>
  read(name: string): Promise<Blob>
  remove(name: string): Promise<void>
}

/** Why a download stopped. `space`: the computer is full. `server`: anything else but a lost connection or a cancel. */
export class DownloadStopped extends Error {
  reason: 'space' | 'server'
  constructor(reason: 'space' | 'server', cause?: unknown) {
    super(`The dictation download stopped: ${reason}.`, { cause })
    this.reason = reason
  }
}

export interface Download {
  files: Readonly<Record<string, ModelFile>>
  folder: Folder
  pathOf: (name: string) => string
  fetch: typeof fetch
  signal: AbortSignal
  /** Called with every byte that's here, those from an earlier visit included. */
  onBytes: (have: number) => void
}

/** Marks a file whose hash was checked. A mark is only written after the whole file matched. */
const checked = (name: string): string => `${name}.checked`

const hex = (hash: ArrayBuffer): string => Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('')

export async function filesReady(files: Download['files'], folder: Folder): Promise<boolean> {
  for (const [name, file] of Object.entries(files)) {
    if ((await folder.size(checked(name))) === 0 || (await folder.size(name)) !== file.bytes) return false
  }
  return true
}

/** How many bytes of the model are here already. */
export async function bytesHere(files: Download['files'], folder: Folder): Promise<number> {
  let sum = 0
  for (const [name, file] of Object.entries(files)) sum += Math.min(await folder.size(name), file.bytes)
  return sum
}

const isFull = (e: unknown): boolean => e instanceof DOMException && e.name === 'QuotaExceededError'

/** Fetches the rest of one file into place, from the byte it stopped at. `count` hears each change in what's here. */
async function fetchRest(d: Download, name: string, file: ModelFile, count: (change: number) => void): Promise<void> {
  const have = await d.folder.size(name)
  if (have === file.bytes) return
  const from = have > file.bytes ? 0 : have
  const headers: Record<string, string> = from > 0 ? { Range: `bytes=${from}-`, 'If-Range': `"${file.sha256}"` } : {}
  const response = await d.fetch(d.pathOf(name), { headers, signal: d.signal })
  // A 200 is the whole file, whatever was asked for. Anything else (an expired sign-in's page, a 503) isn't the file.
  const start = response.status === 206 ? from : 0
  const promised = Number(response.headers.get('Content-Length') ?? NaN)
  if ((response.status !== 200 && response.status !== 206) || !response.body || promised !== file.bytes - start) {
    await response.body?.cancel()
    throw new DownloadStopped('server', `${name}: ${response.status}, ${promised} bytes`)
  }
  const out = await d.folder.open(name)
  let at = start
  try {
    out.truncate(start)
    if (start < have) count(start - Math.min(have, file.bytes))
    const reader = response.body.getReader()
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      out.write(next.value, at)
      at += next.value.length
      count(next.value.length)
    }
  } finally {
    out.close()
  }
}

/**
 * Brings every file here and checks it. Carries on from what an earlier try left, so calling it again is the retry. A
 * file whose hash is wrong is dropped, and the download stops: the next try fetches it whole. Rejects with the signal's
 * reason on a cancel, and with the browser's own TypeError when the connection is lost.
 */
export async function download(d: Download): Promise<void> {
  let here = await bytesHere(d.files, d.folder)
  const count = (change: number) => { here += change; d.onBytes(here) }
  count(0)
  for (const [name, file] of Object.entries(d.files)) {
    if ((await d.folder.size(checked(name))) === 0) {
      try {
        await fetchRest(d, name, file, count)
        const bytes = await (await d.folder.read(name)).arrayBuffer()
        if (bytes.byteLength !== file.bytes || hex(await crypto.subtle.digest('SHA-256', bytes)) !== file.sha256) {
          await d.folder.remove(name)
          count(-Math.min(bytes.byteLength, file.bytes))
          throw new DownloadStopped('server', `${name}: its hash doesn't match`)
        }
        const mark = await d.folder.open(checked(name))
        try { mark.write(new Uint8Array([1]), 0) } finally { mark.close() }
      } catch (e) {
        throw isFull(e) ? new DownloadStopped('space', e) : e
      }
    }
  }
}
