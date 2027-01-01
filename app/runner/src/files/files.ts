// The files a run makes and the chat's files it needs. Runs in the session process, as the
// session's user, in its work folder; every call goes through the loopback proxy's `/files/*` route, which adds the
// run's token (so the Worker scopes it to the run's chat).
//
// - At the run's start: `inputs/` and `outputs/` exist, and the chat's files (attachments, earlier outputs) are brought
//   in, up to `maxRestoreBytes` (the automatic restore budget, counted here per run, across every restore of it); the
//   rest are named in `leftOut`, and a stale copy of one left out is removed. A copy already here (a warm runner's) is
//   kept only on the Worker's word: its bytes hash to the `sha256` the listing gives (a file nothing is captured from), or
//   the Worker answers its hash with 304. A text file or an image is asked for again, so the egress captures it for the
//   leak check in this run (a warm runner's copy may outlive its capture). A file is streamed to disk and, on a save,
//   typed from its prefix, hashed and sent in pieces: never held whole.
// - Mid-run: `bringIn` brings one path the same way, after a `library_get` copy.
// - At the run's end: every new or changed regular file under `outputs/` is saved, within the caps (size per file,
//   count per run, type by magic bytes); everything else is refused with a reason.
//
// The agent can write both folders, so nothing here follows a symlink (src/files/safe-dir.ts): not `inputs/` or
// `outputs/` themselves, not a folder under them, not a file or a temp name. This holds without the root's ownership of the
// two folders (`root:<gid> 1770`), which only stops the agent replacing them.
import { createHash, randomBytes } from 'node:crypto'
import type { Stats } from 'node:fs'
import { mkdir, open, rename, unlink, type FileHandle } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { join, relative, resolve, sep } from 'node:path'
import { FileListing, type FileCaps, type RunEventBody } from '../../../shared/protocol/index.ts'
import { badProxyPath } from '../proxy/server.ts'
import type { Fetch } from '../store/adapter.ts'
import { INPUTS, OUTPUTS } from '../guards/paths.ts'
import { NotFollowed, chunksOf, closeDir, inDir, list, lstatIn, openBelow, openChild, openDir, openFileIn, readPrefix, type Dir } from './safe-dir.ts'
import { badFileName, rewriteHash } from '../../../shared/files/names.ts'
import { FILE_TOO_BIG_TO_CHECK, FILE_TOO_MANY_TOKENS } from '../../../shared/protocol/file-refusals.ts'
import { SNIFF_PREFIX_BYTES, sniffPrefix, sniffType } from '../../../shared/files/sniff.ts'
import { PROBE_HEADER } from '../../../shared/files/probe.ts'
import { MARKUP_MAX_BYTES, MARKUP_TYPES, safeMarkup } from '../../../shared/files/safe-markup.ts'
import { PPTX_TYPE, PREVIEW_MAX_BYTES, PREVIEW_OF_HEADER, PREVIEW_TYPE } from '../../../shared/files/preview.ts'
import type { Preview, PreviewResult } from './convert.ts'
import { countParts } from './parts.ts'

/** The most entries walked under `outputs/` at a run's end; past it the rest aren't looked at (logged). */
export const OUTPUTS_MAX_WALK = 10_000
/** The most walks a turn's sweep makes over one folder (something left running could refill it for ever). */
const SWEEP_MAX_PASSES = 10
/** `file_refused` events sent per run; past it they're counted, and one `file_refused_more` says how many. */
export const REFUSALS_MAX = 50
/** The most names in `files_restored.leftOut` (the schema's cap): past it, the last one says how many more. */
export const LEFT_OUT_MAX = 1000

type FileEvent = Extract<RunEventBody, { type: 'file_saved' | 'file_preview' | 'file_refused' | 'file_refused_more' | 'files_restored' }>
type Refusal = Extract<FileEvent, { type: 'file_refused' }>

/**
 * The URL path for a file under the proxy's `/files/` route, every segment `encodeURIComponent`-encoded; null for a
 * name the proxy can't carry (`#` or `\` anywhere, a `.` or `..` segment, an empty segment, an unpaired surrogate).
 * A `#` is never sent: a save puts it as `No.` first (`rewriteHash`), so the proxy's path rule stays as it is.
 */
export function filesPath(path: string): string | null {
  if (badFileName(path)) return null
  const encoded = `/files/${path.split('/').map(encodeURIComponent).join('/')}`
  return badProxyPath(encoded) ? null : encoded
}

/** A snapshot of `outputs/`: path -> size, mtime and inode, to tell new and changed files at the run's end. */
export type Snapshot = Map<string, string>

export const sig = (s: { size: number; mtimeMs: number; ino: number }) => `${s.size}:${s.mtimeMs}:${s.ino}`

/** Splits `a/b/c` into its folders and its name. */
export function split(rel: string) {
  const parts = rel.split('/')
  return { folders: parts.slice(0, -1), name: parts.at(-1)! }
}

