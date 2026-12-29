// The two ways a person sees a chat, for the test that holds them equal (reload.property.test.ts): a tab that follows the
// chat's runs over its socket, and the stored thread a reload reads. Both use the browser's own code (src/screens/chat and
// the frame feed); only the store's wiring around it is written again here, as short as it goes, since the store itself
// needs a page. What each shows is put in one plain shape (`Seen`), so the test compares like with like.
import { env } from 'cloudflare:workers'
import { ChatPageSchema } from '../../../shared/contract/chats.ts'
import type { ChatPage } from '../../../shared/contract/chats.ts'
import { ChatEventSchema, acceptsChatVersion } from '../../../shared/contract/runs.ts'
import type { TurnFile } from '../../../shared/contract/runs.ts'
import type { StepsSummary } from '../../../shared/contract/trace.ts'
import { stepsSummaryOf } from '../../../shared/steps-summary.ts'
import { RunFeed } from '../../../src/agent/http/stream/feed'
import type { ChatMessage, Job } from '../../../src/agent/types'
import { helpersCounted, helpersOf, helpersOfTrace, helpersSettled, stoppedTurn } from '../../../src/screens/chat/helpers'
import type { HelperInfo } from '../../../src/screens/chat/helpers'
import { jobShown } from '../../../src/screens/chat/job-status'
import { eachFileOnce, mergeHistory, upsert } from '../../../src/screens/chat/notes'
import { isFailedStep } from '../../../src/screens/chat/step-data'
import { historyMessages } from '../../../src/screens/chat/turn-text'
import { emptyView, filesOfTurns, imageCallsOf, reduce } from '../../../src/screens/chat/view'
import { placesOf, type Place } from '../../../src/screens/chat/made-images'
import type { ChatView } from '../../../src/screens/chat/view'
import { getChat } from '../../api/chats.ts'
import { ctx, personPrincipal } from '../../db/test-support.ts'
import { openStores } from '../../db/stores.ts'
import type { FakeSocket } from '../../do/brand-agent/testing/fake-socket.ts'
import type { HandlerContext } from '../../routes.ts'
import type { Harness } from './core-harness.ts'

const stores = openStores(env)

/** Whose chat it is, for the socket and the reads. */
export interface Chat { h: Harness; id: string; owner: string }

// ---------- the stored thread ----------

export interface Stored {
  messages: ChatMessage[]
  files: TurnFile[]
  steps: Record<string, StepsSummary>
  cards: Record<string, string>
  runs: ChatPage['runs']
  job: Job | null
}

const pageOf = async ({ h, id, owner }: Chat, cursor: string | null): Promise<ChatPage> => {
  const path = `/api/chats/${id}${cursor === null ? '' : `?cursor=${encodeURIComponent(cursor)}`}`
  const { c } = ctx(stores, personPrincipal(owner, 'member'), { path, params: { id }, nowMs: h.clock.now })
  // The route asks the BrandAgent by name: here that is the harness's engine (index.ts `chatOpen` is these two reads).
  const agent = { chatOpen: async (chat: string, scope: { owner: string }, before: number | null, rows: number) => ({ runs: h.core.chatRuns([chat]), steps: h.core.chatSteps(chat, scope, before, rows) }) }
  const res = await getChat({ ...c, env: { ...env, BRAND_AGENT: { getByName: () => agent } }, ctx: {} } as unknown as HandlerContext)
  if (res.status !== 200) throw new Error(`the chat's page answered ${res.status}: ${await res.text()}`)
  return ChatPageSchema.parse(await res.json())
}

