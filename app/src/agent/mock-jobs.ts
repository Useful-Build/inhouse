// The demo agent's long jobs (J1 to J6): loaded lazily with the first job read or long-task run, so none of its sample
// data sits on Today's first load (scripts/check-bundle.mjs). Avoids importing zod so CSP and bundle size stay clean.
import rawJobs from '@sample/jobs.json'
import type { Job, JobOutcome } from '../../shared/contract/jobs'
import type { MessagePart } from '../../shared/contract/chat'
import type { AgentNotification, Instant, StoredMessage } from './types'
import { instantOf } from '../lib/format'
import { AgentError } from './types'
import { NOT_FOUND } from '../../shared/contract/error-codes'

export interface EndedJobRecord {
  outcome: JobOutcome
  endedAt: Instant
  cost: { minor: number; currency: string }
  /** The bell notice the end sent (its id), saved with the job so a reload keeps it; none when the end was silent. */
  noticeId?: string
}

export interface JobsHost {
  session: string
  now: () => number
  shown: () => boolean
  at: (sampleTime: string) => Instant
  endedRecords: () => Readonly<Record<string, EndedJobRecord>>
  chatEnded: (chatId: string) => boolean
  onJobEnded: (job: Job, noticeId?: string) => void
  onChanged: () => void
}

interface RawSeedJob {
  jobId: string
  chatId: string
  rootTurnId: string
  state: 'running' | 'waiting' | 'ended'
  outcome: JobOutcome | null
  startedAt: string
  deadlineAt: string
  endedAt: string | null
  progress: { label: string; helpers: number } | null
  cost: { minor: number; currency: string } | null
}

interface RawSeedMsg {
  id: string
  role: 'user' | 'event' | 'agent'
  text?: string
  part?: MessagePart
  trace?: string
  model?: string
  at: string
  turnId: string
  runId: string
}

interface RawChatEntry {
  job: RawSeedJob | null
  messages: RawSeedMsg[]
  followUpReply?: { match: string; text: string; trace: string }
  /** The whole final answer a restarted job ends on, for a chat whose seeded thread stops mid-job. */
  finalReply?: { text: string; trace: string }
}

export interface SeededReply {
  parts: MessagePart[]
  trace: string
  isFollowUp?: boolean
  /** Set when no job is live: the question starts the job again, ending at the chat's last seeded answer. */
  longJob?: { progressLabel: string; carryOnText: string; trace: string }
}

const CHATS = rawJobs.chats as unknown as Record<string, RawChatEntry>

const JOB_FINISH_TITLE = 'A long job finished'
const JOB_STOP_TITLE = 'A long job stopped'

const cloneJob = (raw: RawSeedJob, at: (s: string) => Instant): Job => ({
  jobId: raw.jobId,
  chatId: raw.chatId,
  rootTurnId: raw.rootTurnId,
  state: raw.state,
  outcome: raw.outcome,
  startedAt: at(raw.startedAt),
  deadlineAt: at(raw.deadlineAt),
  endedAt: raw.endedAt === null ? null : at(raw.endedAt),
  progress: raw.progress ? { ...raw.progress } : null,
  cost: raw.cost ? { ...raw.cost } : null,
})

export class MockJobs {
  private readonly h: JobsHost
  private seeded = new Map<string, Job>()
  private seededIds = new Set<string>()
  private live = new Map<string, Job>()
  private abortByJob = new Map<string, AbortController>()
  private notices: AgentNotification[] = []
  private idSeq = 0

  constructor(h: JobsHost) {
    this.h = h
    this.seedInitial()
  }

  private applyPersisted(job: Job, ended: Readonly<Record<string, EndedJobRecord>>): Job {
    const saved = ended[job.jobId]
    if (saved) {
      return {
        ...job,
        state: 'ended',
        outcome: saved.outcome,
        endedAt: saved.endedAt,
        progress: null,
        cost: { ...saved.cost },
      }
    }
    if (job.state !== 'ended' && this.h.chatEnded(job.chatId)) {
      return {
        ...job,
        state: 'ended',
        outcome: 'cancelled',
        endedAt: instantOf(this.h.now()),
        progress: null,
        cost: job.cost ?? { minor: 120, currency: 'USD' },
      }
    }
    return job
  }

  private seedInitial() {
    this.seeded.clear()
    this.seededIds.clear()
    const ended = this.h.endedRecords()
    for (const [chatId, entry] of Object.entries(CHATS)) {
      if (!entry.job) continue
      const job = cloneJob(entry.job, this.h.at)
      this.seededIds.add(job.jobId)
      this.seeded.set(chatId, this.applyPersisted(job, ended))
    }
  }

  syncEnded() {
    const ended = this.h.endedRecords()
    for (const [chatId, job] of this.seeded.entries()) {
      this.seeded.set(chatId, this.applyPersisted(job, ended))
    }
  }

