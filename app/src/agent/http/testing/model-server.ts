// A small server that holds the truth of one list, for the any-order property (answers-in-any-order.property.test.ts).
// A request reaches it at one moment and its answer reaches the tab at another, and the caller picks both, so answers
// cross in every way they can on a real line. What it does is told in words (`log`), so a failure reads as a story.
import type { RefreshList } from '../../types'
import routesSource from '../../../../server/routes.ts?raw'
import { NOT_FOUND } from '../../../../shared/contract/error-codes'
import type { HttpAgent } from '../client'
import type { SocketLike } from '../stream/socket'
import { iso, reads, record } from './fake-server'

/** One record as the server holds it. Every list says what it needs with one switch and one text. */
export interface Rec { id: string; rev: number; gone: boolean; on: boolean; text: string }
export type Body = Record<string, unknown>
/** One thing a person can do to a record: through this tab (`tab`), or anywhere else (the server just has it done). */
export interface Write {
  /** As server/routes.ts has it: "PUT /api/chats/:id/title". The lists its notice names are read from there. */
  route: string
  /** A request's body from any number; the same body goes to `tab`. */
  body: (n: number) => Body
  words: (b: Body) => string
  set: (b: Body) => Partial<Rec>
  tab: (agent: HttpAgent, id: string, b: Body) => Promise<unknown>
  /** The answer (and a conflict's `current`) is every record asked for, in `items`. */
  batch?: true
  /** It makes the record when there is none, and changes nothing when there is. */
  makes?: true
  /** The records it is for, when it isn't all of them. */
  only?: readonly string[]
}
/** What the tab shows of one record. `rev`: the revision shown, for a list that carries it. */
export interface Shown { id: string; says: string; rev?: number }
export interface List<R extends RefreshList = RefreshList> {
  noun: string
  /** The state its page waits on. */
  resource: R
  seed: readonly Rec[]
  /** Its reads, by route. No answer: 404. */
  reads: Record<string, (recs: readonly Rec[], id: string, query: URLSearchParams) => unknown>
  /** A delete and its Undo come first: the likeliest picks. */
  writes: readonly Write[]
  /** A record as a write answers it. */
  one: (r: Rec) => unknown
  /** What its pages do besides reading the list again. */
  pages?: Record<string, (agent: HttpAgent, id: string) => Promise<unknown> | void>
  /** Its page says when a read it asked for failed, over what it shows. */
  tellsFailure?: true
  /** All its writes leave one after the other, whichever record they are about. */
  oneLane?: true
  /** A read that lands late may put an older revision back until the next read. */
  readsMayGoBack?: true
  /** Its page comes on screen (a list only its open page keeps fresh). */
  open?: (agent: HttpAgent) => void
  /** Reads what `shown` says is "deleted": a side read only when a person looks there. */
  trash?: (agent: HttpAgent) => Promise<unknown>
  /** A deleted record can still be written to (404 for any other list). */
  writesDeleted?: true
  /** A delete of what is deleted, or a restore of what is live: 404 when this isn't given. */
  repeats?: 'change nothing' | 'conflict'
  shown: (agent: HttpAgent) => Shown[]
  /** What a tab in step with the server shows, by what it was told of (`ModelServer.heard`, `unsure`). */
  truth: (recs: readonly Rec[], agent: HttpAgent, heard: ReadonlySet<string>, unsure?: ReadonlySet<string>) => Omit<Shown, 'rev'>[]
}

/** A write this tab sent, for one record. `failedStart`: it was to make the record, and wasn't answered with it. */
export interface Sent { id: string; words: string; makes?: true; failedStart?: true }

/** How a request ends: answered, refused for a fault of the server's, or lost on the way there or on the way back. */
export type Fate = 'answered' | 'fails' | 'lost on the way there' | 'lost on the way back'

const RECENT_MS = 30_000
/** The lists the server's own route table says `route` changes. */
function changesOf(route: string): string[] {
  const [method, pattern] = route.split(' ')
  const line = routesSource.split('\n').find(l => l.includes(`method: '${method}', pattern: '${pattern}',`))
  const names = line && /changes: \[([^\]]*)\]/.exec(line)?.[1]
  if (!names) throw new Error(`server/routes.ts names no lists for ${route}`)
  return [...names.matchAll(/'([^']+)'/g)].map(m => m[1]!)
}
/** `route`'s `:id` in this request, '' for a route without one, null for another route. */
function matches(route: string, method: string, path: string): string | null {
  const [m, pattern] = route.split(' ')
  const hit = m === method ? new RegExp(`^${pattern!.replace(/:\w+/, '([^/]+)')}$`).exec(path) : null
  return hit && (hit[1] ?? '')
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })

export class ModelServer {
  readonly log: string[] = []
  readonly recs: Rec[]
  /** Every version each record has had, oldest first. */
  readonly versions = new Map<string, Rec[]>()
  /** What can happen next: a request reaching the server, its answer reaching the tab, the socket opening. */
  private pending: ((fate: Fate, slow?: boolean) => void)[] = []
  /** Answers on a slow line: they arrive when nothing else is left to happen. */
  private late: ((fate: Fate) => void)[] = []
  /** Notices on the open socket, in order: a socket never reorders. */
  private notices: string[][] = []
  private told = new Map<string, number>()
  private ws: SocketLike | null = null
  private open = false
  /** The records some answer told the tab of. */
  readonly heard = new Set<string>()
  /** Those only a read that a write of this tab crossed told it of: the client drops most of these reads. */
  readonly unsure = new Set<string>()
  /** This tab's sent writes, one entry a record, until the answer is in or lost (then in `answered`, for the caller to take off). */
  readonly out: Sent[] = []
  readonly answered: Sent[] = []
  /** How many of this tab's writes are over. */
  private finished = 0
  /** A read failed: the tab keeps what it shows until its next notice or catch-up, by design. */
  readFailed = false
  /** Requests the model has no answer for. The client would take one for being offline, so the test fails on them. */
  readonly unknown: string[] = []
  /** The last thing to happen was a read's answer arriving. */
  readArrived = false
  clock = 1_000_000
  private readonly list: List
  private readonly readsFail: boolean
  private readonly changes: Map<string, string[]>
  /** Every other read. The brand has its time zone set, as a real one has: without it each render asks the machine for its own, slowly. */
  private readonly rest: Record<string, { body?: unknown }> = {
    ...reads(), 'GET /api/settings/brand': { body: { items: [record('g:tz', 'UTC', 1)] } },
    'GET /api/tools': { body: { connected: [], channels: [], beingConnected: [], lastRead: { default: iso(1000) }, catalog: [], connection: {}, setup: {}, readDone: 0, details: {} } },
  }
  /** `readsFail`: a read can fail or be lost too, not only a write. */
  constructor(list: List, readsFail: boolean) {
    this.list = list
    this.readsFail = readsFail
    this.recs = list.seed.map(r => ({ ...r }))
    for (const r of this.recs) this.versions.set(r.id, [{ ...r }])
    this.changes = new Map(list.writes.map(w => [w.route, changesOf(w.route)]))
  }

  name(id: string): string {
    const at = this.recs.findIndex(r => r.id === id)
    return `${this.list.noun} ${at < 0 ? this.recs.length + 1 : at + 1}`
  }

  // ---------- the tab's side ----------

  readonly fetch: typeof globalThis.fetch = (input, init) => {
    const url = new URL(String(input), 'http://x.test')
    const path = decodeURIComponent(url.pathname)
    const method = init?.method ?? 'GET'
    const body = (typeof init?.body === 'string' ? JSON.parse(init.body) : {}) as Body
    for (const [route, answer] of Object.entries(this.list.reads)) {
      const id = matches(route, method, path)
      if (id === null) continue
      return this.send(`the read of ${path}${url.search}`, true, () => {
        const found = answer(this.recs, id, url.searchParams)
        return found === undefined ? json(404, { error: { code: NOT_FOUND } }) : json(200, found)
      })
    }
    for (const w of this.list.writes) {
      const id = matches(w.route, method, path)
      if (id === null || (w.only && !w.only.includes(id))) continue
      const items = (body.items ?? []) as { id: string; ifRev: number }[]
      const one = body.ifRev ?? url.searchParams.get('ifRev')
      const asked = id !== '' ? [id] : typeof body.id === 'string' ? [body.id] : (body.ids as string[] | undefined) ?? items.map(i => i.id)
      const revs = asked.map(a => items.find(i => i.id === a)?.ifRev ?? (one === null || one === undefined ? null : Number(one)))
      const sent = asked.map((a): Sent => ({ id: a, words: w.words(body), ...(w.makes ? { makes: true } : {}) }))
      this.out.push(...sent)
      return this.send(`this tab's "${w.words(body)}" of ${asked.map(a => this.name(a)).join(' and ')}`, false, () => this.write(w, asked, revs, body), ok => {
        this.finished++
        if (w.makes && !ok) for (const s of sent) s.failedStart = true
        this.answered.push(...sent)
      })
    }
    const known = this.rest[`${method} ${path}${url.search}`]
    if (!known) this.unknown.push(`${method} ${path}${url.search}`)
    return Promise.resolve(known ? json(200, known.body) : json(404, {}))
  }

  private send(words: string, read: boolean, handle: () => Response, over: (ok: boolean) => void = () => {}): Promise<Response> {
    return new Promise((resolve, reject) => {
      const lost = () => { over(false); reject(new TypeError('fetch failed')) }
      const { finished } = this
      this.pending.push((drawn, slow) => {
        const line = slow ? this.late : this.pending
        const fate = read && !this.readsFail ? 'answered' : drawn
        if (read && fate !== 'answered') this.readFailed = true
        if (fate === 'lost on the way there') { this.log.push(`${words} is lost before the server has it`); lost(); return }
        const answer = fate === 'fails' ? json(500, { error: { code: 'unknown' } }) : handle()
        this.log.push(`the server answers ${words} with ${answer.status}`)
        if (fate === 'lost on the way back') line.push(() => { this.log.push(`the answer to ${words} is lost`); lost() })
        else line.push(() => { this.log.push(`the answer to ${words} arrives (${answer.status})`); this.readArrived = read; this.hears(answer.clone(), !read || (this.finished === finished && this.out.length === 0)); over(answer.ok); resolve(answer) })
      })
    })
  }