/**
 * Walks the real folders under `root` (never a symlinked one): regular files, everything else, and the folders that
 * couldn't be opened (no permission, say). Throws `Cut` once `signal` aborts.
 */
async function walk(root: Dir, limit: number, signal?: AbortSignal): Promise<{ files: string[]; others: string[]; unreadable: string[]; truncated: boolean }> {
  const files: string[] = []
  const others: string[] = []
  const unreadable: string[] = []
  const stack = ['']
  let seen = 0
  while (stack.length > 0) {
    if (signal?.aborted) throw new Cut()
    const rel = stack.pop()!
    let entries
    try {
      const dir = await openBelow(root, rel === '' ? [] : rel.split('/'))
      try {
        entries = await list(dir)
      } finally {
        await closeDir(dir)
      }
    } catch (e) {
      // Swapped for a symlink since its parent was listed: never followed, nothing under it saved. Any other failure
      // (a folder the agent made unreadable) is named too, so nothing under it goes missing without a notice.
      if (rel !== '') (e instanceof NotFollowed ? others : unreadable).push(rel)
      continue
    }
    for (const e of entries) {
      if (++seen > limit) return { files, others, unreadable, truncated: true }
      const p = rel === '' ? e.name : `${rel}/${e.name}`
      if (e.isDirectory()) stack.push(p)
      else if (e.isFile()) files.push(p)
      else others.push(p) // symlinks, sockets, fifos: never followed, never saved
    }
  }
  return { files, others, unreadable, truncated: false }
}

/**
 * What a failure logs: the error's `code` and `syscall` (or the HTTP status a save threw), never its message, which can
 * carry a file's path (an output's name is chat content).
 */
export function errnoOf(e: unknown): { code: string; syscall?: string } {
  const { code, syscall } = (e ?? {}) as NodeJS.ErrnoException
  if (typeof code === 'string') return typeof syscall === 'string' ? { code, syscall } : { code }
  if (e instanceof NotFollowed) return { code: 'not_followed' }
  if (e instanceof Error && /^\d{3}$/.test(e.message)) return { code: `http_${e.message}` }
  return { code: e instanceof Error ? e.name : 'unknown' }
}

/** `outputs/`, opened as a real folder; null (logged) when it's missing, a symlink or not a folder. */
export async function openOutputs(cwd: string, log: (entry: Record<string, unknown>) => void): Promise<Dir | null> {
  try {
    return await openDir(join(cwd, OUTPUTS))
  } catch (e) {
    log({ type: 'outputs_not_a_folder', ...errnoOf(e) })
    return null
  }
}

export async function snapshotOutputs(cwd: string, log: (entry: Record<string, unknown>) => void = () => {}): Promise<Snapshot> {
  const snap: Snapshot = new Map()
  const root = await openOutputs(cwd, log)
  if (root === null) return snap
  try {
    for (const f of (await walk(root, OUTPUTS_MAX_WALK)).files) {
      const { folders, name } = split(f)
      const dir = await openBelow(root, folders).catch(() => null)
      if (dir === null) continue
      try {
        const st = await lstatIn(dir, name).catch(() => null)
        if (st?.isFile()) snap.set(f, sig(st))
      } finally {
        await closeDir(dir)
      }
    }
  } finally {
    await closeDir(root)
  }
  return snap
}

/** Thrown when a save is cut by its signal (a stop's deadline). */
class Cut extends Error {}

export function untilAborted<T>(p: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return p
  if (signal.aborted) return Promise.reject(new Cut())
  return new Promise<T>((res, rej) => {
    const onAbort = () => rej(new Cut())
    signal.addEventListener('abort', onAbort, { once: true })
    p.then(
      (v) => (signal.removeEventListener('abort', onAbort), res(v)),
      (e) => (signal.removeEventListener('abort', onAbort), rej(e)),
    )
  })
}

/** A refused download's `error` field (null when its body isn't that JSON). */
async function refusalOf(res: Response, signal: AbortSignal | undefined): Promise<string | null> {
  const body: unknown = await untilAborted(res.json(), signal).catch((e: unknown) => {
    if (signal?.aborted) throw e
    return null
  })
  const error = typeof body === 'object' && body !== null ? (body as { error?: unknown }).error : undefined
  return typeof error === 'string' ? error : null
}

/** Makes the folder `name` in `dir` (if missing) and opens it; it must be a real folder. */
async function makeChild(dir: Dir, name: string): Promise<Dir> {
  await mkdir(inDir(dir, name)).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'EEXIST') throw e
  })
  return openChild(dir, name)
}

/**
 * Why the Worker refused a save, in the words of `file_refused`, when it says one the person can act on: 413 is a file
 * or an answer past its size (the one limit, whichever it was), 415 a type the whole body isn't, 409 `too_many` the
 * answer's file count. Null for anything else (a failed save).
 */
