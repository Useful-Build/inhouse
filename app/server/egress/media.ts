// The media a connected tool made, kept. An image or video tool answers with addresses of the files it made: presigned
// storage links that stop working within hours. The hub hands the full files' addresses on beside a reviewed read's
// answer, with the hosts its manifest lists (hub/connections/media.ts); here each is fetched once and saved to the chat
// as one of the turn's output files, so the person sees it under the answer and in the Library, and it stays after the
// vendor's link is gone. Nothing is ever shown from the vendor's address.
// A picture the answer carried itself (base64, hub connectors/mcp/inline-pictures.ts) is saved the same way, from the
// bytes in hand: nothing is fetched for it.
//
// The fetch keeps the web read's rules (egress/webfetch.ts): https, port 443, no user or password, an exact host on the
// connection's reviewed list, never one of Inhouse's own, a public DNS answer, on the first request and on every
// redirect, and a redirect never leaves the host it came from. It sends no cookie, no token and no header of the
// agent's; the address is the tool's own, read whole from its answer, so nothing of another tool rides out on it. Each
// request is recorded by host first (`egress_fetches`), and one whose record can't be written doesn't go out.
//
// The save is the output files' own: a slot and the declared bytes of the turn's caps reserved before a byte is read
// (files-io/caps.ts: 50 MiB a file, 50 files and 200 MiB an answer), the type from the bytes (a picture or a video, never
// markup), the body streamed to R2 against its declared length, then the BrandAgent's confirm and `file` event. A body
// that declares no length, the wrong one or a type that isn't media is refused with nothing left in R2.
//
// A poll returns the same files again under new signatures. A file's name comes from its address without the query, so
// a file this chat already holds is found by its path and never fetched twice. Two reads at once can name the same file
// too: the reservation takes a path only while nothing holds it, and the read that came second counts the file as left.
//
// A file that fails never costs another its turn: only a save takes one of the read's places, each file has its own time
// limit, and the next read tries the files that failed last, the one tried longest ago first (`tried`).
import type { TurnFile } from '../../shared/contract/runs.ts'
import { sniffType } from '../../shared/files/sniff.ts'
import type { ToolMedia } from '../../shared/protocol/tool-media.ts'
import type { RunGrant } from '../do/brand-agent/tokens.ts'
import { chatFileKey } from '../db/r2-keys.ts'
import { FILE_CAPS, TEXT_READ_MAX_BYTES, TOOL_MEDIA_TYPES, TYPE_EXTENSIONS } from '../files-io/caps.ts'
import { declaredLength, newFileId, streamFile } from '../files-io/bytes.ts'
import type { FileStore } from '../files-io/store.ts'
import { safeError } from '../safe-error.ts'
import type { HubTurnCache } from './hub.ts'
import { checkUrl, type FetchRecord } from './webfetch.ts'

/** The most new files one read saves. A poll that names more says how many are left, and the next read saves them. */
export const MEDIA_SAVES_PER_READ = 8
/** How long one read's saves may take in all: past it the rest are left for the next read, so the tool call still answers in time. */
export const MEDIA_READ_BUDGET_MS = 40_000
/** How long one file may take, so one that stalls can't use up the read's time: room for the largest file at 28 Mbit/s. */
export const MEDIA_FILE_MS = 15_000
/** A save that began this long ago and never finished died part-way: its path is free again, whether or not its bytes were in. Longer than one read's saves may take. */
export const MEDIA_SAVING_MS = 2 * MEDIA_READ_BUDGET_MS
export const MEDIA_MAX_REDIRECTS = 3
/** What every media request carries, fixed here. `identity`: the declared length must be the file's own. */
export const MEDIA_HEADERS: Readonly<Record<string, string>> = { accept: 'image/*,video/*', 'accept-encoding': 'identity', 'user-agent': 'Mozilla/5.0 (compatible; InhouseFetch/1.0)' }
/** The endings a saved name keeps from its address. The type itself is always read from the bytes. */
const NAME_ENDINGS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'mp4', 'webm']
/** What a picture the answer carried itself may be: an `image` part is never a video. */
export const PICTURE_TYPES = TOOL_MEDIA_TYPES.filter(t => t.startsWith('image/'))

/** One file to save: where its body comes from (fetched, or already in hand), and the types its bytes may be. */
type Source = { open(signal: AbortSignal): Promise<Response | MediaRefusal>; types: readonly string[] }

export type { ToolMedia }

/**
 * What one read's media came to: the names saved now, the names this chat already held, and how many weren't saved:
 * refused for good (`failed`), failed in a way another read may not (`retry`), not tried yet (`left`), never handed
 * on because the answer named too many (`cut`, the hub's count), and saved before but deleted by the person in the
 * Library since (`deleted`: never fetched again while it waits in the trash).
 */