  private hears(answer: Response, surely: boolean): void {
    // A read that arrives while a new record's start is still out is noted by the client even when the read is dropped.
    const starting = new Set(this.out.filter(o => o.makes && !this.answered.includes(o)).map(o => o.id))
    void answer.text().then(t => {
      for (const { id } of this.recs) if (t.includes(`"${id}"`)) {
        if (surely || starting.has(id)) this.unsure.delete(id); else if (!this.heard.has(id)) this.unsure.add(id)
        this.heard.add(id)
      }
    })
  }

  readonly openSocket = (): SocketLike => {
    const ws: SocketLike = { send: () => undefined, close: () => undefined, onopen: null, onmessage: null, onclose: null }
    this.ws = ws
    this.pending.push(() => {
      this.log.push("the tab's socket opens")
      this.open = true
      ws.onopen?.()
      // As server/do/brand-agent/sockets.ts `tellRecent`: a socket that opens hears what changed in the last 30 seconds.
      const recent = [...this.told].filter(([, at]) => this.clock - at <= RECENT_MS).map(([l]) => l)
      if (recent.length > 0) this.notices.push(recent)
    })
    return ws
  }
  /** The socket's reconnect timer. */
  readonly after = (fn: () => void) => { this.pending.push(() => { this.clock += RECENT_MS + 1; fn() }) }

  // ---------- the server's side ----------

  private write(w: Write, ids: readonly string[], revs: readonly (number | null)[], body: Body): Response {
    const found = ids.map(id => this.recs.find(r => r.id === id))
    if (!w.makes) {
      const { gone } = w.set(body)
      const { repeats, writesDeleted } = this.list
      if (found.some(r => !r || (gone === undefined ? r.gone && !writesDeleted : r.gone === gone && !repeats))) return json(404, { error: { code: NOT_FOUND } })
      if (found.some((r, i) => (revs[i] !== null && revs[i] !== r!.rev) || (repeats === 'conflict' && r!.gone === gone))) return json(409, { error: { code: 'conflict', current: this.answer(w, found as Rec[]) } })
    }
    return json(200, this.answer(w, this.apply(w, ids, body)))
  }
  private answer(w: Write, recs: Rec[]): unknown { return w.batch ? { items: recs.map(this.list.one) } : this.list.one(recs[0]!) }
  private apply(w: Write, ids: readonly string[], body: Body): Rec[] {
    const done = ids.map(id => {
      const have = this.recs.find(r => r.id === id)
      if (have) return w.makes || have.gone === w.set(body).gone ? have : Object.assign(have, w.set(body), { rev: have.rev + 1 })
      const made: Rec = { id, rev: 1, gone: false, on: false, text: '', ...w.set(body) }
      this.recs.push(made)
      return made
    })
    for (const r of done) { const had = this.versions.get(r.id) ?? []; if (had.at(-1)?.rev !== r.rev) this.versions.set(r.id, [...had, { ...r }]) }
    const lists = this.changes.get(w.route)!
    for (const l of lists) this.told.set(l, this.clock)
    if (this.open) this.notices.push(lists)
    return done
  }

  /** A change made anywhere but in this tab. */
  elsewhere(w: Write, id: string, body: Body): void {
    const have = this.recs.find(r => r.id === id)
    const gone = w.set(body).gone
    // Nobody renames what is deleted, or deletes it twice.
    if (w.makes ? have : !have || (gone === undefined ? have.gone : have.gone === gone)) return
    this.log.push(`someone else: "${w.words(body)}" of ${this.name(id)}`)
    this.apply(w, [id], body)
  }
  dropSocket(): void {
    if (!this.open) return
    this.log.push(`the socket drops${this.notices.length > 0 ? `, ${this.notices.length} notices lost` : ''}`)
    this.open = false
    this.notices = []
    this.ws?.onclose?.({ code: 1006 })
  }

  // ---------- time ----------

  /** How many things can happen next. */
  get waiting(): number { return this.pending.length }
  /** The server acts now on what was sent since `waiting` was `from`, and the answers come last. */
  stall(from: number, fate: Fate): void { for (const p of this.pending.splice(from)) p(fate, true) }

  /** One of the things that can happen next, happens (-1: the newest). False when there is nothing left. */
  next(pick: number, fate: Fate): boolean {
    if (this.pending.length + this.notices.length === 0) this.pending.push(...this.late.splice(0, 1))
    const n = this.pending.length + (this.notices.length > 0 ? 1 : 0)
    if (n === 0) return false
    this.readArrived = false
    const at = pick < 0 ? n - 1 : pick % n
    if (at < this.pending.length) { this.pending.splice(at, 1)[0]!(fate); return true }
    const lists = this.notices.shift()!
    this.log.push(`the notice "changed: ${lists.join(', ')}" arrives`)
    this.ws?.onmessage?.({ data: JSON.stringify({ type: 'changed', lists }) })
    return true
  }
}
