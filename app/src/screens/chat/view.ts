// A chat's live view, built from its run events (p3-design section 2). A pure reducer: the same events in the same order
// give the same view, so a replay after a reconnect or a reload shows what the live stream showed. Messages are keyed
// by their stable ids (`<turnId>.u`, `<turnId>.<n>`), so an event seen twice never doubles a message.
// Ids the view makes itself from a turn's end event: `<turnId>.f` a failed turn's answer, `<turnId>.x` a note. The server
// stores the same ids as the turn's end row (projection.ts), and turn-text.ts `historyMessages` words it the same way.
// Live-only notes (the server stores neither): `<turnId>.r.<name>` a file the agent made that wasn't saved,
// `<turnId>.l` the chat's earlier files a run couldn't bring back.
//
// Turns the server wrote itself (Stage 1, N3 and N20: a long job's continuation, an action's or a question's resume) are
// never the person's message: their `<turnId>.u` shows as the server's own note (shared/server-turn-text.ts), as a
// reload shows it, and their text is never offered back as the person's question (Try again). Most of a long job's own
// turn ends say nothing in the thread (the job's progress row and result card speak for it, JobStatus.tsx): a promoted
// root's limit or cut, a continuation's failure the job carries on from or retries, or the server's cut. The server's
// history projection (projection.ts) keeps no end row for exactly those, so a reload agrees.
import type { Attachment, AttachmentRef, ChatMessage, Instant, Money } from '../../agent/types'
import type { ChatEvent, HelperWork, TurnFailure, TurnFile, TurnSource } from '../../../shared/contract/runs'
import type { JobOutcome } from '../../../shared/contract/jobs'
import { FAIL, NOTICE } from '../../../shared/contract/chat-codes'
import { JOB_TURN_FAILURES_SHOWN, serverTurnText } from '../../../shared/server-turn-text'
import { NOTICE_TEXT, STOPPED_NOTE, eachFileOnce, emptyView, upsert } from './notes'
import { cancelledText, failureText, fileRefusedText, filesLeftOutText } from './turn-text'
import { JOB_THINKING } from './job-text'

export type NoticeCode = Extract<ChatEvent, { type: 'notice' }>['code']

/** A message sent into the chat that waits for its turn. It joins the messages when its turn starts, or once it is `starting`. */
export interface QueuedTurn { turnId: string; messageId: string; text: string; quote?: string; atts: Attachment[]; priority: 'now' | 'next' | 'later' }

export type TurnState = 'queued' | 'live' | 'done' | 'interrupted' | 'stopped' | 'failed' | 'cancelled'
/**
 * `at`: when the question was sent (the `turn.queued` frame's time), shown as the person's message time. `source`: who
 * wrote a turn the person didn't type (a question's resume is told by its empty text: a person's message never is).
 */
export interface TurnInfo {
  turnId: string; runId: string; messageId: string; state: TurnState; text: string; quote?: string; atts: Attachment[]; at: Instant; failure?: TurnFailure
  source?: TurnSource
  /** The picker's model the turn runs on, known from `turn.started`: the model marker can show before the answer's first part. */
  model?: string
}
/** One live step emitted while a turn is running. */
export interface LiveStep { id: string; label: string; tool?: string; /** A built-in connector's key (U-13): the row's logo. */ app?: string }
/** A helper's newest step: the server's words for it and the call it made (its logo, "Using a tool" naming its tool). */
export interface HelperStep { label: string; tool?: string }
export type HelperState = 'working' | 'done' | 'failed' | 'stopped'
/**
 * A helper the turn started (`helper.started`): its name (the main agent's own words, cleaned and cut by the server) and
 * what it does, its newest step, and its life by the frames' times: working from its start, then done or failed by its
 * `Agent` call's result (`helper.ended`), or stopped (failed, on a failed turn) when the turn ended first.
 */
export type HelperInfo = { id: string; name: string; work: HelperWork; startMs: number; step: HelperStep | null }
  & ({ state: 'working'; endMs: null } | { state: Exclude<HelperState, 'working'>; endMs: number })
/** A finished or live turn's step as it came (U-02): `after` is how many of the turn's text parts had arrived by then, so the
 *  folded row can list each note with the steps that followed it. */
export interface TurnStep extends LiveStep { after: number }

