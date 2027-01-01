// The chat socket (route 34): one per tab, opened with the first run followed and closed with the
// last, or kept open while `keep(true)` holds it (live updates, while someone is signed in). Its live notices go to
// `onNotice`; a reconnect after a drop or a lease's end calls `onReopen`, so what was missed is read again. Each followed
// run has a `RunFeed`, so the events leave in order and once whatever the connection does. Plain
// code: the schemas come in through `parts` (loaded with the chunk), the WebSocket through `open`, the timers through
// `after`, so a test drives all three.
//  - after a drop and on every `attached` that says the server holds more than the feed has, the run is attached again
//    from the feed's last contiguous seq (`RunFeed.reattachFrom()`), never from the last frame seen;
//  - a re-attach from the seq the last attach started at, which brought nothing, isn't asked again (no loop);
//  - close codes follow `closeOutcome`: 4401 asks `onReauth` (true: reconnect with the sign-in it holds), 4409 asks for a
//    reload, 1012 and any other drop reconnect with a growing wait;
//  - only a followed run's socket says `held` while it reconnects: one kept open for notices alone reconnects quietly;
//  - an open socket is asked every 25 s whether it is still there (`SOCKET_PING`, answered by the server's runtime). No
//    message of any kind within 10 s means it died without a close (a laptop's sleep, a network change): it is dropped
//    and opened again, which is a reopen, so what was missed is read again. A server from before the heartbeat (a
//    rollback) never answers, and a new socket every 35 s would read every list again each time: so silence drops a socket only
//    when the page's first socket never answered (it may have died before its first answer) or when a ping was
//    answered since the last such drop; the next socket that stays silent from its first ping is left alone. Unless the
//    page was asleep: a timer that comes much later than it was set for (a lid closed, a suspended tab) says the silence is
//    the sleep's, not an older server's, so that socket is dropped whatever the page has heard.
//  - a run's live frames (the words as the model writes them, its state) go straight to the run's `onLive`: never
//    ordered by the feed, never kept, never read again after a drop. The stored events hold every word anyway.
import { SOCKET_PING, SOCKET_PONG } from '../../../../shared/contract/keys'
import { crumb } from '../../../breadcrumbs'
import type { AgentErrorCode, LinkState, LiveFrame, RunFrame } from '../../types'
import { closeOutcome } from './close'
import { RunFeed } from './feed'
import type { FeedParts } from './feed'
import type { FilesMarked } from '../../../../shared/contract/runs'

/** The part of a browser WebSocket this uses. */
export interface SocketLike {
  send(data: string): void
  close(code?: number): void
  onopen: (() => void) | null
  onmessage: ((e: { data: unknown }) => void) | null
  onclose: ((e: { code: number }) => void) | null
}

/**
 * A live notice: lists to read again (names only, this build's own; `chats`: which of this person's chats it concerns, none
 * when it names none; `files`: the Library files a write deleted or restored), or a run of this person's that started.
 */
export type SocketNotice = { type: 'changed'; lists: string[]; chats?: string[] | undefined; files?: FilesMarked | undefined } | { type: 'run.started'; runId: string; chatId: string }

/** What the socket needs from the schemas chunk. */
export interface SocketParts extends FeedParts {
  /** An `attached` or `refused` message, or null for one it can't read (a frame is read by the feed). */
  parseControl(raw: unknown): { type: 'attached'; runId: string; lastSeq: number } | { type: 'refused'; runId: string; code: AgentErrorCode } | null
  /** A live notice, or null for anything else. */
  parseNotice(raw: unknown): SocketNotice | null
  /** A run's live frames, or null for anything else. */
  parseLive(raw: unknown): { runId: string; frames: LiveFrame[] } | null
}