/** Every page of the chat, as the browser puts them together: the newest on opening, each older one in front of it. */
export async function readStored(chat: Chat): Promise<Stored> {
  const out: Stored = { messages: [], files: [], steps: {}, cards: {}, runs: [], job: chat.h.core.chatJob(chat.id) }
  let cursor: string | null = null
  do {
    const page: ChatPage = await pageOf(chat, cursor)
    const sorted = [...page.messages].sort((a, b) => a.pos - b.pos)
    out.messages = [...historyMessages(sorted), ...out.messages]
    out.files = eachFileOnce([...page.files, ...out.files])
    if (cursor === null) out.runs = page.runs
    for (const m of page.messages) {
      if (m.role !== 'agent') continue
      if (m.steps !== undefined) out.steps[m.trace] = m.steps
      // A question still open isn't among the page's cards: its card says so by asking (`ChatPageCardsSchema`).
      if (m.part.type === 'question') out.cards[m.part.questionId] = 'open'
    }
    for (const a of page.cards?.actions ?? []) out.cards[a.id] = a.state
    for (const q of page.cards?.settledQuestions ?? []) out.cards[q.id] = [q.state, q.answer].join(' ').trim()
    cursor = page.nextCursor
  } while (cursor !== null)
  return out
}

/** What makes the job's card read the job again: its own events, and a turn or a run that started or ended. */
const jobKey = (v: ChatView): string => `${v.job?.jobId} ${v.job?.state} ${v.live} ${v.openRuns.length}`

/**
 * The thread read in pages of `size`, newest first: each answer whose page didn't say its turn's steps, by turn. A page
 * is cut by its rows and the steps by the turns that hold them, so every cut has to agree, whatever the page's size.
 */
export async function answersWithoutSteps({ h, id, owner }: Chat, size: number): Promise<string[]> {
  const out: string[] = []
  let before: number | null = null
  do {
    const page = await stores.chats.page(id, owner, before, size)
    if (page === null) throw new Error(`${id} has no page`)
    const steps = h.core.chatSteps(id, { owner }, before, size)
    for (const m of page.messages) if (m.role === 'agent' && !Object.hasOwn(steps, m.trace)) out.push(m.trace)
    before = page.next
  } while (before !== null)
  return out
}

/** One card's state as the card reads it: when it is first drawn, and again when the chat says it changed. */
async function readCard(id: string): Promise<string> {
  if (id.startsWith('q_')) {
    const q = await stores.questions.get(id)
    return q === null ? 'none' : q.state === 'open' ? 'open' : [q.state, q.answer].join(' ').trim()
  }
  const row = await env.DB.prepare('SELECT state FROM outbox_actions WHERE id = ?').bind(id).first<{ state: string }>()
  return row?.state ?? 'none'
}

// ---------- a tab ----------

/**
 * A tab on the chat. Opened before anything happened it only ever has the live stream; opened later it reads the stored
 * thread first and then follows the runs the page names, each from its first event, as store.ts `followRuns` does.
 */
export class Tab {
  view: ChatView = emptyView()
  /** What the live stream brought, each message where it first came. */
  streamed: ChatMessage[] = []
  history: Stored | null = null
  cards: Record<string, string> = {}
  /** The job as the server last told this tab, read when the job's card reads it (JobStatus.tsx). */
  private job: Job | null = null
  /** Events the browser's schema couldn't read: it skips them, so the person never sees them. */
  readonly unread: string[] = []
  private feed: RunFeed | null = null
  private following: string | null = null
  private later: string[] = []
  private readonly ws: FakeSocket
  private readonly chat: Chat
  readonly name: string
  constructor(chat: Chat, name: string) {
    this.chat = chat
    this.name = name
    const { ws } = chat.h.connect({ kind: 'person', memberId: chat.owner, role: 'member', expMs: 4_200_000_000_000 }, '2')
    if (ws === null) throw new Error('the socket was refused')
    this.ws = ws
  }

  /** Reads the stored thread and follows what is still running: a reload. */
  async reload(): Promise<this> {
    this.history = await readStored(this.chat)
    this.cards = { ...this.history.cards }
    this.job = this.history.job
    await this.follow(this.history.runs.map(r => r.runId))
    await this.read()
    return this
  }

  private async follow(runs: readonly string[]): Promise<void> {
    for (const [i, run] of runs.entries()) {
      if (this.following !== null) {
        // Oldest first: a run named before the one followed is older, and what it says is stored by now or under it.
        if (!runs.slice(i).includes(this.following) && !this.later.includes(run)) this.later.push(run)
        continue
      }
      this.following = run
      this.feed = new RunFeed(run, {
        accepts: acceptsChatVersion,
        parseEvent: raw => {
          const e = ChatEventSchema.safeParse(raw)
          if (!e.success) this.unread.push(JSON.stringify(raw))
          return e.success ? e.data : null
        },
      }, 0)
      await this.chat.h.say(this.ws, { type: 'attach', runId: run, fromSeq: 0 })
    }
  }

