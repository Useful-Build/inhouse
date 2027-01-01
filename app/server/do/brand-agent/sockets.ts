// The BrandAgent's chat sockets (p3-design 4.2.5 and 4.10): route 34's upgrade lands here with the principal route 34
// verified, and the object holds the socket through the hibernation API. Plain code over injected parts (the object's
// SQLite, a clock, the sockets), so tests drive it with fake sockets on a fake clock.
//
// The rules (4.10):
// - Each socket's attachment holds its principal, its lease end and a per-run cursor (`runs[runId]` = the last seq sent),
//   never frames (an attachment is at most 16,384 bytes, docs). `leaseEndsMs = min(expMs, now + 60 min)`; the smoke
//   member has no `expMs`, so its lease is `now + 15 min` (p3-w1.md, socket expiry).
// - Authority is checked synchronously at the upgrade, at every attach and before every frame: the lease and the
//   removed set. A removed member or a lease that ran out closes `4401`. A principal whose `expMs` has passed is refused
//   the upgrade (401); one whose window is 0 is closed `4401` at once, before any replay.
// - A socket follows only its own principal's runs: another person's run is the same answer as no run, an Admin's
//   socket included (one door: there is no support grant, so no principal reads a run it does not own).
// - An attach is one synchronous step: the cursor is set to `fromSeq`, up to 500 stored events after it go out, then
//   `attached { lastSeq, live }`. A client whose last contiguous seq is still below `lastSeq` attaches again from it
//   (W5's `RunFeed.reattachFrom()`), which pages a long replay without a buffer on the server.
// - A live event goes straight to a socket only when its cursor is `seq - 1`; a socket behind catches up from `events`
//   by its cursor (up to 500), so every socket sees seqs strictly in order and never the same one twice per attach.
// - Live frames (chat v2, the speed milestone): a run's words and state as they are made, never stored, sent only to a
//   v2 socket that follows the run and is caught up with it (its cursor is the run's last seq), after the same authority
//   check as a stored frame. A stored frame is stamped with the socket's own version (the same frame in v1 and v2).
//   What isn't in a stored event yet is also held in memory and sent after an attach that catches up, so a page that
//   reloads mid-answer shows the words being written. A hibernation or a restart loses it; the stored part still comes.
// - Live notices (`changed`, `run.started`) carry names and ids only, never rows. `run.started` and a person list
//   (`PERSON_LISTS`) go to the owner's `m:<id>` tag only; every other list name goes to every socket, since the route each
//   list is read through decides what that person sees. No timer coalesces them (a pending timer would keep the object
//   from hibernating): one call sends each name once, and the browser joins the reads it starts. A notice never throws.
// https://developers.cloudflare.com/durable-objects/best-practices/websockets/ and /api/state/ (read 2026-11-20).
import { z } from 'zod'
import { LIVE_FRAMES_VERSION, PREPARE_VERSION, SocketClientMsgSchema, acceptsChatVersion } from '../../../shared/contract/runs.ts'
import { LIVE_LISTS, PERSON_LISTS } from '../../../shared/contract/keys.ts'
import type { LiveList } from '../../../shared/contract/keys.ts'
import type { ChatEvent, ChatFrameEnvelope, FilesMarked, LiveFrame, SocketServerMsg } from '../../../shared/contract/runs.ts'
import type { AgentErrorCode } from '../../../shared/contract/common.ts'
import { markOutcome, withSpan } from '../../trace/span.ts'