export interface ChatSocketOptions {
  open: () => SocketLike
  parts: () => Promise<SocketParts>
  /** The socket's version reads `prepare` (a new chat's session started ahead); false: `prepare` sends nothing. */
  prepares?: boolean
  /** 4401: the session or the lease ended. Resolves true when the person is still signed in (reconnect), false when not. */
  onReauth: () => Promise<boolean>
  after?: (fn: () => void, ms: number) => unknown
  cancel?: (timer: unknown) => void
  /** The clock the heartbeat reads to tell a sleep from a quiet server (a test moves it on). Milliseconds since any fixed point that keeps counting while the page sleeps. */
  now?: () => number
  /** The heartbeat's own timer (a test moves it on); `cancelBeat` stops one. */
  beatAfter?: (fn: () => void, ms: number) => unknown
  cancelBeat?: (timer: unknown) => void
  /** A live notice arrived. */
  onNotice?: (n: SocketNotice) => void
  /** The socket opened again after a drop or a reauth (never its first open): notices may have been missed. */
  onReopen?: () => void
  /** An open socket ended and the socket is still wanted: nothing is heard until it reopens. */
  onDrop?: () => void
  /** The socket was closed on purpose (nothing keeps it, signed out, a reload asked for). */
  onShut?: () => void
  /** A run can't be followed: the chunk with the schemas didn't load, the socket couldn't open or send, or the server refused the run. `what` is words of ours, `e` carries the detail. */
  onTrouble?: (what: string, e: unknown) => void
}

interface Sub {
  feed: RunFeed
  onFrame: (f: RunFrame) => void
  onRefused?: (code: AgentErrorCode) => void
  onLive?: (frames: LiveFrame[]) => void
  /** The `fromSeq` of the last attach sent, so a re-attach that would repeat it is refused. */
  askedFrom: number | null
}

/** A browser WebSocket to this page's origin (the test build's, under Node: `origin`). */
export function browserSocket(origin: string, version: number): SocketLike {
  const base = (origin || globalThis.location?.origin) ?? ''
  if (!base) throw new Error('No origin to open the chat socket to.')
  return new WebSocket(`${base.replace(/^http/, 'ws')}/api/socket?v=${version}`) as unknown as SocketLike
}

const WAIT_MIN_MS = 500
const WAIT_MAX_MS = 10_000
/** How often an open socket is asked whether it is still there, and how long any message may take to follow. */
export const BEAT_EVERY_MS = 25_000
export const BEAT_WAIT_MS = 10_000
/** A heartbeat timer this much later than it was set for (beyond its own wait) means the page was suspended meanwhile. More than a hidden tab's throttled timers run late (about a minute), so a tab in the background is not taken for one that slept. */
export const SLEPT_MS = 120_000
/** A `prepare` asked before the socket opened is sent when it opens only within this long (a chat's signal counts once per 30 s). */
export const PREPARE_HOLD_MS = 30_000

export class ChatSocket {
  private subs = new Map<string, Sub>()
  private ws: SocketLike | null = null
  private opened = false
  private state: LinkState = 'live'
  private listeners = new Set<(s: LinkState) => void>()
  private timer: unknown = null
  private wait = WAIT_MIN_MS
  private parts: SocketParts | null = null
  private connecting = false
  /** The wait only starts over once the server has answered something on an open socket (an `attached` or a frame): a server that accepts and then closes must not reset it. */
  private settled = false
  /** Reconnects straight after a good reauth in a row without the server settling: only the first is at once. */
  private reauthStreak = 0
  /** A 4401 (or a close before open) is asking the sign-in: nothing connects until it answers. */
  private reauthing = false
  /** Bumped by every close of ours: a socket whose number isn't the current one is a stale one. */
  private epoch = 0
  /** `keep(true)`: open with no run followed too. */
  private kept = false
  /** The socket has opened since our last close, so the next open is a reopen. */
  private openedOnce = false
  /** A `prepare` asked while the socket wasn't open: the newest one, sent when it opens if it is still fresh. */
  private heldPrepare: { chatId: string; model: string; at: number } | null = null
  /** The heartbeat's pending timer, and whether anything arrived since the last ping. */
  private beatTimer: unknown = null
  private heard = false
  /** The server has answered a ping since the last socket dropped for its silence: only then does silence mean a dead socket. */
  private answers = false
  /** A socket was dropped for a ping no server on this page has ever answered: the next such silence is an older server's. */
  private probed = false
  private readonly o: ChatSocketOptions
  constructor(o: ChatSocketOptions) { this.o = o }

  /** Whether the socket should be open: a run is followed, or it is kept. */
  private wanted(): boolean { return this.kept || this.subs.size > 0 }
  /** `held` is a followed run's word: a socket kept for notices alone reconnects without it. */
  private hold() { if (this.subs.size > 0) this.setLink('held') }