  reset() {
    for (const ac of this.abortByJob.values()) ac.abort()
    this.abortByJob.clear()
    this.live.clear()
    this.notices = []
    this.seedInitial()
  }

  private currentForChat(chatId: string): Job | null {
    if (!this.h.shown()) return null
    return this.live.get(chatId) ?? this.seeded.get(chatId) ?? null
  }

  job(chatId: string): Job | null {
    const j = this.currentForChat(chatId)
    return j ? { ...j, ...(j.progress ? { progress: { ...j.progress } } : {}), ...(j.cost ? { cost: { ...j.cost } } : {}) } : null
  }

  /** Seeded messages (including carry-on event notes) for chats whose `turns` in chats.json are []. */
  messages(chatId: string): StoredMessage[] {
    if (!this.h.shown() || !Object.hasOwn(CHATS, chatId)) return []
    const entry = CHATS[chatId]!
    return entry.messages.map((m, pos): StoredMessage => {
      const at = this.h.at(m.at)
      if (m.role === 'user') {
        return { id: m.id, role: 'user', text: m.text!, turnId: m.turnId, runId: m.runId, pos, at }
      }
      if (m.role === 'event') {
        return { id: m.id, role: 'event', text: m.text!, turnId: m.turnId, runId: m.runId, pos, at }
      }
      return {
        id: m.id, role: 'agent', part: m.part!, trace: m.trace!, model: m.model!, turnId: m.turnId, runId: m.runId, pos, at,
      }
    })
  }