export type MediaOutcome = { saved: string[]; already: string[]; failed: number; retry: number; left: number; cut: number; deleted: number }

/** Why one file wasn't kept. Logged; never the address. `taken`: another read is saving it now, so it's left, not failed. */
export type MediaRefusal = 'address' | 'dns' | 'redirect' | 'status' | 'unavailable' | 'length' | 'too_large' | 'no_room' | 'type' | 'body' | 'store' | 'turn_over' | 'taken'
/** The refusals another read may not meet: the name didn't resolve, the host was down or slow, the body or the save broke. */
const PASSING: ReadonlySet<MediaRefusal> = new Set(['dns', 'unavailable', 'body', 'store'])
/** The answers of a host that may serve the same file a moment later; 403 is also a signed address that ran out, which the next read names anew. */
const passingStatus = (status: number): boolean => status >= 500 || [403, 408, 429].includes(status)

export interface MediaDeps {
  files: Pick<FileStore, 'outputAt' | 'reserveOutput' | 'completeOutput' | 'dropOutput' | 'putBytes' | 'deleteBytes' | 'outputState'>
  /** The network: the DNS check's lookups and the media requests. */
  fetch: typeof fetch
  /** Inhouse's own host names (webfetch.ts `ownHosts`), never fetched. Throws when they can't be read: nothing is fetched. */
  ownHosts(): readonly string[]
  /** Writes one request's egress record. A failure stops that request. */
  record(r: FetchRecord): Promise<void>
  /** The BrandAgent's `emitTurnFile`: confirms the saved file and shows it. False when the turn is over. */
  emit(turnId: string, path: string, sha256: string): Promise<boolean>
  /** When each file of this chat last failed (the isolate's turn cache). Only an order to try files in: a lost entry costs nothing else. */
  tried: Pick<HubTurnCache, 'get' | 'set'>
  /** A signal that aborts after `ms`. */
  timeout(ms: number): AbortSignal
  newFileId(): string
  now(): number
  log(entry: Record<string, unknown>): void
}

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('')

const slugOf = (connection: string): string => connection.replace(/^[a-z]+:/, '').replace(/[^a-z0-9]/g, '') || 'tool'

/**
 * The name a tool's file is saved under: the connection's own name and a mark of the file's address without its query
 * (the signature a poll renews), so one file has one name in a chat however often it is read, and two files never
 * share one. The ending is the address's own when it is a media one.
 */