  /** Keeps the socket open with no run followed (true), or lets it close with the last run (false). */
  keep(on: boolean): void {
    this.kept = on
    if (on) void this.ensure()
    else if (this.subs.size === 0) this.shut()
  }

  link = (): LinkState => this.state
  onLink = (l: (s: LinkState) => void): (() => void) => { this.listeners.add(l); return () => { this.listeners.delete(l) } }
  private setLink(s: LinkState) {
    if (this.state === s) return
    this.state = s
    this.listeners.forEach(l => l(s))
  }

  /** Follows a run from after `fromSeq`. A second attach of the same run replaces the first. Returns the detach. */
  attach(runId: string, onFrame: (f: RunFrame) => void, fromSeq = 0, onRefused?: (code: AgentErrorCode) => void, onLive?: (frames: LiveFrame[]) => void): () => void {
    // The page can't read this server: nothing is followed until a reload.
    if (this.state === 'reload') return () => undefined
    const sub: Sub = { feed: new RunFeed(runId, { accepts: v => this.parts?.accepts(v) ?? false, parseEvent: r => this.parts?.parseEvent(r) ?? null, logSkip: s => this.parts?.logSkip?.(s) }, fromSeq), onFrame, askedFrom: null }
    if (onRefused) sub.onRefused = onRefused
    if (onLive) sub.onLive = onLive
    this.subs.set(runId, sub)
    crumb('run.attach', { id: runId })
    // A socket that is open follows the new run at once; one that isn't attaches every run when it opens.
    if (this.ws && this.opened) this.attachFrom(runId, sub, sub.feed.contiguous)
    void this.ensure()
    return () => this.detach(runId, sub)
  }

  private detach(runId: string, sub: Sub) {
    if (this.subs.get(runId) !== sub) return
    this.subs.delete(runId)
    crumb('run.detach', { id: runId })
    if (this.ws && this.opened) this.sendMsg({ type: 'detach', runId })
    if (!this.wanted()) this.shut()
  }

  /**
   * A new chat's page is open: says so on a socket whose version reads it. On a socket that isn't open yet (a page just
   * loaded: the socket opens after the app's first reads) the newest one is held and goes when the socket opens, if it
   * is still within `PREPARE_HOLD_MS`; never opens a socket itself. True: sent, or held for the open.
   */
  prepare(chatId: string, model: string): boolean {
    if (this.o.prepares !== true) return false
    if (!this.ws || !this.opened) {
      this.heldPrepare = { chatId, model, at: (this.o.now ?? Date.now)() }
      return true
    }
    return this.sendMsg({ type: 'prepare', chatId, model })
  }

  /** The socket opened: a held `prepare` goes now, unless it waited too long (the page may have moved on). */
  private sendHeldPrepare() {
    const held = this.heldPrepare
    this.heldPrepare = null
    if (held !== null && (this.o.now ?? Date.now)() - held.at <= PREPARE_HOLD_MS) this.sendMsg({ type: 'prepare', chatId: held.chatId, model: held.model })
  }

  /** Sign out: the socket closes first, and nothing reconnects. */
  close(): void {
    this.subs.clear()
    this.kept = false
    this.heldPrepare = null
    this.shut()
  }

  private stopBeat() {
    if (this.beatTimer !== null) { (this.o.cancelBeat ?? clearTimeout)(this.beatTimer as never); this.beatTimer = null }
  }
  /** Waits, pings, and waits for anything to arrive: silence means the socket is dead, whatever it says. */
  private beat(ws: SocketLike) {
    const later = this.o.beatAfter ?? ((fn, t) => setTimeout(fn, t))
    const now = this.o.now ?? Date.now
    this.stopBeat()
    const askedAt = now()
    this.beatTimer = later(() => {
      if (this.ws !== ws) return
      // The ping's own timer came long after it was set: the page was asleep, and what follows is the sleep's silence.
      const slept = now() - askedAt > BEAT_EVERY_MS + SLEPT_MS
      this.heard = false
      try { ws.send(SOCKET_PING) } catch (e) { console.warn('Inhouse: could not send on the chat socket.', e) }
      const waitedFrom = now()
      this.beatTimer = later(() => {
        if (this.ws !== ws) return
        if (this.heard) { this.beat(ws); return }
        const asleep = slept || now() - waitedFrom > BEAT_WAIT_MS + SLEPT_MS
        // Never answered on this page: an older server or a dead socket, and one socket can't tell which. The first
        // such silence is taken for a dead socket (dropped below, once); a second socket just as silent is the older
        // server: it stays and isn't asked again, and each later one asks once more.
        if (!asleep && !this.answers && this.probed) { this.beatTimer = null; return }
        this.probed = true
        // An answer heard so far says nothing about the next socket's server (one rolled back under an open tab never
        // answers again): the next socket earns its own, or stays.
        this.answers = false
        // Dead without a close: dropped here, then handled as any other drop (reconnect, reopen, catch up).
        ws.onopen = ws.onmessage = ws.onclose = null
        try { ws.close() } catch { /* already closed */ }
        this.closed(1006)
      }, BEAT_WAIT_MS)
    }, BEAT_EVERY_MS)
  }