  /** Takes in everything the socket brought since the last call. */
  async read(): Promise<void> {
    const changed = new Set<string>()
    while (this.ws.out.length > 0 || this.ws.notices.length > 0) {
      for (const msg of this.ws.out.splice(0)) {
        if (msg.type === 'refused') throw new Error(`the run was refused: ${msg.code}`)
        if (msg.type === 'attached' && msg.runId === this.following && msg.lastSeq > this.feed!.contiguous) await this.attachAgain()
        if (msg.type !== 'frame' || msg.frame.runId !== this.following) continue
        const { out, reattachFrom } = this.feed!.push(msg.frame)
        if (reattachFrom !== null) await this.attachAgain()
        for (const o of out) if (o.kind === 'event') await this.take(o.event, o.at, o.runId, changed)
      }
      for (const n of this.ws.notices.splice(0)) {
        if (n.type === 'run.started' && n.chatId === this.chat.id) await this.follow([n.runId])
        if (n.type === 'changed' && n.lists.includes('chat')) this.job = this.chat.h.core.chatJob(this.chat.id)
        if (n.type !== 'changed' || !n.lists.includes('approvals') || (n.chats !== undefined && !n.chats.includes(this.chat.id))) continue
        for (const id of Object.keys(this.cards)) changed.add(id)
      }
    }
    if (this.ws.closed !== null) throw new Error(`the socket was closed: ${this.ws.closed.code}`)
    for (const m of this.messages()) {
      const id = m.role !== 'agent' ? undefined : m.part.type === 'ask' ? m.part.actionId : m.part.type === 'question' ? m.part.questionId : undefined
      if (id !== undefined && !Object.hasOwn(this.cards, id)) changed.add(id)
    }
    for (const id of changed) this.cards[id] = await readCard(id)
  }

  private attachAgain(): Promise<void> {
    return this.chat.h.say(this.ws, { type: 'attach', runId: this.following!, fromSeq: this.feed!.reattachFrom() })
  }

  private async take(ev: Parameters<typeof reduce>[1], at: { iso: string; ms: number }, runId: string, changed: Set<string>): Promise<void> {
    const before = this.view
    this.view = reduce(before, ev, at, runId)
    for (const m of this.view.messages) if (!before.messages.includes(m)) this.streamed = upsert(this.streamed, m, this.view.turns[m.id.split('.')[0]!]?.endedUnder)
    if (ev.type === 'question.updated' && Object.hasOwn(this.cards, ev.questionId)) changed.add(ev.questionId)
    if (ev.type === 'action.updated') changed.add(ev.actionId)
    if (jobKey(this.view) !== jobKey(before)) this.job = this.chat.h.core.chatJob(this.chat.id)
    if (ev.type !== 'run.finished') return
    await this.chat.h.say(this.ws, { type: 'detach', runId })
    this.following = null
    await this.follow(this.later.splice(0))
  }

  /** The thread as the tab draws it. */
  messages(): ChatMessage[] { return mergeHistory(this.history?.messages, [], this.streamed) }

  /** What the tab shows. A turn it saw no steps of is read from its trace, as the steps row does (Steps.tsx). */
  seen(): Seen {
    const stored = storedSeen(this.chat, { messages: this.messages(), files: this.history?.files ?? [], steps: this.history?.steps ?? {}, cards: this.cards, runs: [], job: this.job })
    const turns = Object.fromEntries(Object.entries(stored.turns).map(([id, was]): [string, TurnSeen] => {
      const frames = this.view.helperFrames[id]
      const live = this.view.turnSteps[id]
      const hs = frames === undefined ? null : helpersOf(frames)
      return [id, {
        files: filesOfTurns(this.view, this.history?.files, new Set([id])).map(fileSeen),
        places: placesOf(filesOfTurns(this.view, this.history?.files, new Set([id])), imageCallsOf(this.view, new Map(Object.entries(this.history?.steps ?? {})), new Set([id]))).map(placeSeen),
        steps: live === undefined ? was.steps : live.map(s => stepSeen(s.label, s.tool, s.failed === true, s.ran === true)),
        helpers: hs === null ? was.helpers : hs.map(helperSeen),
        row: hs === null ? was.row : helpersSettled('', hs, stoppedTurn(frames!)),
      }]
    }))
    return { ...stored, turns, job: jobSeen(jobShown(this.view.job, this.job, this.messages())) }
  }
}