  /** Answer when the user repeats a lazy chat's own question (Regenerate / re-ask) or asks a follow-up while its job runs. */
  seededReply(chatId: string, q: string, jobLive: boolean): SeededReply | null {
    if (!this.h.shown() || !Object.hasOwn(CHATS, chatId)) return null
    const entry = CHATS[chatId]!
    const firstUser = entry.messages.find(m => m.role === 'user')
    const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[.?!]+$/, '')
    if (firstUser?.text && norm(firstUser.text) === norm(q)) {
      const opening = entry.messages.filter(m => m.role === 'agent' && m.turnId === firstUser.turnId && m.part)
      if (opening.length && opening[0]!.trace) {
        return { parts: opening.map(m => m.part!), trace: opening[0]!.trace, ...(jobLive ? {} : this.carryOnFor(entry, firstUser.turnId)) }
      }
    }
    const follow = entry.followUpReply
    if (jobLive && follow && new RegExp(follow.match, 'i').test(q)) {
      return { parts: [{ type: 'text', text: follow.text }], trace: follow.trace, isFollowUp: true }
    }
    return null
  }

  /**
   * The job a replayed question starts again: the opening turn stops at its limit and the job carries on to the chat's last
   * answer, as the original did. A chat with no job, or whose opening turn is its only one, has none.
   */
  private carryOnFor(entry: RawChatEntry, openingTurnId: string): { longJob?: SeededReply['longJob'] } {
    if (!entry.job) return {}
    if (entry.finalReply) return { longJob: { progressLabel: entry.job.progress?.label ?? 'Working through the rest of the task', carryOnText: entry.finalReply.text, trace: entry.finalReply.trace } }
    const last = entry.messages.findLast(m => m.role === 'agent' && m.turnId !== openingTurnId && m.part?.type === 'text' && m.trace)
    if (!last) return {}
    const part = last.part as Extract<MessagePart, { type: 'text' }>
    return { longJob: { progressLabel: entry.job.progress?.label ?? 'Working through the rest of the task', carryOnText: part.text, trace: last.trace! } }
  }

  /** The bell's job notices: this visit's, then the ones a reload brought back from the ended jobs saved with the demo. */
  notifications(): AgentNotification[] {
    if (!this.h.shown()) return []
    const have = new Set(this.notices.map(n => n.id))
    const saved = Object.entries(this.h.endedRecords()).flatMap(([jobId, r]) => {
      const chatId = [...this.seeded.entries()].find(([, j]) => j.jobId === jobId)?.[0]
      return r.noticeId && chatId && !have.has(r.noticeId) ? [{ r, chatId, id: r.noticeId }] : []
    })
    return [
      ...this.notices,
      ...saved.sort((a, b) => b.r.endedAt.ms - a.r.endedAt.ms).map(({ r, chatId, id }) => this.noticeOf(id, r.outcome, r.endedAt, chatId)),
    ]
  }

  /** False while the demo scenario hides jobs (First day, Loading): a job started then could never be ended. */
  get shown(): boolean { return this.h.shown() }

  nextJobId(): string {
    return `j_${(this.h.session + (++this.idSeq).toString(36).padStart(6, '0')).padEnd(22, '0').slice(0, 22)}`
  }

  startJob(chatId: string, rootTurnId: string, label: string, helpers = 2): { job: Job; controller: AbortController } {
    const startMs = this.h.now()
    const job: Job = {
      jobId: this.nextJobId(),
      chatId,
      rootTurnId,
      state: 'running',
      outcome: null,
      startedAt: instantOf(startMs),
      deadlineAt: instantOf(startMs + 8 * 3_600_000),
      endedAt: null,
      progress: { label, helpers },
      cost: { minor: 12, currency: 'USD' },
    }
    const controller = new AbortController()
    this.live.set(chatId, job)
    this.abortByJob.set(job.jobId, controller)
    this.h.onChanged()
    return { job, controller }
  }

  updateProgress(chatId: string, jobId: string, label: string, helpers: number): Job | null {
    const cur = this.currentForChat(chatId)
    if (!cur || cur.jobId !== jobId || cur.state === 'ended') return null
    const updated: Job = { ...cur, progress: { label, helpers } }
    if (this.live.has(chatId)) this.live.set(chatId, updated)
    else this.seeded.set(chatId, updated)
    return updated
  }

  endJob(chatId: string, jobId: string, outcome: JobOutcome, costMinor = 140, opts?: { notify?: boolean }): Job | null {
    const cur = this.currentForChat(chatId)
    if (!cur || cur.jobId !== jobId || cur.state === 'ended') return null
    const endedAt = instantOf(this.h.now())
    const updated: Job = {
      ...cur,
      state: 'ended',
      outcome,
      endedAt,
      progress: null,
      cost: { minor: costMinor, currency: 'USD' },
    }
    if (this.live.has(chatId)) this.live.set(chatId, updated)
    else this.seeded.set(chatId, updated)
    this.abortByJob.delete(jobId)
    const noticeId = opts?.notify !== false ? this.recordNotice(updated) : undefined
    if (this.seededIds.has(jobId)) this.h.onJobEnded(updated, noticeId)
    this.h.onChanged()
    return updated
  }

  /** Ends every job started here (not the seeded ones) that is still running: the demo is about to stop showing jobs. */
  endLive(outcome: JobOutcome): Job[] {
    const ended: Job[] = []
    for (const [chatId, j] of [...this.live.entries()]) {
      if (j.state === 'ended') continue
      const res = this.endJob(chatId, j.jobId, outcome, j.cost?.minor ?? 120)
      if (res) ended.push(res)
    }
    return ended
  }

  endWhere(
    chatIds: string[] | undefined,
    outcome: JobOutcome,
    opts?: { notify?: boolean; excludeChatIds?: ReadonlySet<string> },
  ): Job[] {
    if (!this.h.shown()) return []
    const wanted = chatIds ? new Set(chatIds) : null
    const excluded = opts?.excludeChatIds
    const targetChats = new Set<string>()
    for (const [chatId, j] of [...this.live.entries(), ...this.seeded.entries()]) {
      if (j.state === 'ended') continue
      if (wanted && !wanted.has(chatId)) continue
      if (excluded?.has(chatId)) continue
      targetChats.add(chatId)
    }
    const ended: Job[] = []
    for (const chatId of targetChats) {
      const cur = this.currentForChat(chatId)
      if (!cur || cur.state === 'ended') continue
      this.abortByJob.get(cur.jobId)?.abort()
      const res = this.endJob(chatId, cur.jobId, outcome, cur.cost?.minor ?? 120, opts)
      if (res) ended.push(res)
    }
    return ended
  }

  cancelJob(jobId: string): Job {
    if (!this.h.shown()) throw new AgentError(NOT_FOUND, "That job isn't here.")
    const hit = [...this.live.entries(), ...this.seeded.entries()].find(([, j]) => j.jobId === jobId)
    if (!hit) throw new AgentError(NOT_FOUND, "That job isn't here.")
    const [chatId, cur] = hit
    if (cur.state === 'ended') return this.job(chatId)!
    this.abortByJob.get(jobId)?.abort()
    return this.endJob(chatId, jobId, 'cancelled', cur.cost?.minor ?? 120)!
  }

  private noticeOf(id: string, outcome: JobOutcome, at: Instant, chatId: string): AgentNotification {
    const done = outcome === 'done'
    return {
      id,
      icon: done ? 'check' : 'error',
      text: done ? JOB_FINISH_TITLE : JOB_STOP_TITLE,
      who: 'Your Inhouse agent',
      at,
      unread: true,
      link: { to: 'chat', id: chatId },
    }
  }

  /** Adds the job's bell notice and returns its id (the one already made, when it was). */
  private recordNotice(job: Job): string | undefined {
    if (!job.outcome || !job.endedAt) return undefined
    const id = `job_${this.h.session}_${job.jobId}`
    if (!this.notices.some(n => n.id === id)) this.notices = [this.noticeOf(id, job.outcome, job.endedAt, job.chatId), ...this.notices]
    return id
  }
}