async function refusalReason(res: Response, signal: AbortSignal | undefined): Promise<Extract<Refusal, { type: 'file_refused' }>['reason'] | null> {
  if (res.status === 413) return 'too_large'
  if (res.status === 415) return 'type_not_allowed'
  if (res.status === 409 && (await refusalOf(res, signal)) === 'too_many') return 'too_many'
  return null
}

/** At most `max` names; past it the last one says how many more were left out. */
export function capLeftOut(names: string[], max = LEFT_OUT_MAX): string[] {
  return names.length <= max ? names : [...names.slice(0, max - 1), `and ${names.length - max + 1} more`]
}

export function createFiles(deps: {
  fetch: Fetch; proxyUrl: string; cwd: string; caps: FileCaps; log: (entry: Record<string, unknown>) => void
  /** Makes a saved deck's PDF preview (src/files/convert.ts); null when the run's Worker doesn't take previews. */
  preview?: Preview | null
}) {
  const base = deps.proxyUrl.replace(/\/$/, '')
  const { cwd, caps, log } = deps

  /** Bytes every restore of this run has brought in so far: the restore cap is the run's, however many restores it takes. */
  let spent = 0
  /**
   * Paths this run read through the files route (so the egress captured their text for the fetch leak check), or
   * found here already as a binary file (nothing in one is captured). A text copy left by an earlier run on a warm
   * runner is never trusted: its capture may have expired, so it's read again.
   */
  const fresh = new Set<string>()
  /** Paths the files route refused for the leak check (too many tokens, or a file it can't read: too big, or an image it can't read): not asked for again this run. */
  const gaveUp = new Map<string, 'too_many_tokens' | 'too_big_to_check'>()
  /** Restores run one at a time, so two (a run's first and a `library_get` hook's, or two hooks') can't both pass the budget. */
  let queue: Promise<unknown> = Promise.resolve()
  const serial = <T>(f: () => Promise<T>): Promise<T> => {
    const p = queue.then(f, f)
    queue = p.catch(() => undefined)
    return p
  }

  /**
   * Opens `inputs/` and `outputs/` (made if missing; each must be a real folder) for `f`, and lists the chat's files:
   * none, without asking, when the run's start said the chat holds none (`noFiles`).
   */
  async function withListing<T>(signal: AbortSignal | undefined, f: (tops: Map<string, Dir>, listing: FileListing) => Promise<T>, noFiles = false): Promise<T> {
    const tops = new Map<string, Dir>()
    try {
      for (const top of [INPUTS, OUTPUTS]) {
        await mkdir(join(cwd, top), { recursive: true })
        // Must be a real folder: a symlinked `inputs/` or `outputs/` fails the restore (and the run, as `files`).
        tops.set(top, await openDir(join(cwd, top)))
      }
      if (noFiles) return await f(tops, { files: [] })
      const res = await untilAborted(deps.fetch(`${base}/files/`, { method: 'GET', headers: { [PROBE_HEADER]: '1' }, signal }), signal)
      if (!res.ok) throw new Error(`file listing: ${res.status}`)
      return await f(tops, FileListing.parse(await untilAborted(res.json(), signal)))
    } finally {
      for (const d of tops.values()) await closeDir(d)
    }
  }

  /** Removes the regular file at `name` (a stale copy): what isn't brought in fresh must not be readable here. */
  async function dropStale(dir: Dir, name: string): Promise<void> {
    const st = await lstatIn(dir, name).catch(() => null)
    if (st?.isFile()) await unlink(inDir(dir, name))
  }

  /** The SHA-256 of a regular file here, read a piece at a time; null when it can't be read as the file `st` saw. */
  async function hashHere(dir: Dir, name: string, st: Stats): Promise<string | null> {
    let fh: FileHandle
    try {
      fh = await openFileIn(dir, name, st)
    } catch {
      return null
    }
    try {
      const hash = createHash('sha256')
      for await (const piece of chunksOf(fh, st.size)) hash.update(piece)
      return hash.digest('hex')
    } catch {
      return null
    } finally {
      await fh.close().catch(() => undefined)
    }
  }

  type Brought = { kind: 'here' | 'skipped' | 'over_budget' | 'too_many_tokens' | 'too_big_to_check' } | { kind: 'restored'; bytes: number }

  /**
   * Brings one listed file into its place, within the run's budget, or says why it isn't there (a stale copy removed).
   * `from`: the path it's listed at, when its place here is another.
   */
  async function bringOne(f: FileListing['files'][number], tops: Map<string, Dir>, signal: AbortSignal | undefined, from = f.path): Promise<Brought> {
    const url = filesPath(from)
    if (localPath(cwd, f.path) === null || url === null) {
      log({ type: 'file_restore_skipped', reason: 'bad path', bytes: f.bytes })
      return { kind: 'skipped' }
    }
    const [top, ...rest] = f.path.split('/')
    const { folders, name } = split(rest.join('/'))
    const opened: Dir[] = []
    try {
      let dir = tops.get(top!)!
      try {
        for (const s of folders) {
          dir = await makeChild(dir, s)
          opened.push(dir)
        }
      } catch (e) {
        if (!(e instanceof NotFollowed)) throw e
        log({ type: 'file_restore_skipped', reason: 'symlink on the way', bytes: f.bytes })
        return { kind: 'skipped' }
      }
      // lstat: a symlink here is not "already here", and is replaced below, never written through.
      const here = await lstatIn(dir, name).catch(() => null)
      const sameSize = here?.isFile() === true && here.size === f.bytes
      if (sameSize && fresh.has(f.path)) return { kind: 'here' }
      // A copy from an earlier run (a warm runner) is hashed. The Worker, which knows the stored type, decides whether it
      // may stay: it is the listed `sha256` (nothing in the file is captured), so nothing is asked, or its hash goes with
      // the GET, answered 304. A text file is always sent again, so the egress captures it for the leak check in this run
      // (its earlier capture may have expired).
      // A file this run gave up on is dropped before anything is read, hashing a same-size warm copy included.
      const refused = gaveUp.get(f.path)
      if (refused !== undefined) {
        await dropStale(dir, name)
        return { kind: refused }
      }
      const held = sameSize ? await hashHere(dir, name, here!) : null
      if (held !== null && held === f.sha256) {
        if (signal?.aborted) throw new Cut() // a stop during the hash ends the restore here, as the GET would
        fresh.add(f.path)
        return { kind: 'here' }
      }
      const overBudget = spent + f.bytes > caps.maxRestoreBytes
      if (overBudget && held === null) {
        await dropStale(dir, name)
        return { kind: 'over_budget' }
      }
      // Over budget with a warm copy: only a binary file of these exact bytes (304) can stay, and nothing here may be
      // read, so the probe header asks the Worker to answer 204 without reading or capturing a text file's body.
      const headers = held === null ? {} : { 'x-inhouse-sha256': held, ...(overBudget ? { [PROBE_HEADER]: '1' } : {}) }
      const got = await untilAborted(deps.fetch(`${base}${url}`, { method: 'GET', headers, signal }), signal)
      if (got.status === 304 && held !== null) {
        fresh.add(f.path)
        return { kind: 'here' }
      }
      if (overBudget) {
        await got.body?.cancel().catch(() => undefined)
        await dropStale(dir, name)
        return { kind: 'over_budget' }
      }
      // A text file with more tokens than the leak check can track for it, or too big for it to read whole, isn't served.
      // Left out, not a failed run, so one large CSV can't stop every later turn. Any other refusal
      // still fails the restore. A stale copy goes either way.
      if (got.status === FILE_TOO_MANY_TOKENS.status) {
        const refusal = await refusalOf(got, signal)
        if (refusal === FILE_TOO_MANY_TOKENS.error || refusal === FILE_TOO_BIG_TO_CHECK.error) {
          const kind = refusal === FILE_TOO_BIG_TO_CHECK.error ? 'too_big_to_check' : 'too_many_tokens'
          gaveUp.set(f.path, kind)
          log({ type: 'file_restore_skipped', reason: kind === 'too_big_to_check' ? "can't be checked" : 'too many tokens', bytes: f.bytes })
          await dropStale(dir, name)
          return { kind }
        }
      }
      if (!got.ok) {
        await dropStale(dir, name)
        throw new Error(`file download: ${got.status}`)
      }
      // Streamed into a fresh random name, created exclusively (a file or symlink planted there fails it, never written
      // through), counting its bytes against the listing as they come: a body past the listed size stops there, and
      // one short of it is no copy. Then renamed over the target (which replaces a symlink there rather than
      // following it). Never more than one piece in memory.
      const tmp = `.restoring-${randomBytes(12).toString('hex')}`
      let written = 0
      let onDisk = 0
      let fh: FileHandle | null = null
      try {
        fh = await open(inDir(dir, tmp), 'wx')
        const reader = got.body?.getReader()
        try {
          for (;;) {
            const piece = reader === undefined ? { done: true as const, value: undefined } : await untilAborted(reader.read(), signal)
            if (piece.done) break
            written += piece.value.length
            if (written > f.bytes) throw new Error(`file download: more than ${f.bytes} bytes, listed as ${f.bytes}`)
            // A write may take less than it was given: go on from where it stopped, and fail if it takes nothing.
            for (let at = 0; at < piece.value.length; ) {
              const { bytesWritten } = await fh.write(piece.value, at, piece.value.length - at)
              if (bytesWritten === 0) throw new Error('file download: the disk took no bytes')
              at += bytesWritten
              onDisk += bytesWritten
            }
          }
        } finally {
          await reader?.cancel().catch(() => undefined)
        }
        // The listing's size is what the budget counted; a body short of it is no copy of the file.
        if (written !== f.bytes) throw new Error(`file download: ${written} bytes, listed as ${f.bytes}`)
        // What reached the disk is what was listed (checked on the file, not only counted), before it is renamed into place.
        if (onDisk !== f.bytes || (await fh.stat()).size !== f.bytes) throw new Error(`file download: ${onDisk} bytes written, listed as ${f.bytes}`)
        const done: FileHandle = fh
        fh = null
        await done.close()
      } catch (e) {
        // Cut (or failed) part-way: the half-written temp file goes. EEXIST means it was never ours to remove. The stale
        // copy goes too: what wasn't brought in fresh mustn't be read.
        await fh?.close().catch(() => undefined)
        fh = null
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') await unlink(inDir(dir, tmp)).catch(() => undefined)
        await dropStale(dir, name).catch(() => undefined)
        if (signal?.aborted) throw new Cut()
        throw e
      }
      try {
        await rename(inDir(dir, tmp), inDir(dir, name))
      } catch (e) {
        await unlink(inDir(dir, tmp)).catch(() => undefined)
        log({ type: 'file_restore_skipped', reason: 'could not be put in place', ...errnoOf(e), bytes: f.bytes })
        await dropStale(dir, name)
        return { kind: 'skipped' }
      }
      fresh.add(f.path)
      spent += written
      return { kind: 'restored', bytes: written }
    } finally {
      for (const d of opened) await closeDir(d)
    }
  }

  /**
   * Makes the work folder's `inputs/` and `outputs/`, then brings in the chat's files, up to the run's restore budget;
   * the rest are named in `leftOut` (and the event's capped list). Throws `Cut` once `signal` aborts (a stop), leaving
   * no half-written temp file behind. First the regular files in the two folders that the chat doesn't hold go (one
   * deleted from the chat, or one never saved): on every turn, a fresh process's too, since a warm container's folder
   * for the chat still holds what its last run there left. So the turn sees the chat's files and nothing else in them.
   * Scratch files elsewhere in the work folder stay. `noFiles` (the start's word that the chat holds none) skips the
   * list's round trip; the sweep still runs, so a warm folder's leftovers still go.
   */
  function restore(signal?: AbortSignal, noFiles = false): Promise<{ event: Extract<FileEvent, { type: 'files_restored' }>; leftOut: string[] }> {
    return serial(() => withListing(signal, async (tops, listing) => {
      await sweepUnheld(tops, new Set(listing.files.map((f) => f.path)), signal)
      let restored = 0
      let bytes = 0
      const leftOut: string[] = []
      for (const f of listing.files) {
        if (signal?.aborted) throw new Cut()
        const b = await bringOne(f, tops, signal)
        if (b.kind === 'over_budget' || b.kind === 'too_many_tokens' || b.kind === 'too_big_to_check') leftOut.push(f.path)
        if (b.kind === 'restored') {
          restored++
          bytes += b.bytes
        }
      }
      return { event: { type: 'files_restored', restored, bytes, leftOut: capLeftOut(leftOut) }, leftOut }
    }, noFiles))
  }

  /**
   * Removes every file the chat doesn't hold. A walk cut at its limit is walked again while it still removes something,
   * so files past the limit go too. Folders stay: a kept process's shell may be in one.
   */
  async function sweepUnheld(tops: Map<string, Dir>, held: Set<string>, signal: AbortSignal | undefined) {
    let removed = 0
    for (const [top, root] of tops) {
      for (let pass = 1; ; pass++) {
        const { files, truncated } = await walk(root, OUTPUTS_MAX_WALK, signal)
        const before = removed
        for (const rel of files.filter((r) => !held.has(`${top}/${r}`))) {
          const { folders, name } = split(rel)
          let dir: Dir | null = null
          try {
            dir = folders.length === 0 ? root : await openBelow(root, folders)
            await dropStale(dir, name)
            removed++
          } catch (e) {
            // Gone or swapped for a symlink since the walk (a process the last turn left running, say): nothing to remove.
            if (!(e instanceof NotFollowed) && (e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
            log({ type: 'files_sweep_skipped', ...errnoOf(e) })
          } finally {
            if (dir !== null && dir !== root) await closeDir(dir)
          }
        }
        if (!truncated) break
        if (removed === before || pass === SWEEP_MAX_PASSES) {
          log({ type: 'files_sweep_truncated', limit: OUTPUTS_MAX_WALK })
          break
        }
      }
    }
    if (removed > 0) log({ type: 'files_swept', removed })
  }

  /**
   * Brings the chat's file at `path` (a `library_get` copy) into its place mid-run, as `restore` would, and says
   * whether it's there now: `missing` when the chat's files don't hold it (or it can't be put there). `place`: where it
   * goes, when that isn't its own path: a file the server saved to `outputs/` mid-run is copied into `inputs/`, since
   * whatever is new in `outputs/` at the run's end is saved again.
   */
  function bringIn(path: string, signal?: AbortSignal, place = path): Promise<'here' | 'over_budget' | 'too_many_tokens' | 'too_big_to_check' | 'missing'> {
    return serial(() => withListing(signal, async (tops, listing) => {
      const f = listing.files.find((x) => x.path === path)
      if (f === undefined) return 'missing'
      const b = await bringOne({ ...f, path: place }, tops, signal, path)
      return b.kind === 'restored' ? 'here' : b.kind === 'skipped' ? 'missing' : b.kind
    }))
  }

  // What this run's saves have done so far: a stop's deadline can cut one save, and a later one picks up from there.
  const handled = new Set<string>()
  /** Each path this run saved, by the path it was stored under: two files that would share one name are never both saved. */
  const stored = new Map<string, string>()
  let count = 0
  /** Bytes of this run's saved files, against `maxAnswerBytes`. */
  let savedBytes = 0
  let refusals = 0
  let unsent = 0

  /**
   * Saves every new or changed regular file under `outputs/` since `before`, within the caps. Never throws. Returns
   * false when `signal` cut it short; a later call saves what this one didn't get to.
   */
  async function save(before: Snapshot, emit: (e: FileEvent) => unknown, signal?: AbortSignal): Promise<boolean> {
    const refuse = async (e: Refusal) => {
      handled.add(e.path)
      if (refusals++ < REFUSALS_MAX) await emit(e)
      else unsent++
    }
    const root = await openOutputs(cwd, log)
    if (root === null) return true
    try {
      const { files, others, unreadable, truncated } = await walk(root, OUTPUTS_MAX_WALK, signal)
      if (truncated) log({ type: 'outputs_walk_truncated', limit: OUTPUTS_MAX_WALK })
      for (const o of others.sort()) {
        const path = `${OUTPUTS}/${o}`.slice(0, 1024)
        if (!handled.has(path)) await refuse({ type: 'file_refused', path, reason: 'type_not_allowed' })
      }
      for (const u of unreadable.sort()) {
        const path = `${OUTPUTS}/${u}`.slice(0, 1024)
        if (!handled.has(path)) await refuse({ type: 'file_refused', path, reason: 'save_failed' })
      }
      for (const rel of files.sort()) {
        if (signal?.aborted) return false
        const path = `${OUTPUTS}/${rel}`
        if (handled.has(path.slice(0, 1024))) continue
        await saveOne(root, rel, path, before, refuse, emit, signal)
      }
      return true
    } catch (e) {
      if (e instanceof Cut) return false
      throw e
    } finally {
      await closeDir(root)
      if (unsent > 0) {
        await emit({ type: 'file_refused_more', count: unsent })
        unsent = 0
      }
    }
  }

  async function saveOne(
    root: Dir,
    rel: string,
    path: string,
    before: Snapshot,
    refuse: (e: Refusal) => Promise<void>,
    emit: (e: FileEvent) => unknown,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const shown = path.slice(0, 1024)
    const { folders, name } = split(rel)
    let dir: Dir
    try {
      dir = await openBelow(root, folders)
    } catch {
      // A folder on the way was swapped for a symlink (or went away) since the walk.
      return refuse({ type: 'file_refused', path: shown, reason: 'save_failed' })
    }
    try {
      const st = await lstatIn(dir, name).catch(() => null)
      if (st === null) return
      if (!st.isFile()) return refuse({ type: 'file_refused', path: shown, reason: 'type_not_allowed' })
      if (before.get(rel) === sig(st) || working.get(path) === sig(st)) return void handled.add(shown)
      // A `#` in the file's own name is saved as `No.` (the files route can't carry it); one in a folder name is still
      // refused (`filesPath`), since only the file is renamed on the agent's disk. The stored path is what the Library and
      // the next run see.
      const storedPath = `${path.slice(0, path.length - name.length)}${rewriteHash(name)}`
      const url = filesPath(storedPath)
      if (url === null || storedPath.length > 1024) return refuse({ type: 'file_refused', path: shown, reason: 'bad_name', bytes: st.size })
      if (storedPath !== path) {
        // Never over a file that already has the saved name, on the agent's disk (a restored copy, say) or from this run:
        // nothing is sent and nothing renamed, so the disk and the saved copy never disagree.
        const taken = (await lstatIn(dir, rewriteHash(name)).catch(() => null)) !== null
        const other = stored.get(storedPath)
        if (taken || (other !== undefined && other !== path)) return refuse({ type: 'file_refused', path: shown, reason: 'bad_name', bytes: st.size })
      }
      // A second link could be a file from anywhere the session's user can read.
      if (st.nlink > 1) return refuse({ type: 'file_refused', path, reason: 'type_not_allowed', bytes: st.size })
      if (st.size > caps.maxFileBytes) return refuse({ type: 'file_refused', path, reason: 'too_large', bytes: st.size })
      if (count >= caps.maxFilesPerTurn) return refuse({ type: 'file_refused', path, reason: 'too_many', bytes: st.size })
      // The deadline is checked before the read and before the hash, not only between files: a big file takes a while.
      if (signal?.aborted) throw new Cut()
      // The file is never held whole: the type comes from its first `SNIFF_PREFIX_BYTES` (as the Worker's, whose own check
      // of the whole body is the one that counts), the hash from a pass over it a piece at a time, and the upload is a
      // second such pass. A file that changes between them fails the Worker's length or hash check.
      let fh: FileHandle
      let prefix: Uint8Array
      try {
        fh = await openFileIn(dir, name, st)
        try {
          prefix = await readPrefix(fh, Math.min(st.size, SNIFF_PREFIX_BYTES))
        } catch (e) {
          await fh.close()
          throw e
        }
      } catch {
        // It changed while being read (or went away, or was swapped): what was checked isn't what would be saved.
        return refuse({ type: 'file_refused', path, reason: 'save_failed', bytes: st.size })
      }
      try {
        if (signal?.aborted) throw new Cut()
        const { contentType } = sniffPrefix(prefix, rel, st.size)
        if (!caps.allowedTypes.includes(contentType)) return refuse({ type: 'file_refused', path, reason: 'type_not_allowed', bytes: st.size })
        // The answer's files together stay under the total (a file past it is `too_large`: it doesn't fit in what's left). A
        // markup file is counted below at its safe size instead, since cleaning can shrink an SVG as well as grow it.
        if (!MARKUP_TYPES.includes(contentType) && caps.maxAnswerBytes !== undefined && savedBytes + st.size > caps.maxAnswerBytes)
          return refuse({ type: 'file_refused', path, reason: 'too_large', bytes: st.size })
        // An HTML or SVG file (at most `MARKUP_MAX_BYTES`) is read whole and sent as the Worker keeps it (the CSP
        // stamped in, the SVG cleaned), so the hash is of the saved bytes; the Worker refuses one that isn't already safe.
        // The agent's own copy stays as written. Every other type streams.
        let markup: Uint8Array | null = null
        if (MARKUP_TYPES.includes(contentType)) {
          if (st.size > MARKUP_MAX_BYTES) return refuse({ type: 'file_refused', path, reason: 'too_large', bytes: st.size })
          const pieces: Uint8Array[] = []
          try {
            for await (const piece of chunksOf(fh, st.size)) {
              if (signal?.aborted) throw new Cut()
              pieces.push(piece)
            }
          } catch (e) {
            if (e instanceof Cut) throw e
            return refuse({ type: 'file_refused', path, reason: 'save_failed', bytes: st.size })
          }
          const body = Buffer.concat(pieces)
          // The whole body is still the type its prefix said (valid UTF-8 to its end, no NUL), as the Worker checks it.
          if (sniffType(body, rel) !== contentType) return refuse({ type: 'file_refused', path, reason: 'type_not_allowed', bytes: st.size })
          const safe = safeMarkup(contentType, new TextDecoder().decode(body))
          if (safe === null) return refuse({ type: 'file_refused', path, reason: 'type_not_allowed', bytes: st.size })
          markup = new TextEncoder().encode(safe)
          // The caps hold for what's sent: an SVG of `&` grows five times escaped again, and a stamp takes HTML at the cap past it.
          if (markup.length > Math.min(MARKUP_MAX_BYTES, caps.maxFileBytes)) return refuse({ type: 'file_refused', path, reason: 'too_large', bytes: st.size })
          if (caps.maxAnswerBytes !== undefined && savedBytes + markup.length > caps.maxAnswerBytes) return refuse({ type: 'file_refused', path, reason: 'too_large', bytes: st.size })
        }
        /** The bytes sent and kept: the safe text for markup, else the file as it is. */
        const size = markup?.length ?? st.size
        let sha256: string
        if (markup !== null) sha256 = createHash('sha256').update(markup).digest('hex')
        else {
          const hash = createHash('sha256')
          try {
            for await (const piece of chunksOf(fh, st.size)) {
              if (signal?.aborted) throw new Cut()
              hash.update(piece)
            }
          } catch (e) {
            if (e instanceof Cut) throw e
            return refuse({ type: 'file_refused', path, reason: 'save_failed', bytes: st.size })
          }
          sha256 = hash.digest('hex')
        }
        // Counted before the PUT, whose hash check then covers a change to the file since. No count is no line on the card.
        const counted = await countParts(fh, size, contentType, signal).then((parts) => ({ parts }), (error: unknown) => ({ parts: null, unread: errnoOf(error) }))
        if (signal?.aborted) throw new Cut() // a stop during the count: nothing is sent
        try {
          const res = await untilAborted(
            deps.fetch(`${base}${url}`, {
              method: 'PUT',
              headers: { 'content-type': contentType, 'content-length': String(size), 'x-inhouse-sha256': sha256 },
              body: markup ?? (Readable.toWeb(Readable.from(chunksOf(fh, st.size))) as ReadableStream<Uint8Array>),
              duplex: 'half',
              signal,
            }),
            signal,
          )
          if (!res.ok) {
            // The Worker is the one that counts the answer's files and bytes (and checks the type of the whole body): its
            // refusals say why. Only a saved file counts against this run's budget (below).
            const why = await refusalReason(res, signal)
            // The body of a refusal isn't needed past its reason: release it (a failed cancel is not an error here).
            await res.body?.cancel().catch(() => undefined)
            if (why !== null) return refuse({ type: 'file_refused', path, reason: why, bytes: st.size })
            throw new Error(String(res.status))
          }
        } catch (e) {
          if (e instanceof Cut) throw e // not sent (or not finished): a later save tries it again
          log({ type: 'file_save_failed', ...errnoOf(e) })
          return refuse({ type: 'file_refused', path, reason: 'save_failed', bytes: st.size })
        }
        if ('unread' in counted) log({ type: 'file_parts_unread', ...counted.unread })
        count++
        savedBytes += size
        handled.add(path)
        stored.set(storedPath, path)
        if (storedPath !== path) {
          // The agent's own file takes the saved name, so the next turn finds it there. A failure only leaves the old name.
          const leaf = rewriteHash(name)
          try {
            await rename(inDir(dir, name), inDir(dir, leaf))
            handled.add(`${path.slice(0, path.length - name.length)}${leaf}`)
          } catch (e) {
            log({ type: 'file_rename_skipped', ...errnoOf(e) })
          }
        }
        await emit({ type: 'file_saved', path: storedPath, bytes: size, contentType, sha256, ...(counted.parts === null ? {} : { parts: counted.parts }) })
        if (contentType === PPTX_TYPE && deps.preview) await sendPreview(deps.preview, fh, size, sha256, storedPath, url, emit, signal)
      } finally {
        await fh.close().catch(() => undefined)
      }
    } finally {
      await closeDir(dir)
    }
  }

  /**
   * A saved deck's preview: made from the same open file, sent to the deck's own path with `PREVIEW_OF_HEADER`, then
   * `file_preview` says its pages, or null for none (refused, failed, or too big for what the answer has left or for the
   * side panel, PREVIEW_MAX_BYTES). Its bytes count toward the answer's total. A cut stops it with no word (the chat says "no preview" once the answer is done).
   */
  async function sendPreview(preview: Preview, fh: FileHandle, size: number, sha256: string, path: string, url: string, emit: (e: FileEvent) => unknown, signal: AbortSignal | undefined): Promise<void> {
    const left = Math.min(caps.maxFileBytes, PREVIEW_MAX_BYTES, (caps.maxAnswerBytes ?? Infinity) - savedBytes)
    const made: PreviewResult = left > 0 ? await preview(fh, size, sha256, left, signal) : { kind: 'none', reason: 'no room' }
    if (signal?.aborted) throw new Cut()
    let pages: number | null = null
    if (made.kind === 'pdf') {
      try {
        const res = await untilAborted(
          deps.fetch(`${base}${url}`, {
            method: 'PUT',
            headers: { 'content-type': PREVIEW_TYPE, 'content-length': String(made.pdf.length), 'x-inhouse-sha256': createHash('sha256').update(made.pdf).digest('hex'), [PREVIEW_OF_HEADER]: sha256 },
            body: made.pdf,
            signal,
          }),
          signal,
        )
        await res.body?.cancel().catch(() => undefined)
        if (res.ok) {
          pages = made.pages
          savedBytes += made.pdf.length
        } else log({ type: 'deck_preview_not_kept', status: res.status })
      } catch (e) {
        if (e instanceof Cut) throw e
        log({ type: 'deck_preview_not_kept', ...errnoOf(e) })
      }
    }
    await emit({ type: 'file_preview', path, sha256, pages })
  }

  /** A file as it stood when a tool took it (lend.ts): a working file, or a result the server saved. Not saved here unless it changed since. */
  const working = new Map<string, string>()
  const leaveOut = (path: string, was: string): void => { working.set(path, was) }

  return { restore, bringIn, leaveOut, save }
}

/** The local path for a listed file: under `inputs/` or `outputs/` of the work folder, or null. */
export function localPath(cwd: string, path: string): string | null {
  const segments = path.split('/')
  if (segments.length < 2 || (segments[0] !== INPUTS && segments[0] !== OUTPUTS)) return null
  if (segments.some((s) => s === '' || s === '.' || s === '..' || s.includes('\0') || s.includes('\\'))) return null
  const full = resolve(cwd, ...segments)
  const rel = relative(resolve(cwd), full)
  if (rel.startsWith('..') || rel.split(sep)[0] !== segments[0]) return null
  return full
}