/** The chat's long job as its events told it (N3): `job.started`, its last `job.progress`, its one `job.ended`. */
export interface JobInfo {
  jobId: string
  rootTurnId: string
  state: 'running' | 'ended'
  progress: { label: string; helpers: number } | null
  outcome: JobOutcome | null
  /** When `job.ended` was sent, its length and its cost. */
  endedAt: Instant | null
  durationMs: number | null
  cost: Money | null
}

export interface ChatView {
  messages: ChatMessage[]
  queued: QueuedTurn[]
  turns: Record<string, TurnInfo>
  /** The turn being answered now. */
  live: string | null
  /**
   * The person's turn that starts next: queued while nothing is live and nothing waits ahead of it (the run's first turn,
   * or the head of the queue once the live turn ends). It isn't waiting behind anything, so it is never a queued chip, and
   * its question is in the thread already. Replay-safe: a reload or a second tab agrees.
   */
  starting: string | null
  /** The newest step's label while a turn is live (an event's words, never ours). Null until the first step. */
  thinking: string | null
  /** The live turn's answer has started since its newest step: the status line goes until another step comes. */
  writing: boolean
  /** The live steps accumulated during the current running turn, in arrival order. */
  liveSteps: LiveStep[]
  /**
   * Every step each turn this view saw running sent, by turn id (U-02). Kept after the turn ends: the steps row's count comes
   * from here the moment the turn ends, never waiting for the trace. A turn from history has none (its trace counts).
   */
  turnSteps: Record<string, TurnStep[]>
  /** Every helper each turn this view saw running started, in start order, by turn id; kept after the turn ends, as `turnSteps`. */
  turnHelpers: Record<string, HelperInfo[]>
  /** The latest notice that still holds, as its text. Cleared when a turn starts or the run ends. */
  notice: { code: NoticeCode; text: string } | null
  /** A turn waits for others to finish because of the spending cap (the budget is busy): shown as waiting, not failed. */
  budgetWait: boolean
  /** The chat's session can't go on (the notices for a damaged session or a failed mirror): sends are refused until `resetSession`. */
  damaged: boolean
  /** Runs that started and haven't finished. */
  openRuns: string[]
  /** The files the turns saved, by their live `file` events. A stored chat's history names its own (`ChatHistory.files`). */
  files: TurnFile[]
  /** A saved deck's preview pages (0: none could be made), by file id, from `file.preview`: a file a reload read gets its word too. */
  previews: Readonly<Record<string, number>>
  /** The chat's newest long job in this run, or null. */
  job: JobInfo | null
  /**
   * A person's turn that ended at a limit (failed for too many steps or the one-answer budget) or interrupted: the server
   * may make it a long job when the runner releases it (`job.started`, N3), and then its end isn't a failure. Its end
   * message waits here until that is settled: dropped by its `job.started`, shown by the next `turn.started` or
   * `run.finished` (the server sends either only after the release decided). Events in between (a saved `file` after
   * its confirm, a notice, an action's update) don't settle it.
   */
  pendingEnd: { turnId: string; message: ChatMessage } | null
}

export { emptyView }

/** What the composer knew about each file it sent (its size line and icon), by name: the run's events carry only the name. */
const attachmentCatalog = new Map<string, Attachment>()
export const rememberAttachments = (atts: readonly Attachment[]) => { for (const a of atts) attachmentCatalog.set(a.name, a) }
const attOf = (name: string): Attachment => attachmentCatalog.get(name) ?? { name, meta: '', icon: 'description' }

/** A file the demo's composer holds, as the send names it. A real upload names its own `fileId` (the next PR); this one is stable per name. */
export function refOf(a: Attachment): AttachmentRef {
  let h = 2166136261
  const bytes = new TextEncoder().encode(a.name)
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-'
  let id = ''
  for (let i = 0; i < 22; i++) {
    for (const b of bytes) h = Math.imul(h ^ b, 16777619) >>> 0
    h = Math.imul(h ^ (i + 1), 16777619) >>> 0
    id += chars[h % 64]
  }
  return { fileId: `f_${id}`, name: a.name }
}

