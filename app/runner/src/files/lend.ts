// Sending the agent's own picture mid-run, for a tool on the server that works from it: a mask or a crop it just wrote is
// only on this disk until the run's end saves it. It goes by the files route every save takes, and no `file_saved` follows.
// None will once it's left out of the run's end (`leaveOut`), unless it changes after: a file the agent passes to a tool is
// a working file, never one of the answer's, and one it chose as a result is saved by the choice itself.
import { createHash } from 'node:crypto'
import { sniffType } from '../../../shared/files/sniff.ts'
import { OUTPUTS } from '../guards/paths.ts'
import { errnoOf, filesPath, openOutputs, sig, split, untilAborted, type createFiles, type Snapshot } from './files.ts'
import { chunksOf, closeDir, lstatIn, openBelow, openFileIn, type Dir } from './safe-dir.ts'
import type { Fetch } from '../store/adapter.ts'

/** The largest picture sent, the most the server works from in one call (server/images/limits.ts), and the types it takes. */
export const LEND_MAX_BYTES = 12 * 1024 * 1024
const LEND_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp']

export type Files = ReturnType<typeof createFiles>

export interface Lend {
  /**
   * Sends the picture at `path` (under `outputs/`). Throws when the send fails. `ownOnly`: one this turn wrote or changed;
   * a picture as the turn found it is an earlier answer's (`earlier`), and sent it would be saved again as this one's.
   */
  send(path: string, signal?: AbortSignal, ownOnly?: boolean): Promise<'sent' | 'earlier' | 'missing' | 'not_a_picture' | 'too_large'>
  /** The run's end doesn't save the picture at `path`, as it was when it was sent. */
  leaveOut(path: string): void
}

/**
 * `files`: the turn's own; a kept session's next turn has new ones, and what it lends is sent again. `before`: `outputs/`
 * as the turn found it, which the run's end tells a new or changed file by too.
 */
export function createLend(d: { fetch: Fetch; proxyUrl: string; cwd: string; log: (entry: Record<string, unknown>) => void; files: () => Files; before: () => Snapshot }): Lend {
  let turn = d.files()
  /** What this turn sent, by path: the same file isn't sent twice. */
  let lent = new Map<string, string>()
  const leaveOut = (path: string): void => {
    const was = d.files() === turn ? lent.get(path) : undefined
    if (was !== undefined) turn.leaveOut(path, was)
  }
  const send: Lend['send'] = async (path, signal, ownOnly = false) => {
    if (d.files() !== turn) [turn, lent] = [d.files(), new Map()]
    const url = filesPath(path)
    if (url === null || !path.startsWith(`${OUTPUTS}/`)) return 'missing'
    const root = await openOutputs(d.cwd, d.log)
    if (root === null) return 'missing'
    const { folders, name } = split(path.slice(OUTPUTS.length + 1))
    const opened: Dir[] = [root]
    try {
      let body: Buffer
      let seen: string
      try {
        const dir = folders.length === 0 ? root : await openBelow(root, folders)
        if (dir !== root) opened.push(dir)
        const st = await lstatIn(dir, name)
        // A second link could be a file from anywhere the session's user can read, as at a save.
        if (!st.isFile() || st.nlink > 1) return 'missing'
        seen = sig(st)
        if (ownOnly && d.before().get(path.slice(OUTPUTS.length + 1)) === seen) return 'earlier'
        if (st.size > LEND_MAX_BYTES) return 'too_large'
        if (lent.get(path) === seen) return 'sent'
        const fh = await openFileIn(dir, name, st)
        try {
          const pieces: Uint8Array[] = []
          for await (const piece of chunksOf(fh, st.size)) pieces.push(piece)
          body = Buffer.concat(pieces)
        } finally {
          await fh.close()
        }
      } catch (e) {
        d.log({ type: 'file_lend_skipped', ...errnoOf(e) })
        return 'missing'
      }
      const contentType = sniffType(body, name)
      if (!LEND_TYPES.includes(contentType)) return 'not_a_picture'
      const res = await untilAborted(d.fetch(`${d.proxyUrl.replace(/\/$/, '')}${url}`, {
        method: 'PUT', body, signal,
        headers: { 'content-type': contentType, 'content-length': String(body.length), 'x-inhouse-sha256': createHash('sha256').update(body).digest('hex') },
      }), signal)
      await res.body?.cancel().catch(() => undefined)
      if (!res.ok) throw new Error(String(res.status))
      lent.set(path, seen)
      return 'sent'
    } finally {
      for (const dir of opened) await closeDir(dir)
    }
  }
  return { send, leaveOut }
}