// ---------- what a reader shows ----------

export interface TurnSeen {
  files: string[]
  /** The places of its pictures: each one's file, or why it isn't there. */
  places: string[]
  steps: string[]
  helpers: string[]
  /** The words of the turn's steps row about its helpers. */
  row: string
}
export interface Seen { messages: string[]; ids: string[]; turns: Record<string, TurnSeen>; cards: Record<string, string>; job: string }

/** The whole record, so a field it gets later is compared from that day. */
const fileSeen = (f: TurnFile): string => `${f.name}: ${JSON.stringify(f, Object.keys(f).sort())}`
const placeSeen = (p: Place): string => `${p.key} ${p.width}x${p.height} ${p.state === 'ready' ? p.file.fileId : p.state === 'failed' ? p.why : 'waiting'}`
const stepSeen = (label: string, tool: string | undefined, failed: boolean, ran: boolean): string =>
  `${label} [${tool ?? ''}]${failed ? ' failed' : ''}${ran ? ' ran' : ''}`
const helperSeen = (h: HelperInfo): string =>
  `${h.name} (${h.id}, ${h.work}): ${h.state}${h.stepCount === undefined ? '' : ` [${h.stepCount}]`}${h.summary === undefined ? '' : `, "${h.summary}"`}${h.reason === undefined ? '' : `, reason "${h.reason}"`}; ${h.steps.map(s => stepSeen(s.label, s.tool, s.failed === true, false)).join(', ')}`
const jobSeen = (j: ReturnType<typeof jobShown>): string => JSON.stringify(j)

/** A message in one line: its id, who wrote it, its words or its part, its model, its time and its turn. */
export function messageSeen(m: ChatMessage): string {
  if (m.role === 'event') return `${m.id} | note | ${m.text}`
  if (m.role === 'user') return `${m.id} | person | ${JSON.stringify({ text: m.text, quote: m.quote, files: m.atts?.map(a => [a.name, a.fileId]), at: m.at?.ms })}`
  return `${m.id} | agent | ${JSON.stringify(m.part)} | ${m.model} at ${m.at?.ms} | turn ${m.trace}`
}

/** The stored thread as a reload with nothing left to follow draws it: the words, the page's files and cards, each turn's trace. */
export function storedSeen({ h, id: chatId, owner }: Chat, s: Stored): Seen {
  const answered = [...new Set(s.messages.flatMap(m => (m.role === 'agent' ? [m.trace] : [])))]
  const turns = Object.fromEntries(answered.map((id): [string, TurnSeen] => {
    const trace = h.core.readTrace(id, { owner })
    if (trace === null) throw new Error(`${chatId}: no trace for ${id}`)
    const summary = s.steps[id] ?? stepsSummaryOf(trace)
    return [id, {
      files: s.files.filter(f => f.turnId === id).map(fileSeen),
      places: placesOf(s.files.filter(f => f.turnId === id), (summary.images ?? []).map(c => ({ ...c, live: false }))).map(placeSeen),
      // Only its calls: the model's own steps and a hook's refusal are lines of the trace window, never of the live row.
      steps: trace.steps.filter(x => x.kind === 'tool').map(x => stepSeen(x.label, x.detail === '' ? undefined : x.detail, isFailedStep(x), x.ran === true)),
      helpers: helpersOfTrace(trace).map(helperSeen),
      row: helpersCounted('', summary.helpers, ['stopped', 'interrupted', 'cancelled'].includes(summary.outcome ?? '')),
    }]
  }))
  return { messages: s.messages.map(messageSeen), ids: s.messages.map(m => m.id), turns, cards: s.cards, job: jobSeen(jobShown(null, s.job, s.messages)) }
}