const userMessage = (t: TurnInfo): ChatMessage => ({
  id: t.messageId, role: 'user', text: t.text, ...(t.quote !== undefined ? { quote: t.quote } : {}), ...(t.atts.length ? { atts: t.atts } : {}), at: t.at,
})
/** What a turn's `.u` shows: the person's message, or the server's own note for a turn it wrote (null: nothing). */
function askedMessage(t: TurnInfo): ChatMessage | null {
  if (t.source === undefined) return userMessage(t)
  const text = serverTurnText(t.source)
  return text === null ? null : { id: t.messageId, role: 'event', text }
}
const withAsked = (messages: ChatMessage[], t: TurnInfo): ChatMessage[] => {
  const m = askedMessage(t)
  return m === null ? messages : upsert(messages, m)
}
/**
 * A turn of the running job: its continuation, or a question's resume while the job runs (the resume takes the job's
 * parked turn over, N3; projection.ts reads the same from `turns.job_id`).
 */
const ofJob = (v: ChatView, t: TurnInfo): boolean => t.source === 'job' || (t.source === 'question' && v.job?.state === 'running')
/** The question Try again asks: only ever the person's own words. A server-written turn's text is never theirs. */
const retryOf = (v: ChatView, t: TurnInfo): string => {
  if (t.source === undefined) return t.text
  if (ofJob(v, t) && v.job) { const root = v.turns[v.job.rootTurnId]; if (root && root.source === undefined) return root.text }
  return ''
}
/**
 * A person's turn ended this way may become a long job in the same step (N3, `promotable`): its end waits. So may the
 * turn that picks their task up after their answer or an action's result, outside a job.
 */
const CARRY_FAILURES: ReadonlySet<string> = new Set([FAIL.maxTurns, FAIL.turnBudget])
const mayCarry = (v: ChatView, t: TurnInfo, ev: Extract<ChatEvent, { type: 'turn.finished' }>): boolean =>
  (t.source === undefined || ((t.source === 'question' || t.source === 'action') && !ofJob(v, t)))
  && ((ev.outcome === 'failed' && CARRY_FAILURES.has(ev.reason ?? '')) || ev.outcome === 'interrupted')
const withoutTurn = (q: QueuedTurn[], turnId: string) => q.filter(x => x.turnId !== turnId)
const setTurn = (v: ChatView, turnId: string, patch: Partial<TurnInfo>): ChatView['turns'] => {
  const t = v.turns[turnId]
  return t ? { ...v.turns, [turnId]: { ...t, ...patch } } : v.turns
}

/** The turn's helpers still working, ended at `atMs`: stopped, or failed when the turn failed. */
function endHelpers(v: ChatView, turnId: string, atMs: number, failed: boolean): ChatView['turnHelpers'] {
  const hs = v.turnHelpers[turnId]
  if (!hs?.some(h => h.state === 'working')) return v.turnHelpers
  const state = failed ? 'failed' : 'stopped'
  return { ...v.turnHelpers, [turnId]: hs.map(h => (h.state === 'working' ? { ...h, state, endMs: Math.max(h.startMs, atMs) } : h)) }
}

const RANK = { now: 0, next: 1, later: 2 } as const
/**
 * With nothing live and nothing starting, the person's turn the server starts next (core.ts `advance`: priority, then
 * arrival) is `starting`: no chip, and its question shows in the thread at once. Not while a held end waits
 * (`pendingEnd`): it shows first, where the stored history has it, so the next question stays a chip until then.
 */
function nextStarting(v: ChatView): ChatView {
  if (v.live !== null || v.starting !== null || v.pendingEnd !== null || v.queued.length === 0) return v
  const head = v.queued.reduce((a, b) => (RANK[b.priority] < RANK[a.priority] ? b : a))
  const t = v.turns[head.turnId]
  if (!t) return v
  return { ...v, starting: head.turnId, messages: withAsked(v.messages, t) }
}

/**
 * `at`: when the frame was sent (a note's time). Returns the same view object when the event changes nothing.
 * A held end (`pendingEnd`) shows before an event that settles it without a job: the next turn starting, the run
 * finishing, or another turn's job starting. Its own `job.started` drops it; every other event leaves it held.
 */
const settlesWithoutJob = (ev: ChatEvent, turnId: string): boolean =>
  ev.type === 'turn.started' || ev.type === 'run.finished' || (ev.type === 'job.started' && ev.rootTurnId !== turnId)
  // Another turn's cancel shows that turn's question: a cancel this early (a pause, a deleted chat) means no job either,
  // and the held end goes first, where the stored history has it.
  || (ev.type === 'turn.cancelled' && ev.turnId !== turnId)

export function reduce(v: ChatView, ev: ChatEvent, at: Instant, runId = ''): ChatView {
  if (v.pendingEnd !== null && settlesWithoutJob(ev, v.pendingEnd.turnId)) {
    v = { ...v, messages: upsert(v.messages, v.pendingEnd.message), pendingEnd: null }
  }
  return step(v, ev, at, runId)
}