export async function mediaFileName(connection: string, url: URL): Promise<string> {
  const mark = hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${url.origin}${url.pathname}`))).slice(0, 10)
  const ending = /\.([a-z0-9]{1,5})$/i.exec(url.pathname)?.[1]?.toLowerCase()
  return `${slugOf(connection)}-${mark}${ending !== undefined && NAME_ENDINGS.includes(ending) ? `.${ending}` : ''}`
}

/** A picture's name: the connection's and a mark of its bytes, so a poll that carries it again finds it held. */
async function pictureFileName(connection: string, body: Uint8Array<ArrayBuffer>): Promise<string> {
  const ending = TYPE_EXTENSIONS[sniffType(body, '')]?.[0]
  return `${slugOf(connection)}-${hex(await crypto.subtle.digest('SHA-256', body)).slice(0, 10)}${ending ? `.${ending}` : ''}`
}

/**
 * Saves one read's inline pictures, then the files it named, each in the answer's order, the ones that failed lately
 * after the rest. A file the chat already holds is only named; at most `MEDIA_SAVES_PER_READ` new ones are saved, within `MEDIA_READ_BUDGET_MS`;
 * the files not reached are counted as left. One file's failure never stops the others, and nothing here fails the read.
 */
export async function saveToolMedia(grant: Pick<RunGrant, 'chatId' | 'turnId'>, connection: string, media: ToolMedia, d: MediaDeps): Promise<MediaOutcome> {
  const started = d.now()
  const out: MediaOutcome = { saved: [], already: [], failed: 0, retry: 0, left: 0, cut: media.cut ?? 0, deleted: 0 }
  const hosts = media.hosts.map(h => h.toLowerCase())
  const named: { name: string; source: Source; triedAt: number; path: string; key: string }[] = []
  const add = (name: string, source: Source) => {
    const path = `outputs/${name}`
    const key = JSON.stringify(['media', grant.chatId, path])
    named.push({ name, source, path, key, triedAt: (d.tried.get(key, started)?.value as number | undefined) ?? -Infinity })
  }
  // Bytes already in hand: nothing is fetched, so no host is asked of them.
  for (const data of media.pictures ?? []) {
    const body = Uint8Array.from(atob(data), c => c.charCodeAt(0))
    add(await pictureFileName(connection, body), { open: async () => new Response(body, { headers: { 'content-length': String(body.length) } }), types: PICTURE_TYPES })
  }
  for (const raw of media.urls) {
    if (!URL.canParse(raw)) {
      out.failed++
      continue
    }
    const url = new URL(raw)
    add(await mediaFileName(connection, url), { open: signal => fetchChecked(url, hosts, signal, d), types: TOOL_MEDIA_TYPES })
  }
  for (const { source, name, path, key } of named.sort((a, b) => (a.triedAt === b.triedAt ? 0 : a.triedAt - b.triedAt))) {
    let why: MediaRefusal | null
    try {
      const at = await d.files.outputAt({ ...grant, path }, d.now() - MEDIA_SAVING_MS)
      if (at === 'kept') {
        out.already.push(name)
        continue
      }
      if (at === 'deleted') {
        out.deleted++
        continue
      }
      const leftMs = MEDIA_READ_BUDGET_MS - (d.now() - started)
      if (at === 'saving' || out.saved.length >= MEDIA_SAVES_PER_READ || leftMs <= 0) {
        out.left++
        continue
      }
      why = await saveOne(grant, source, { name, path }, d.timeout(Math.min(leftMs, MEDIA_FILE_MS)), d)
    } catch (e) {
      // The network, the time limit, the store or a body that broke part-way: this file is not kept, the next one is still tried.
      d.log({ event: 'egress_media_failed', error: safeError(e) })
      why = 'body'
    }
    if (why === null) out.saved.push(name)
    else if (why === 'taken') out.left++
    else {
      if (PASSING.has(why)) out.retry++
      else out.failed++
      d.tried.set(key, d.now(), d.now())
      d.log({ event: 'egress_media_refused', why })
    }
  }
  d.log({ event: 'egress_media', connection, saved: out.saved.length, already: out.already.length, failed: out.failed, retry: out.retry, left: out.left, cut: out.cut, deleted: out.deleted, ms: d.now() - started })
  return out
}

/**
 * The response for `url` after its redirects, each hop checked and recorded before it is sent; or why there is none. `hosts`
 * null takes any public host by name, and then a redirect may move to another one, held to the same checks.
 */
export async function fetchChecked(url: URL, hosts: readonly string[] | null, signal: AbortSignal, d: Pick<MediaDeps, 'fetch' | 'ownHosts' | 'record'>): Promise<Response | MediaRefusal> {
  const own = d.ownHosts()
  // The DNS lookups are held to the same time as the request: one that hangs can't hold the tool's answer.
  const timed = ((input: RequestInfo | URL, init?: RequestInit) => d.fetch(input, { ...init, signal })) as typeof fetch
  let at = url
  for (let hop = 0; ; hop++) {
    const refused = await checkUrl(at, hosts === null ? null : [...hosts], own, timed)
    if (refused !== null) return refused === 'dns' ? 'dns' : hop === 0 ? 'address' : 'redirect'
    await d.record({ host: at.hostname.replace(/\.$/, '').toLowerCase(), verdict: 'allowed', code: null })
    const res = await timed(at.href, { method: 'GET', redirect: 'manual', headers: MEDIA_HEADERS })
    if (![301, 302, 303, 307, 308].includes(res.status)) return res
    await res.body?.cancel()
    const location = res.headers.get('location')
    if (location === null || hop >= MEDIA_MAX_REDIRECTS) return 'redirect'
    let next: URL
    try {
      next = new URL(location, at)
    } catch {
      return 'redirect'
    }
    // A file's redirect stays on the host that sent it: a listed host can't hand the request to another one.
    if (hosts !== null && next.hostname !== at.hostname) return 'redirect'
    at = next
  }
}

/**
 * `body`, failing once `signal` aborts: a download that stalls part-way ends at its time limit whatever the runtime's
 * fetch does with the signal it was given.
 */
export function endsWith(signal: AbortSignal, body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const reader = body.getReader()
  const late = new Promise<never>((_, reject) => {
    if (signal.aborted) reject(signal.reason as Error)
    signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true })
  })
  // Read by `pull` only: a body that ended in time leaves it unread.
  late.catch(() => undefined)
  return new ReadableStream<Uint8Array>({
    async pull(c) {
      try {
        const r = await Promise.race([reader.read(), late])
        if (r.done) c.close()
        else c.enqueue(r.value)
      } catch (e) {
        // Not waited on: a source that has stalled may never answer its cancel.
        reader.cancel().catch(() => undefined)
        throw e
      }
    },
    cancel: reason => reader.cancel(reason),
  }, { highWaterMark: 0 })
}

async function saveOne(grant: Pick<RunGrant, 'chatId' | 'turnId'>, source: Source, file: { name: string; path: string }, signal: AbortSignal, d: MediaDeps): Promise<MediaRefusal | null> {
  const res = await source.open(signal)
  if (typeof res === 'string') return res
  const refuse = async (why: MediaRefusal) => {
    await res.body?.cancel()
    return why
  }
  if (res.status !== 200) return refuse(passingStatus(res.status) ? 'unavailable' : 'status')
  // The declared length is the reservation: a body that names none can't be counted against the answer's room first.
  const declared = declaredLength(res)
  if (declared === null || declared === 0) return refuse('length')
  if (declared > FILE_CAPS.maxFileBytes) return refuse('too_large')
  const id = d.newFileId()
  const r2Key = chatFileKey(grant.chatId, id)
  const slot = { chatId: grant.chatId, turnId: grant.turnId, path: file.path }
  const nowMs = d.now()
  const onceSince = nowMs - MEDIA_SAVING_MS
  if (!(await d.files.reserveOutput({ ...slot, id, name: file.name, r2Key, nowMs, bytes: declared, onceSince }, FILE_CAPS.maxFilesPerTurn, { max: FILE_CAPS.maxAnswerBytes }))) {
    return refuse((await d.files.outputAt(slot, onceSince)) === null ? 'no_room' : 'taken')
  }
  let kept = false
  /** R2 accepted the object: from here a failure must not leave it behind. */
  let written = false
  try {
    const saved = await streamFile({ headers: res.headers, body: res.body && endsWith(signal, res.body) }, file.name, { max: FILE_CAPS.maxFileBytes, textMax: TEXT_READ_MAX_BYTES, types: source.types, put: (body, contentType) => d.files.putBytes(r2Key, body, undefined, contentType) })
    if ('refused' in saved) return saved.refused === 'type_not_allowed' ? 'type' : saved.refused === 'too_large' ? 'too_large' : 'body'
    if ('failed' in saved) {
      d.log({ event: 'egress_media_failed', error: safeError(saved.failed) })
      return 'store'
    }
    written = true
    if (!(await d.files.completeOutput(id, { contentType: saved.contentType, bytes: saved.bytes, sha256: saved.sha256 }))) return 'store'
    // The BrandAgent's queued confirm owns the row from here. A turn that is over queued nothing, so the file goes; a call
    // that threw may have queued it, and the cleanup below then drops only a row the confirm hasn't saved.
    kept = await d.emit(grant.turnId, file.path, saved.sha256)
    return kept ? null : 'turn_over'
  } finally {
    if (!kept) {
      try {
        await d.files.dropOutput(id)
        // The object goes only once the ledger shows its row gone (a row still there keeps it: the sweep owns it).
        if (written && (await d.files.outputState(id)) === null) await d.files.deleteBytes(r2Key)
      } catch (e) {
        d.log({ event: 'egress_media_cleanup_failed', error: safeError(e) })
      }
    }
  }
}

export interface WriteMediaDeps extends Pick<MediaDeps, 'fetch' | 'ownHosts' | 'record'> {
  files: MediaDeps['files'] & Pick<FileStore, 'confirm' | 'chatOwner'>
  /** Shows a saved file in its chat (BrandAgent `fileMade`). */
  fileMade(chatId: string, file: TurnFile): void
}

/**
 * The media an approved write's answer named (outbox/dispatch.ts), saved with a read's limits and checks. The turn that
 * asked is usually over by now, so no turn confirms the file: it is confirmed here and shown in the chat, under that
 * turn. A chat that was deleted takes nothing, and no later read names these files again.
 */
export async function saveWriteMedia(write: { chatId: string; turnId: string | null; connection: string }, media: ToolMedia, d: WriteMediaDeps): Promise<void> {
  const { chatId, turnId, connection } = write
  if (turnId === null || await d.files.chatOwner(chatId) === null) {
    console.log({ event: 'egress_media_not_kept', connection, why: turnId === null ? 'no_turn' : 'chat_deleted' })
    return
  }
  await saveToolMedia({ chatId, turnId }, connection, media, {
    ...d,
    async emit(_turnId, path, sha256) {
      const f = await d.files.confirm(chatId, turnId, path, sha256, Date.now())
      if (f === null) return false
      d.fileMade(chatId, { turnId, fileId: f.id, name: f.name, bytes: f.bytes, contentType: f.contentType })
      return true
    },
    // The order failed files are tried in by a later read; a write has none.
    tried: { get: () => undefined, set: () => {} },
    timeout: ms => AbortSignal.timeout(ms),
    newFileId,
    now: () => Date.now(),
    log: entry => console.log(entry),
  })
}