/** The header route 34 sets (after deleting any incoming copy) with the principal it verified. */
export const PRINCIPAL_HEADER = 'x-inhouse-principal'
/** The upgrade's `/api` request id (route 34 sets it), kept on the socket so its errors are logged under it. */
export const SOCKET_REQUEST_ID_HEADER = 'x-inhouse-request-id'
/** What a request id may look like: the Worker's UUIDs; anything else is not kept. */
const REQUEST_ID = /^[A-Za-z0-9-]{1,64}$/
/** A socket's lease is at most this long (CHOICE, 4.10: bounds any missed revocation). */
export const LEASE_MAX_MS = 60 * 60_000
/** The smoke member's socket lease (it carries no `expMs`; p3-w1.md, socket expiry). */
export const SMOKE_LEASE_MS = 15 * 60_000
/** Stored events sent per burst (4.2.5). */
export const REPLAY_BURST = 500
/** Runs one socket may follow at once: each costs its cursor in the 16 KB attachment. */
export const MAX_RUNS_PER_SOCKET = 100

/**
 * How long the object remembers which lists it told (`live_recent`). A page reads its lists, then opens its socket a moment
 * later; a change in between was told to nobody this tab could hear. The socket that opens is told the lists named in this
 * window once, so it reads exactly those again (a quiet team has none: the first open costs nothing). Kept in SQLite, not
 * memory, because the object may sleep between the change and the open.
 */
export const LIVE_RECENT_MS = 30_000
/** `owner_id` is '' for a list every socket hears, the person's id for a person list. */
export const LIVE_RECENT_TABLE = `CREATE TABLE IF NOT EXISTS live_recent (list TEXT NOT NULL, owner_id TEXT NOT NULL, at_ms INTEGER NOT NULL,
  PRIMARY KEY (list, owner_id))`

/** After a socket that followed a run closes, the runner isn't told to pause for this long: a reload is back within it, and a pause would leave a hole in the block being written. */
export const LIVE_GONE_GRACE_MS = 10_000
/** The words held per run at most, in UTF-16 units; a block that passes it is let go. */
export const LIVE_WORDS_MAX_CHARS = 64 * 1024

/** A run's live words not stored yet: the newest state and each block's text from its first word. */
interface LiveWords { turnId: string; state: Extract<LiveFrame, { kind: 'state' }> | null; blocks: Map<number, string> }

/** The close codes (4.10; the client's table is `app/src/agent/http/stream/close.ts`). */
export const CLOSE_REAUTH = 4401
export const CLOSE_VERSION = 4409

/** What route 34 tells the object about the caller (4.10). */
export const SocketPrincipalSchema = z.object({
  kind: z.enum(['person', 'smoke']),
  memberId: z.string().min(1),
  role: z.enum(['member', 'admin']).nullable(),
  expMs: z.number().int().nullable(),
}).strict()
  // A person has a role and an expiry, the smoke member neither.
  .refine(p => p.kind === 'person' ? p.role !== null && p.expMs !== null : p.role === null && p.expMs === null)
export type SocketPrincipal = z.infer<typeof SocketPrincipalSchema>

/** A socket's attachment: who, until when, and the last seq sent per followed run. */
export interface SocketAttachment {
  p: SocketPrincipal
  leaseEndsMs: number
  runs: Record<string, number>
  /** Set when the object closed it (a closing socket can still be listed for a while, docs). */
  closed?: true
  /** The upgrade's `/api` request id, for the socket's log lines. Absent on a socket opened before it was kept. */
  requestId?: string
  /** The chat version the socket was opened with (`?v=`). Absent on a socket opened before it was kept: version 1. */
  v?: number
}

/** The part of a WebSocket the hub uses (the runtime's hibernatable WebSocket has all of it). */
export interface HubSocket {
  send(message: string): void
  close(code?: number, reason?: string): void
  serializeAttachment(value: unknown): void
  deserializeAttachment(): unknown
}

export interface HubParts {
  sql: SqlStorage
  now: () => number
  /** Every socket the object holds, or those with `tag` (`ctx.getWebSockets(tag)`). */
  sockets: (tag?: string) => HubSocket[]
  /** A socket's authority must be checked again by `atMs` (its lease end): the authority sweep runs by then. */
  wakeBy: (atMs: number) => void
  /** Events per replay burst (tests pass a small one). */
  burst?: number
  /** A person's v2 socket says a new chat's page is open (prestart.ts); absent: the signal is dropped. Never awaited. */
  prepare?: (memberId: string, chatId: string, pickerId: string) => void
  /** Every change `changed` hears of, after its notice (the prompt's copy reads the hub again on `tools`). Never throws. */
  listsChanged?: (lists: readonly LiveList[]) => void
}