  private shut() {
    this.epoch++
    this.stopBeat()
    if (this.timer !== null) { (this.o.cancel ?? clearTimeout)(this.timer as never); this.timer = null }
    const ws = this.ws
    this.ws = null; this.opened = false; this.connecting = false; this.wait = WAIT_MIN_MS; this.settled = false; this.reauthStreak = 0; this.reauthing = false; this.openedOnce = false
    if (ws) { ws.onopen = ws.onmessage = ws.onclose = null; try { ws.close(1000) } catch { /* already closed */ } }
    if (this.state === 'held') this.setLink('live')
    this.o.onShut?.()
  }

  private async ensure() {
    if (this.ws || this.connecting || this.timer !== null || this.reauthing) return
    this.connecting = true
    const epoch = this.epoch
    try { this.parts ??= await this.o.parts() } catch (e) {
      this.connecting = false
      console.error('Inhouse: the schemas chunk did not load, so no answer can be followed.', e)
      crumb('socket.error')
      this.o.onTrouble?.('the schemas chunk did not load, so no answer can be followed', e)
      return
    }
    this.connecting = false
    // Closed (or every run detached, and nothing keeps it) while the chunk loaded.
    if (epoch !== this.epoch || !this.wanted() || this.ws) return
    this.connect()
  }

  private connect() {
    const epoch = this.epoch
    let ws: SocketLike
    try { ws = this.o.open() } catch (e) {
      console.warn('Inhouse: could not open the chat socket.', e)
      crumb('socket.error')
      this.o.onTrouble?.('could not open the chat socket', e)
      this.drop()
      return
    }
    this.ws = ws
    this.opened = false
    ws.onopen = () => {
      if (epoch !== this.epoch) return
      this.opened = true
      this.settled = false
      crumb('socket.open')
      this.setLink('live')
      // Every run still followed is attached again from where its feed is contiguous.
      for (const [runId, sub] of this.subs) this.attachFrom(runId, sub, sub.feed.reattachFrom())
      this.sendHeldPrepare()
      if (this.openedOnce) this.o.onReopen?.()
      this.openedOnce = true
      this.beat(ws)
    }
    ws.onmessage = e => { if (epoch === this.epoch) this.message(e.data) }
    ws.onclose = e => { if (epoch === this.epoch) this.closed(e.code) }
  }

  private sendMsg(m: { type: 'attach'; runId: string; fromSeq: number } | { type: 'detach'; runId: string } | { type: 'prepare'; chatId: string; model: string }): boolean {
    try { this.ws?.send(JSON.stringify(m)) } catch (e) {
      console.warn('Inhouse: could not send on the chat socket.', e)
      crumb('socket.error')
      this.o.onTrouble?.('could not send on the chat socket', e)
      return false
    }
    return true
  }
  private attachFrom(runId: string, sub: Sub, fromSeq: number) {
    sub.askedFrom = fromSeq
    this.sendMsg({ type: 'attach', runId, fromSeq })
  }