function step(v: ChatView, ev: ChatEvent, at: Instant, runId: string): ChatView {
  switch (ev.type) {
    case 'run.started':
      return v.openRuns.includes(ev.runId) ? v : { ...v, openRuns: [...v.openRuns, ev.runId] }
    case 'turn.queued': {
      if (v.turns[ev.turnId]) return v
      const atts = ev.attachments.map(a => ({ ...attOf(a.name), fileId: a.fileId }))
      // A question's resume carries no source on the wire (core.ts) and no text: a person's message always has text.
      const source: TurnSource | undefined = ev.source ?? (ev.text === '' && atts.length === 0 ? 'question' : undefined)
      const info: TurnInfo = {
        turnId: ev.turnId, runId, messageId: ev.messageId, state: 'queued', text: ev.text, ...(ev.quote !== undefined ? { quote: ev.quote } : {}), atts, at,
        ...(source !== undefined ? { source } : {}),
      }
      // Only the person's own messages wait as queued chips: a server-written turn is never shown as something they sent.
      if (source !== undefined) return { ...v, turns: { ...v.turns, [ev.turnId]: info } }
      const q: QueuedTurn = { turnId: ev.turnId, messageId: ev.messageId, text: ev.text, ...(ev.quote !== undefined ? { quote: ev.quote } : {}), atts, priority: ev.priority }
      return nextStarting({ ...v, turns: { ...v.turns, [ev.turnId]: info }, queued: [...v.queued, q] })
    }
    case 'turn.started': {
      const t = v.turns[ev.turnId]
      if (!t) return v
      return {
        ...v, live: ev.turnId, starting: null, thinking: t.source === 'job' ? JOB_THINKING : null, writing: false, liveSteps: [], notice: null, budgetWait: false,
        turns: setTurn(v, ev.turnId, { state: 'live', model: ev.model }), queued: withoutTurn(v.queued, ev.turnId), messages: withAsked(v.messages, t),
      }
    }
    case 'part': {
      // Real output of the live turn: the status line goes (its step is over), until a later step brings it back.
      const live = v.live === ev.turnId
      return { ...v, messages: upsert(v.messages, { id: ev.messageId, role: 'agent', part: ev.part, trace: ev.turnId, model: ev.model, at: ev.at }), ...(live ? { thinking: null, writing: true } : {}) }
    }
    case 'step': {
      if (v.live !== ev.turnId) return v
      const nextStep: LiveStep = { id: ev.stepId, label: ev.label, ...(ev.tool !== undefined ? { tool: ev.tool } : {}), ...(ev.app !== undefined ? { app: ev.app } : {}) }
      const idx = v.liveSteps.findIndex(s => s.id === ev.stepId)
      const liveSteps = idx < 0 ? [...v.liveSteps, nextStep] : v.liveSteps.map((s, i) => (i === idx ? nextStep : s))
      const had = v.turnSteps[ev.turnId] ?? []
      const at0 = had.findIndex(s => s.id === ev.stepId)
      const after = at0 < 0 ? v.messages.filter(m => m.role === 'agent' && m.trace === ev.turnId && m.part.type === 'text').length : had[at0].after
      const kept: TurnStep = { ...nextStep, after }
      const turnSteps = { ...v.turnSteps, [ev.turnId]: at0 < 0 ? [...had, kept] : had.map((s, i) => (i === at0 ? kept : s)) }
      // A helper's step is its newest: its row's second line.
      const hs = ev.helper === undefined ? undefined : v.turnHelpers[ev.turnId]
      const turnHelpers = hs?.some(h => h.id === ev.helper && h.state === 'working')
        ? { ...v.turnHelpers, [ev.turnId]: hs.map(h => (h.id === ev.helper ? { ...h, step: { label: ev.label, ...(ev.tool !== undefined ? { tool: ev.tool } : {}) } } : h)) }
        : v.turnHelpers
      return { ...v, thinking: ev.label, writing: false, liveSteps, turnSteps, turnHelpers }
    }
    case 'helper.started': {
      if (v.live !== ev.turnId) return v
      const hs = v.turnHelpers[ev.turnId] ?? []
      if (hs.some(h => h.id === ev.helperId)) return v
      const h: HelperInfo = { id: ev.helperId, name: ev.name, work: ev.work, startMs: at.ms, step: null, state: 'working', endMs: null }
      return { ...v, turnHelpers: { ...v.turnHelpers, [ev.turnId]: [...hs, h] } }
    }
    case 'helper.ended': {
      const hs = v.turnHelpers[ev.turnId]
      if (!hs?.some(h => h.id === ev.helperId && h.state === 'working')) return v
      return { ...v, turnHelpers: { ...v.turnHelpers, [ev.turnId]: hs.map(h => (h.id === ev.helperId ? { ...h, state: ev.outcome, endMs: Math.max(h.startMs, at.ms) } : h)) } }
    }
    case 'file':
      return v.files.some(f => f.fileId === ev.fileId) ? v : { ...v, files: [...v.files, { turnId: ev.turnId, fileId: ev.fileId, name: ev.name, bytes: ev.bytes, contentType: ev.contentType }] }
    case 'file.preview':
      return v.previews[ev.fileId] === ev.pages ? v : { ...v, previews: { ...v.previews, [ev.fileId]: ev.pages } }
    case 'file.refused':
      return { ...v, messages: upsert(v.messages, { id: `${ev.turnId}.r.${ev.name}`, role: 'event', text: fileRefusedText(ev.name, ev.reason) }) }
    case 'files.restored':
      return ev.leftOut.length === 0 ? v : { ...v, messages: upsert(v.messages, { id: `${ev.turnId}.l`, role: 'event', text: filesLeftOutText(ev.leftOut) }) }
    case 'turn.finished': {
      const t = v.turns[ev.turnId]
      if (!t || t.state === 'done' || t.state === 'interrupted' || t.state === 'stopped' || t.state === 'failed' || t.state === 'cancelled') return v
      const state: TurnState = ev.outcome
      let messages = v.messages
      // A turn that ended before it started (a failure at the claim) still shows what was asked.
      if (t.state === 'queued') messages = withAsked(messages, t)
      let end: ChatMessage | null = null
      if (ev.outcome === 'failed') {
        const reason = ev.reason ?? 'unknown'
        end = { id: `${ev.turnId}.f`, role: 'agent', trace: ev.turnId, at, part: { type: 'error', text: failureText(reason, ev.cheaper), retryQuestion: retryOf(v, t) } }
      } else if (ev.outcome === 'interrupted' || ev.outcome === 'stopped') {
        end = { id: `${ev.turnId}.x`, role: 'event', text: STOPPED_NOTE }
      }
      let pendingEnd = v.pendingEnd
      if (ofJob(v, t)) {
        // A job's own turn: most failures are the job's to judge (carry on, retry or end for its budget, and its card says
        // so); one that ends the job whatever comes next still shows, with Try again asking the person's question. The
        // server's cut carries the job on. A stop says so only when the person stopped it: a Stop or Cancel (`stopped`), an
        // interrupt that cancelled the job (its `job.ended` came first), or their new message sent `now` taking the turn's
        // place (the server's `message` cut; one queued `next` or `later` doesn't cut, and the server's own cut then says nothing).
        const shown = ev.outcome === 'failed' ? JOB_TURN_FAILURES_SHOWN.has(ev.reason ?? 'unknown')
          : ev.outcome === 'stopped' || (ev.outcome === 'interrupted' && (v.job?.outcome === 'cancelled' || v.queued.some(q => q.priority === 'now')))
        if (!shown) end = null
      } else if (end !== null && mayCarry(v, t, ev) && withoutTurn(v.queued, ev.turnId).length === 0) {
        // Held only while no person's turn waits: with one queued the server never promotes it to a job
        // (jobs/rules.ts `!f.personQueued`), so its end shows now and the waiting turn starts next (no chip, W1).
        pendingEnd = { turnId: ev.turnId, message: end }
        end = null
      }
      if (end !== null) messages = upsert(messages, end)
      const wasLive = v.live === ev.turnId
      return nextStarting({
        ...v, messages, pendingEnd, queued: withoutTurn(v.queued, ev.turnId),
        live: wasLive ? null : v.live,
        starting: v.starting === ev.turnId ? null : v.starting,
        thinking: wasLive ? null : v.thinking,
        writing: wasLive ? false : v.writing,
        liveSteps: wasLive ? [] : v.liveSteps,
        budgetWait: false, turns: setTurn(v, ev.turnId, { state, ...(ev.reason ? { failure: ev.reason } : {}) }),
        turnHelpers: endHelpers(v, ev.turnId, at.ms, ev.outcome === 'failed'),
      })
    }
    case 'turn.cancelled': {
      const t = v.turns[ev.turnId]
      // A turn still waiting, or one that went live and was stopped by the cancel (a pause): both say why, once.
      if (!t || (t.state !== 'queued' && t.state !== 'live')) return v
      const text = cancelledText(ev.why, v.messages.some(x => x.role === 'agent' && x.trace === ev.turnId))
      let messages = v.messages
      if (text !== null) {
        messages = withAsked(messages, t)
        messages = upsert(messages, { id: `${ev.turnId}.x`, role: 'event', text })
      }
      const wasLive = v.live === ev.turnId
      return nextStarting({
        ...v, messages, queued: withoutTurn(v.queued, ev.turnId), budgetWait: false, turns: setTurn(v, ev.turnId, { state: 'cancelled' }),
        turnHelpers: endHelpers(v, ev.turnId, at.ms, false),
        starting: v.starting === ev.turnId ? null : v.starting,
        ...(wasLive ? { live: null, thinking: null, writing: false, liveSteps: [] } : {}),
      })
    }
    case 'notice': {
      const notice = { code: ev.code, text: NOTICE_TEXT[ev.code] }
      const damaged = ev.code === NOTICE.sessionDamaged || ev.code === NOTICE.mirrorError
      return { ...v, notice, budgetWait: ev.code === NOTICE.budgetBusy ? true : v.budgetWait, damaged: v.damaged || damaged }
    }
    case 'run.finished':
      return { ...v, openRuns: v.openRuns.filter(r => r !== ev.runId), thinking: null, writing: false, live: null, starting: null, liveSteps: [], notice: v.damaged ? v.notice : null, budgetWait: false }
    // Stage 1 M1-D (N3): the job's life, for its progress row and result card (JobStatus.tsx).
    case 'job.started':
      return {
        ...v, pendingEnd: v.pendingEnd?.turnId === ev.rootTurnId ? null : v.pendingEnd,
        job: { jobId: ev.jobId, rootTurnId: ev.rootTurnId, state: 'running', progress: null, outcome: null, endedAt: null, durationMs: null, cost: null },
      }
    case 'job.progress': {
      if (v.job?.jobId === ev.jobId) return v.job.state === 'running' ? { ...v, job: { ...v.job, progress: { label: ev.label, helpers: ev.helpers } } } : v
      // A run resumed after the job's question carries no `job.started`: its progress still names the running job. Another
      // job's line while this one runs is stale (one job runs per chat) and changes nothing.
      if (v.job?.state === 'running') return v
      return { ...v, job: { jobId: ev.jobId, rootTurnId: '', state: 'running', progress: { label: ev.label, helpers: ev.helpers }, outcome: null, endedAt: null, durationMs: null, cost: null } }
    }
    case 'job.ended': {
      if (v.job?.state === 'ended' && v.job.jobId === ev.jobId) return v
      const base = v.job?.jobId === ev.jobId ? v.job : { jobId: ev.jobId, rootTurnId: '', progress: null }
      return { ...v, job: { ...base, state: 'ended', outcome: ev.outcome, endedAt: at, durationMs: ev.durationMs, cost: ev.cost } }
    }
    // Stage 1 M2-H: the card reads itself again (AskCard, through the client's `onActionUpdated`); the thread is unchanged.
    case 'action.updated':
      return v
    // The question's card reads itself again (ChatQuestion, through the client's `onQuestionUpdated`); the thread is unchanged.
    case 'question.updated':
      return v
  }
}

/**
 * The files these turns saved, each once: the history's (what a reload read), then those only the live events named, in
 * the order they came. A block of the thread can hold more than one turn's parts. Reading either source gives the same
 * chips, so an answer's files are the same before and after a reload.
 */
export function filesOfTurns(v: ChatView | undefined, stored: readonly TurnFile[] | undefined, turnIds: ReadonlySet<string>): TurnFile[] {
  return eachFileOnce([...(stored ?? []), ...(v?.files ?? [])]).filter(f => turnIds.has(f.turnId)).map(f => {
    // A deck's preview: the live word if one came (it may follow a reload that read the deck without it), else the history's.
    const pages = v?.previews[f.fileId] ?? f.previewPages
    return pages === f.previewPages ? f : { ...f, previewPages: pages }
  })
}