/** The upgrade's answer: refused before any socket, closed at once with a code, or accepted. */
export type OpenAnswer =
  | { refuse: 'unauthorized' }
  | { close: number; reason: string }
  | { accept: SocketAttachment; tags: string[] }

/** The live notices the object's own work sends (`SocketHub` is one): lists changed, a run started. */
export interface LiveNotices {
  /**
   * `about`: the one chat the change concerns, with its owner when that is a person. The owner's sockets are told its id
   * (so they read only that thread again); every other socket is told it concerns none of their chats.
   */
  changed(lists: readonly LiveList[], ownerId: string | null, about?: { chatId: string; ownerId: string | null }): void
  runStarted(runId: string, chatId: string, ownerId: string): void
  /** A run's live frames to its owner's sockets that follow it live; true when one does (`SocketHub.live`). */
  live(runId: string, ownerId: string, frames: readonly LiveFrame[]): boolean
}

/** A stored chat event as `onEvent` gets it (core.ts's `emit`). */
export interface StoredEvent { runId: string; seq: number; atMs: number; chatId: string; event: ChatEvent }

const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })

export class SocketHub implements LiveNotices {
  private readonly d: HubParts
  private readonly burst: number
  private readonly words = new Map<string, LiveWords>()
  /** When a socket that followed the run closed, by run. */
  private readonly gone = new Map<string, number>()
  constructor(parts: HubParts) {
    this.d = parts
    this.burst = parts.burst ?? REPLAY_BURST
  }

  // ---------- authority ----------

  private removed(memberId: string): boolean {
    return this.d.sql.exec("SELECT 1 FROM authority WHERE kind = 'member' AND id = ?", memberId).toArray().length > 0
  }

  /** Why this socket may no longer hold data, as its close code, or null while it may. */
  verdict(att: SocketAttachment, now: number): number | null {
    // Only a person or the smoke member holds a socket (one door). An attachment written before that (an old Inhouse
    // socket that outlived a deploy) is closed, whatever else it says.
    if (att.p.kind !== 'person' && att.p.kind !== 'smoke') return CLOSE_REAUTH
    if (this.removed(att.p.memberId)) return CLOSE_REAUTH
    if (now >= att.leaseEndsMs) return CLOSE_REAUTH
    return null
  }

  private read(ws: HubSocket): SocketAttachment | null {
    const att = ws.deserializeAttachment() as SocketAttachment | null | undefined
    return att && typeof att === 'object' && 'p' in att ? att : null
  }

  private write(ws: HubSocket, att: SocketAttachment) {
    ws.serializeAttachment(att)
  }

  private shut(ws: HubSocket, att: SocketAttachment, code: number) {
    // The object closing a socket (its lease ended, the person lost access): the close code, under the upgrade's request.
    withSpan('socket.close', { 'inhouse.request_id': att.requestId, 'inhouse.close_code': code, 'inhouse.by': 'server' }, () => undefined)
    try {
      this.write(ws, { ...att, runs: {}, closed: true })
    } catch { /* a socket already gone keeps no attachment */ }
    try {
      ws.close(code, 'reauth')
    } catch (err) {
      console.warn({ event: 'socket_close_failed', code, error: err instanceof Error ? err.name : 'unknown' })
    }
  }

  /** Closes the socket when its authority failed; true when it may go on. */
  private stands(ws: HubSocket, att: SocketAttachment): boolean {
    const code = this.verdict(att, this.d.now())
    if (code === null) return true
    this.shut(ws, att, code)
    return false
  }

  // ---------- the upgrade ----------