  private message(data: unknown) {
    this.heard = true
    if (data === SOCKET_PONG) { this.answers = true; return }
    let raw: unknown
    try { raw = JSON.parse(typeof data === 'string' ? data : new TextDecoder().decode(data as ArrayBuffer)) } catch { return }
    if (typeof raw !== 'object' || raw === null) return
    const m = raw as Record<string, unknown>
    if (!this.settled && (m.type === 'frame' || m.type === 'attached' || m.type === 'changed' || m.type === 'run.started')) { this.settled = true; this.wait = WAIT_MIN_MS; this.reauthStreak = 0 }
    if (m.type === 'frame') return this.frame(m.frame)
    if (m.type === 'live') {
      const l = this.parts?.parseLive(raw)
      if (l) this.subs.get(l.runId)?.onLive?.(l.frames)
      return
    }
    const n = this.parts?.parseNotice(raw)
    if (n) { this.o.onNotice?.(n); return }
    const c = this.parts?.parseControl(raw)
    if (!c) return
    const sub = this.subs.get(c.runId)
    if (!sub) return
    if (c.type === 'refused') {
      this.o.onTrouble?.('the server refused to follow the run', Object.assign(new Error('The server refused the run.'), { code: c.code }))
      this.subs.delete(c.runId)
      sub.onRefused?.(c.code)
      if (!this.wanted()) this.shut()
      return
    }
    // The server holds more than the feed has (a long replay comes 500 frames at a time, or frames were lost): again from the last contiguous seq.
    if (sub.feed.contiguous < c.lastSeq) {
      const from = sub.feed.reattachFrom()
      if (from !== sub.askedFrom) this.attachFrom(c.runId, sub, from)
    }
  }

  private frame(raw: unknown) {
    const runId = typeof raw === 'object' && raw !== null ? (raw as { runId?: unknown }).runId : undefined
    const sub = typeof runId === 'string' ? this.subs.get(runId) : undefined
    if (!sub) return
    const r = sub.feed.push(raw)
    for (const out of r.out) {
      if (out.kind === 'reload') { this.reload(); return }
      sub.onFrame({ runId: out.runId, seq: out.seq, at: out.at as RunFrame['at'], event: out.event })
    }
    if (r.reattachFrom !== null && this.subs.get(sub.feed.runId) === sub) this.attachFrom(sub.feed.runId, sub, r.reattachFrom)
  }

  private reload() {
    this.setLink('reload')
    this.subs.clear()
    this.kept = false
    this.shut()
  }

  private closed(code: number) {
    this.stopBeat()
    const wasOpen = this.opened
    this.ws = null; this.opened = false
    // A close before the socket opened is the connection failing, not an open one ending.
    crumb(wasOpen ? 'socket.close' : 'socket.error', { n: code })
    const out = closeOutcome(code)
    if (!this.wanted()) { this.shut(); return }
    if (wasOpen && out.kind !== 'reload') this.o.onDrop?.()
    switch (out.kind) {
      case 'reload': this.reload(); return
      case 'reauth': this.askSignIn(true); return
      // A close before the socket ever opened may be the upgrade refused for an expired sign-in (a 401 the browser reports as 1006): ask.
      case 'reconnect': if (!wasOpen) { this.askSignIn(false); return } this.drop(); return
      case 'held': this.drop(); return
    }
  }

  /** Asks whether the person is still signed in. No: the signed-out state. Yes: connect again (`first` and nothing reconnected at once since the server last settled: at once; else with the growing wait). */
  private askSignIn(first: boolean) {
    this.hold()
    this.reauthing = true
    const epoch = this.epoch
    void this.o.onReauth().then(ok => {
      if (epoch !== this.epoch) return
      this.reauthing = false
      if (!ok) { this.subs.clear(); this.kept = false; this.shut(); this.setLink('live'); return }
      if (first && this.reauthStreak === 0) { this.reauthStreak++; this.drop(0) } else this.drop()
    }, () => { if (epoch === this.epoch) { this.reauthing = false; this.drop() } })
  }

  /** Waits, then connects again (the wait grows to 10 s while it keeps failing). */
  private drop(ms?: number) {
    this.hold()
    const at = ms ?? this.wait
    // An immediate reconnect leaves the wait where it is; a real wait doubles it for the next.
    if (ms === undefined) this.wait = Math.min(this.wait * 2, WAIT_MAX_MS)
    const epoch = this.epoch
    this.timer = (this.o.after ?? ((fn, t) => setTimeout(fn, t)))(() => {
      this.timer = null
      if (epoch === this.epoch && this.wanted() && !this.ws) this.connect()
    }, at)
  }
}