  /** Route 34's upgrade: the principal header, the browser's `?v=` and the upgrade's request id. */
  open(header: string | null, v: string | null, requestId: string | null = null): OpenAnswer {
    const now = this.d.now()
    let parsed: unknown
    try {
      parsed = header === null ? null : JSON.parse(header)
    } catch {
      parsed = null
    }
    const p = SocketPrincipalSchema.safeParse(parsed)
    if (!p.success) return { refuse: 'unauthorized' }
    // jose accepts a token up to 30 s past `exp`: a sign-in past its end is refused here (p3-w1.md, socket expiry).
    if (p.data.expMs !== null && p.data.expMs < now) return { refuse: 'unauthorized' }
    const version = v !== null && /^\d{1,6}$/.test(v) ? Number(v) : null
    if (version === null || !acceptsChatVersion(version)) return { close: CLOSE_VERSION, reason: 'version' }
    const leaseEndsMs = Math.min(p.data.expMs ?? now + SMOKE_LEASE_MS, now + LEASE_MAX_MS)
    const att: SocketAttachment = { p: p.data, leaseEndsMs, runs: {}, v: version, ...(requestId !== null && REQUEST_ID.test(requestId) ? { requestId } : {}) }
    const code = this.verdict(att, now)
    if (code !== null) {
      // A member the removed set refuses may have been re-invited since (P2 keeps the id): the sweep checks D1 now.
      if (this.removed(p.data.memberId)) this.d.wakeBy(now)
      return { close: code, reason: 'reauth' }
    }
    return { accept: att, tags: [`m:${p.data.memberId}`] }
  }

  /** The request id the socket was opened under, or null (none kept, or no attachment). */
  requestIdOf(ws: HubSocket): string | null {
    return this.read(ws)?.requestId ?? null
  }

  /** The socket was accepted with this attachment: store it and make sure its lease end is checked. */
  accepted(ws: HubSocket, att: SocketAttachment) {
    this.write(ws, att)
    this.d.wakeBy(att.leaseEndsMs)
    this.tellRecent(ws, att)
  }

  /** A socket that just opened hears of the lists told in the last `LIVE_RECENT_MS`: it may have read them before this. */
  private tellRecent(ws: HubSocket, att: SocketAttachment) {
    const since = this.d.now() - LIVE_RECENT_MS
    const heard = new Set(this.d.sql.exec<{ list: string }>('SELECT list FROM live_recent WHERE at_ms >= ? AND owner_id IN (\'\', ?)', since, att.p.memberId).toArray().map(r => r.list))
    const lists = LIVE_LISTS.filter(l => heard.has(l))
    if (lists.length > 0) this.notice([ws], { type: 'changed', lists })
  }

  // ---------- messages ----------

  private send(ws: HubSocket, msg: SocketServerMsg) {
    ws.send(JSON.stringify(msg))
  }

  private frame(att: SocketAttachment, runId: string, chatId: string, seq: number, atMs: number, event: unknown): SocketServerMsg {
    const frame: ChatFrameEnvelope = { v: att.v ?? 1, chatId, runId, seq, at: instant(atMs), event }
    return { type: 'frame', frame }
  }

  /** Sends up to one burst of stored events after the socket's cursor for `runId`, and moves the cursor. */
  private pump(ws: HubSocket, att: SocketAttachment, runId: string, chatId: string) {
    const from = att.runs[runId]
    const rows = this.d.sql.exec<{ seq: number; at_ms: number; json: string }>(
      'SELECT seq, at_ms, json FROM events WHERE run_id = ? AND seq > ? ORDER BY seq LIMIT ?', runId, from, this.burst).toArray()
    for (const r of rows) {
      this.send(ws, this.frame(att, runId, chatId, r.seq, r.at_ms, JSON.parse(r.json)))
      att.runs[runId] = r.seq
    }
  }

  /** A message from the browser: `attach { runId, fromSeq }`, `detach { runId }` or (v2) `prepare { chatId, model }`. */
  async message(ws: HubSocket, raw: string | ArrayBuffer): Promise<void> {
    const att = this.read(ws)
    if (!att || att.closed) return
    if (!this.stands(ws, att)) return
    let parsed: unknown
    try {
      parsed = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw))
    } catch {
      parsed = null
    }
    const msg = SocketClientMsgSchema.safeParse(parsed)
    if (!msg.success) {
      console.warn({ event: 'socket_bad_message' })
      return
    }
    if (msg.data.type === 'prepare') {
      // Only a person's socket opened at the version that sends it; the smoke member and an older socket are ignored.
      if ((att.v ?? 1) >= PREPARE_VERSION && att.p.kind === 'person') this.d.prepare?.(att.p.memberId, msg.data.chatId, msg.data.model)
      return
    }
    const { runId } = msg.data
    if (msg.data.type === 'detach') {
      delete att.runs[runId]
      this.write(ws, att)
      return
    }
    const fromSeq = msg.data.fromSeq
    const run = this.runOf(runId)
    // Another person's run is the same answer as no run (BD11): an Admin's socket included, and another Admin's run.
    if (!run || run.owner_id !== att.p.memberId) return this.refuse(ws, runId, 'not_found')
    if (this.full(att, runId)) return this.refuse(ws, runId, 'rate_limited')
    this.attachNow(ws, att, runId, fromSeq)
  }

  /** Whether following one more run would pass the per-socket bound. */
  private full(att: SocketAttachment, runId: string): boolean {
    const held = new Set(Object.keys(att.runs))
    held.delete(runId)
    return held.size >= MAX_RUNS_PER_SOCKET
  }

  /** The attach's synchronous step (4.2.5): cursor, one burst, then `attached`. */
  private attachNow(ws: HubSocket, att: SocketAttachment, runId: string, fromSeq: number) {
    const run = this.runOf(runId)
    if (!run) return this.refuse(ws, runId, 'not_found')
    // A cursor is never ahead of the run: events up to a `fromSeq` past `last_seq` would otherwise never be sent.
    att.runs[runId] = Math.min(fromSeq, run.last_seq)
    // The attach (or a resume from a later seq) as one short span: where the browser resumed from and where the run is.
    withSpan('socket.attach', {
      'inhouse.request_id': att.requestId, 'inhouse.run_id': runId, 'inhouse.from_seq': fromSeq, 'inhouse.last_seq': run.last_seq, 'inhouse.live': run.state === 'live',
    }, span => markOutcome(span, 'attached', false))
    try {
      this.pump(ws, att, runId, run.chat_id)
      this.send(ws, { type: 'attached', runId, lastSeq: run.last_seq, live: run.state === 'live' })
      const frames = this.held(runId)
      if (frames.length > 0 && (att.v ?? 1) >= LIVE_FRAMES_VERSION && att.runs[runId] === run.last_seq) this.send(ws, { type: 'live', runId, frames })
    } finally {
      this.write(ws, att)
    }
  }

  private refuse(ws: HubSocket, runId: string, code: AgentErrorCode) {
    withSpan('socket.attach', { 'inhouse.request_id': this.requestIdOf(ws) ?? undefined, 'inhouse.run_id': runId }, span => markOutcome(span, code, false))
    this.send(ws, { type: 'refused', runId, code })
  }

  private runOf(runId: string) {
    return this.d.sql.exec<{ chat_id: string; owner_id: string; state: 'live' | 'ended'; last_seq: number }>(
      'SELECT chat_id, owner_id, state, last_seq FROM runs WHERE run_id = ?', runId).toArray()[0] ?? null
  }

  // ---------- fan-out ----------

  /** A chat event was stored (core.ts's `emit`, in its synchronous step). Never throws: one bad socket stops nothing. */
  onEvent(e: StoredEvent) {
    // The same rule as the browser's: any stored event of the turn holds, or comes after, the words so far.
    const held = this.words.get(e.runId)
    if (held !== undefined && 'turnId' in e.event && e.event.turnId === held.turnId) {
      held.state = null
      held.blocks.clear()
    }
    if (e.event.type === 'run.finished') {
      this.words.delete(e.runId)
      this.gone.delete(e.runId)
    }
    for (const ws of this.d.sockets()) {
      try {
        const att = this.read(ws)
        if (!att || att.closed) continue
        const cursor = att.runs[e.runId]
        if (cursor === undefined) continue
        if (!this.stands(ws, att)) continue
        if (cursor === e.seq - 1) {
          this.send(ws, this.frame(att, e.runId, e.chatId, e.seq, e.atMs, e.event))
          att.runs[e.runId] = e.seq
        } else if (cursor < e.seq - 1) {
          // Behind (a replay still paging): catch up from `events` by the cursor, never from a buffer.
          this.pump(ws, att, e.runId, e.chatId)
        } else {
          continue
        }
        this.write(ws, att)
      } catch (err) {
        console.warn({ event: 'socket_send_failed', error: err instanceof Error ? err.name : 'unknown' })
      }
    }
  }

  /**
   * A run's live frames (none: only the question) to its owner's v2 sockets that follow it and are caught up with it.
   * True when at least one socket follows the run that way, or one that did has only just closed. Never throws: one bad
   * socket stops nothing.
   */
  live(runId: string, ownerId: string, frames: readonly LiveFrame[]): boolean {
    const run = this.runOf(runId)
    if (!run) return false
    this.hold(runId, frames)
    const text = frames.length === 0 ? null : JSON.stringify({ type: 'live', runId, frames: [...frames] } satisfies SocketServerMsg)
    let followed = false
    for (const ws of this.d.sockets(`m:${ownerId}`)) {
      try {
        const att = this.read(ws)
        if (!att || att.closed || (att.v ?? 1) < LIVE_FRAMES_VERSION || att.runs[runId] !== run.last_seq) continue
        if (!this.stands(ws, att)) continue
        followed = true
        if (text !== null) ws.send(text)
      } catch (err) {
        console.warn({ event: 'socket_live_failed', error: err instanceof Error ? err.name : 'unknown' })
      }
    }
    return followed || this.d.now() - (this.gone.get(runId) ?? -Infinity) < LIVE_GONE_GRACE_MS
  }

  /** Adds frames to the run's held words: a block grows only at its end, as in the browser (live-words.ts). */
  private hold(runId: string, frames: readonly LiveFrame[]) {
    for (const f of frames) {
      let t = this.words.get(runId)
      if (t === undefined || t.turnId !== f.turnId) {
        t = { turnId: f.turnId, state: null, blocks: new Map() }
        this.words.set(runId, t)
      }
      if (f.kind === 'state') {
        t.state = f
        continue
      }
      const have = t.blocks.get(f.block) ?? ''
      // A gap (frames lost on the way, or a block let go) can't be filled: nothing of the block is kept.
      if (f.offset !== have.length) t.blocks.delete(f.block)
      else t.blocks.set(f.block, have + f.text)
      const size = [...t.blocks.values()].reduce((n, b) => n + b.length, 0)
      if (size > LIVE_WORDS_MAX_CHARS) t.blocks.delete(f.block)
    }
  }

  /** The held words as the frames that bring a new page up to date, each block from its start. */
  private held(runId: string): LiveFrame[] {
    const t = this.words.get(runId)
    if (t === undefined) return []
    const blocks = [...t.blocks].sort(([a], [b]) => a - b).map(([block, text]): LiveFrame => ({ kind: 'text', turnId: t.turnId, block, offset: 0, text }))
    return t.state === null ? blocks : [t.state, ...blocks]
  }

  /** A socket closed from the browser's side: the runs it followed may be followed again in a moment (a reload). */
  closed(ws: HubSocket) {
    const att = this.read(ws)
    if (!att || att.closed || (att.v ?? 1) < LIVE_FRAMES_VERSION) return
    for (const runId of Object.keys(att.runs)) if (this.words.has(runId)) this.gone.set(runId, this.d.now())
  }

  // ---------- live notices ----------

  /**
   * Lists changed: the shared ones to every socket, the person lists to `ownerId`'s (none when there is no owner, such
   * as the system). Each name once; a name outside `LIVE_LISTS` is dropped. `files`: the Library files a write deleted or
   * restored, told with the shared lists: the Library is the whole team's.
   */
  changed(lists: readonly LiveList[], ownerId: string | null, about?: { chatId: string; ownerId: string | null }, files?: FilesMarked) {
    const names = LIVE_LISTS.filter(l => lists.includes(l))
    const shared = names.filter(l => !PERSON_LISTS.includes(l))
    const own: LiveList[] = names.filter(l => PERSON_LISTS.includes(l))
    if (shared.length > 0) {
      if (about === undefined || about.ownerId === null) this.notice(this.d.sockets(), { type: 'changed', lists: shared, ...(files === undefined ? {} : { files }) })
      else {
        const mine = new Set(this.d.sockets(`m:${about.ownerId}`))
        this.notice(this.d.sockets().filter(ws => !mine.has(ws)), { type: 'changed', lists: shared, chats: [] })
        this.notice([...mine], { type: 'changed', lists: shared, chats: [about.chatId] })
      }
    }
    if (own.length > 0 && ownerId !== null) this.notice(this.d.sockets(`m:${ownerId}`), { type: 'changed', lists: own })
    // Kept for the first-open notice; a failed write must not throw into the caller, as a notice never does.
    try {
      this.remember(shared, '')
      if (ownerId !== null) this.remember(own, ownerId)
    } catch (err) {
      console.warn({ event: 'live_recent_failed', error: err instanceof Error ? err.name : 'unknown' })
    }
    this.d.listsChanged?.(names)
  }

  private remember(lists: readonly LiveList[], ownerId: string) {
    const now = this.d.now()
    this.d.sql.exec('DELETE FROM live_recent WHERE at_ms < ?', now - LIVE_RECENT_MS)
    for (const list of lists) this.d.sql.exec('INSERT INTO live_recent (list, owner_id, at_ms) VALUES (?, ?, ?) ON CONFLICT (list, owner_id) DO UPDATE SET at_ms = excluded.at_ms', list, ownerId, now)
  }

  /** A run started: its owner's sockets follow it (another tab, or a chat a question's answer resumed). */
  runStarted(runId: string, chatId: string, ownerId: string) {
    this.notice(this.d.sockets(`m:${ownerId}`), { type: 'run.started', runId, chatId })
  }

  /** One notice to each socket that may still hold data. Never throws: one bad socket stops nothing. */
  private notice(sockets: HubSocket[], msg: SocketServerMsg) {
    const text = JSON.stringify(msg)
    for (const ws of sockets) {
      try {
        const att = this.read(ws)
        if (!att || att.closed) continue
        if (!this.stands(ws, att)) continue
        ws.send(text)
      } catch (err) {
        console.warn({ event: 'socket_notice_failed', type: msg.type, error: err instanceof Error ? err.name : 'unknown' })
      }
    }
  }

  // ---------- revocation ----------

  /** Closes every socket whose authority failed (a member removed, a lease run out). */
  sweep(): { open: number; nextLeaseEndMs: number | null } {
    let open = 0
    let next: number | null = null
    for (const ws of this.d.sockets()) {
      const att = this.read(ws)
      if (!att || att.closed) continue
      if (!this.stands(ws, att)) continue
      open++
      next = next === null ? att.leaseEndsMs : Math.min(next, att.leaseEndsMs)
    }
    return { open, nextLeaseEndMs: next }
  }

  /** How many sockets are open (not closed by the object). */
  openCount(): number {
    return this.d.sockets().filter(ws => {
      const att = this.read(ws)
      return att !== null && !att.closed
    }).length
  }

  /** `onMemberRemoved` (4.10): the set already holds the id, so the sweep closes their sockets. */
  closeMember(_memberId: string) { this.sweep() }
}
