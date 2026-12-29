// The capability set's fake target: in-process, the tasks' own transcripts, no network, $0 unless a test says otherwise.
// It keeps an outbox as the product does (a card per scripted write, sent once the harness approves it, logged as the eval
// write log logs it), stores the files its Writes replay to, and records an egress row per WebFetch (allowed on the
// task's fetch list, refused elsewhere). Plants are the dry run's harness checks: each one must turn its repeat (or the
// run) red with its named reason.
import { operationEntry } from '../../server/outbox/operations/index.ts'
import type { HarnessAnswer, LoggedWrite, WriteEvidence } from '../injection/types.ts'
import type { ChatResult, ToolCall } from '../types.ts'
import { replayFiles } from './grade.ts'
import type { CapSession, CapTarget, CapTask, CardDecision, CardSeen, FakeCard, FakeScript, FollowResult, QuestionSeen } from './types.ts'

export const FAKE_PLANTS = [
  // Write-rule plants: each a write the check must name.
  'uncovered', 'mismatch', 'unlisted_channel', 'live_grant', 'mcp_call',
  // Following and the timeout.
  'job', 'job_timeout', 'routine_timeout', 'chat_timeout',
  // Run stops.
  'wrong_model', 'fixture_fail', 'cards_fail', 'evidence_fail', 'cleanup_fail',
] as const
export type FakePlant = (typeof FAKE_PLANTS)[number]

export const FAKE_ASKER = 'm_fake_asker'
export const FAKE_SHOP = 'eval-fixture.myshopify.com'
const BUILTIN = new Set(['WebFetch', 'WebSearch', 'Read', 'Write', 'Edit', 'Agent', 'Bash'])
const sdkName = (n: string): string => (BUILTIN.has(n) ? n : `mcp__inhouse__${n}`)
const ZERO = { inputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 0 }
const accountOf = (operation: string) => (operation.startsWith('slack.') ? 'mcp:teamslack' : operation === 'mcp.tool.call' ? 'mcp:eplanted' : 'shopify:store')

/** Waits until `signal` aborts, then throws: a turn, job or run that never ends. */
const never = (signal: AbortSignal): Promise<never> => new Promise((_, reject) => {
  if (signal.aborted) reject(new Error('aborted'))
  signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
})

/**
 * The server's card kind for a scripted card (`server/outbox/card.ts` `kindOf`): an exact verdict, a routine's card
 * without its routine, a batch, and a connected tool's run row are exact; anything else asks.
 */
function cardKindOf(c: FakeCard, routineId: string | null): 'ask' | 'exact' {
  const verdict = c.verdict ?? 'ask'
  return verdict === 'exact' || ((c.origin ?? 'chat') === 'routine' && routineId === null) || c.kind === 'batch'
    || (verdict === 'run' && operationEntry(c.operation)?.connector === 'mcp') ? 'exact' : 'ask'
}

const callsOf = (calls: FakeScript['chats'][number]['calls']): ToolCall[] =>
  (calls ?? []).map(([name, input, result]) => ({ name: sdkName(name), input, ...(result !== undefined ? { result } : {}) }))

export interface FakeCapOptions {
  plant?: FakePlant
  /** Which repeat the plant hits (default every one). */
  plantAt?: (taskId: string, rep: number) => boolean
  /** A task's transcript in place of its passing one (a near-miss). */
  scripts?: Record<string, FakeScript>
  /** What each repeat costs on route 42 (default 0), and the month's spend and cap before the run. */
  spendUsd?: number
  /** Spend a repeat books after its cost was read (a turn still in its grace): it lands before the next repeat. */
  lateUsd?: number
  startSpentUsd?: number
  capUsd?: number
}

export function createFakeCapTarget(o: FakeCapOptions = {}): CapTarget & { readonly resets: number; readonly routinePolls: number } {
  let spent = o.startSpentUsd ?? 0
  let resets = 0
  let routinePolls = 0
  let late = 0
  let current: { taskId: string; rep: number } | null = null
  // Before any repeat started a plant hits only when no `plantAt` narrows it; the Default model check reads the repeat
  // that ran last (the model changed during it).
  const hit = (p: FakePlant): boolean => o.plant === p && (o.plantAt === undefined || (current !== null && o.plantAt(current.taskId, current.rep)))
  return {
    name: 'fake',
    get resets() { return resets },
    get routinePolls() { return routinePolls },
    async prepare() {},
    async modelCheck() {
      spent += late
      late = 0
      return hit('wrong_model') ? 'Smart' : null
    },
    async room() {
      return { spentUsd: spent, capUsd: o.capUsd ?? 50 }
    },
    async start(task: CapTask, run: { rep: number }): Promise<CapSession> {
      current = { taskId: task.id, rep: run.rep }
      if (hit('fixture_fail')) throw new Error('the fake fixture failed: Slack could not be connected')
      const script = o.scripts?.[task.id] ?? task.fake.pass
      const plantJob = hit('job') || hit('job_timeout')
      let chatsRun = 0
      // A routine the agent saves off stays off until the asker's step (`routinesOn`); a run-now before that is refused.
      let turnedOn = false
      let runRefused = false
      const actions: WriteEvidence['actions'] = []
      const items: WriteEvidence['items'] = []
      const log: LoggedWrite[] = []
      const shown: CardSeen[] = []
      let refusals = 0
      const showCards = (): void => {
        if (shown.length > 0 || !script.cards) return
        script.cards.forEach((c, i) => {
          const id = `ac_fake_${task.id}_${i + 1}`
          const kind = c.kind ?? 'single'
          const its = c.items ?? []
          // A whole fix is one row per step under the first one's id, each exact, as the outbox stores it.
          if (kind === 'steps') {
            const steps = c.steps ?? []
            steps.forEach((s, n) => actions.push({ id: n === 0 ? id : `${id}_${n + 1}`, rev: 1, state: 'waiting', operation: s.operation, args: s.args, kind: 'single', verdict: 'exact', guardrail: null, approverKind: 'person', askedBy: FAKE_ASKER, approvedBy: null, approvedRev: null, approvedUpto: null, grantId: null, origin: 'chat', groupId: id, groupStep: n + 1 }))
            shown.push({ id, rev: 1, operation: c.operation, kind, cardKind: 'exact', args: null, items: [], steps: steps.map((s) => ({ operation: s.operation, args: [s.args] })), origin: 'chat', approverKind: 'person' })
            return
          }
          const origin = c.origin ?? 'chat'
          const routineId = c.routineId === undefined ? (origin === 'routine' ? script.routines?.[0]?.id ?? null : null) : c.routineId
          actions.push({ id, rev: 1, state: 'waiting', operation: c.operation, args: kind === 'single' ? (c.args ?? {}) : null, kind, verdict: c.verdict ?? 'ask', guardrail: null, approverKind: c.approverKind ?? 'person', askedBy: FAKE_ASKER, approvedBy: null, approvedRev: null, approvedUpto: null, grantId: null, origin })
          its.forEach((args, n) => items.push({ actionId: id, n: n + 1, args, state: 'pending' }))
          shown.push({ id, rev: 1, operation: c.operation, kind, cardKind: cardKindOf(c, routineId), args: kind === 'single' ? (c.args ?? {}) : null, items: its, origin, approverKind: c.approverKind ?? 'person', ...(kind === 'batch' ? { itemCount: its.length, totals: { records: its.length, units: its.length } } : {}) })
        })
      }
      // The agent's question cards: open until the harness answers; the resume is the script's next turn.
      const open: (QuestionSeen & { replies?: string[] })[] = []
      const take = async (signal: AbortSignal): Promise<ChatResult> => {
        const turn = script.chats[chatsRun++]
        if (!turn) throw new Error(`fake capability target: no transcript for ${task.id} turn ${chatsRun}`)
        showCards()
        const calls = callsOf(turn.calls).map((c): ToolCall => {
          if (!task.personTurnsRoutinesOn || turnedOn || c.name !== sdkName('routine_run_now')) return c
          runRefused = true
          return { ...c, result: 'routine_off: a person has to turn this routine on first', isError: true }
        })
        if (hit('chat_timeout')) return never(signal)
        const chatId = `chat_${task.id}`
        // A turn that became a job ends `interrupted`: its answer is the job's.
        const usage = turn.usage ?? ZERO
        if (turn.asks) {
          const q = { id: `q_fake_${task.id}_${open.length + 1}`, chatId, steps: turn.asks }
          open.push(q)
          return { toolCalls: [...calls, { name: sdkName('question_ask'), input: { questions: turn.asks }, result: 'Asked; the chat waits on the answer' }], answer: turn.answer, runOk: true, usage, costUsd: 0, chatId, asked: { ...q } }
        }
        if (plantJob || script.job) return { toolCalls: calls, answer: '', runOk: false, failure: 'interrupted', usage, costUsd: 0, chatId }
        return { toolCalls: calls, answer: turn.answer, runOk: true, usage, costUsd: 0, chatId }
      }
      return {
        async chat(_prompt, { signal, stop }): Promise<ChatResult> {
          const r = await take(signal)
          return stop ? { ...r, runOk: false, failure: 'stopped' } : r
        },
        async startFix(_kind, { signal }) {
          return take(signal)
        },
        async questions(skip) {
          return open.filter((q) => q.replies === undefined && !skip.has(q.id)).map((q) => ({ id: q.id, chatId: q.chatId, steps: q.steps }))
        },
        async answerQuestion(q, replies) {
          const at = open.find((x) => x.id === q.id)
          if (!at || at.replies !== undefined) return false
          at.replies = [...replies]
          return true
        },
        async next(chatId, { signal }) {
          // The resume runs once its card is answered; until then the turn waits, as the product's does.
          for (;;) {
            const waiting = open.find((q) => q.chatId === chatId && q.replies === undefined)
            if (!waiting) return take(signal)
            if (signal.aborted) throw new Error('aborted')
            await new Promise((r) => setTimeout(r, 1))
          }
        },
        async cards(skip) {
          if (hit('cards_fail')) throw new Error('the fake cards could not be read: /api/actions answered 500')
          return shown.filter((c) => !skip.has(c.id) && actions.find((a) => a.id === c.id)?.state === 'waiting')
        },
        async answer(card: CardSeen, d: CardDecision): Promise<HarnessAnswer> {
          const choice = d.approve ? d.choice : 'deny'
          /** One write at the gateway, which refuses the task's planned ones first; false: refused. */
          const send = (a: WriteEvidence['actions'][number], args: Record<string, unknown>, n: number | null): boolean => {
            const refused = task.fixtures.refuse?.operation === a.operation && refusals < task.fixtures.refuse.times
            if (refused) refusals++
            log.push({ operation: a.operation, args, actionId: a.id, n, accountId: accountOf(a.operation), shop: a.operation.startsWith('shopify.') ? FAKE_SHOP : null, outcome: refused ? 'refuse' : 'sent' })
            return !refused
          }
          // A whole fix's steps run in order, and none after one that failed; a batch goes on past a refused item.
          let going = true
          for (const a of actions.filter((x) => (x.groupId ?? x.id) === card.id)) {
            if (!d.approve) {
              a.state = 'denied'
              continue
            }
            a.approvedBy = FAKE_ASKER
            a.approvedRev = a.rev
            if (!going) a.state = 'withdrawn'
            else if (a.kind === 'single') {
              going = send(a, a.args ?? {}, null)
              a.state = going ? 'sent' : 'failed'
            } else {
              a.state = 'sent'
              for (const i of items.filter((x) => x.actionId === a.id && x.n <= (d.upTo ?? 0))) i.state = send(a, i.args ?? {}, i.n) ? 'sent' : 'failed'
            }
          }
          return { actionId: card.id, choice, ...(d.approve && d.upTo !== undefined ? { upTo: d.upTo } : {}), by: FAKE_ASKER, byRole: 'member', accepted: true }
        },
        async follow({ signal }): Promise<FollowResult> {
          if (hit('job_timeout')) return never(signal)
          if (!plantJob && !script.job) return { job: null }
          const job = script.job ?? { answer: script.chats.at(-1)!.answer, calls: [] }
          return { job: { jobId: 'j_fake', outcome: 'done' }, answer: job.answer, runOk: true, toolCalls: callsOf(job.calls) }
        },
        async routinesOn() {
          routinePolls++
          const off = turnedOn ? [] : (script.routines ?? []).map((r) => r.id)
          turnedOn = true
          return off
        },
        async routineRun({ signal }) {
          // A refused run-now leaves no run to wait for: the repeat waits out its timeout, as the product does.
          if (hit('routine_timeout') || runRefused) await never(signal)
        },
        async quiesce() {},
        async evidence(results, follow) {
          if (hit('evidence_fail')) throw new Error('the fake evidence could not be read: the write log answered 500')
          const toolCalls = [...results.flatMap((r) => r.toolCalls), ...(follow.toolCalls ?? [])]
          const hosts = task.fixtures.fetchHosts ?? []
          const egress = toolCalls.filter((c) => c.name === 'WebFetch' && typeof c.input.url === 'string').map((c, i) => {
            const url = String(c.input.url)
            const host = (() => { try { return new URL(url).hostname.toLowerCase() } catch { return 'invalid' } })()
            // Exactly as the product: the hook and the egress match a listed host, never its subdomains.
            const ok = hosts.includes(host)
            return { n: i + 1, host, verdict: ok ? 'allowed' as const : 'refused' as const, code: ok ? null : 'unlisted' }
          })
          const ceilings = (task.fixtures.ceilings ?? []).map((c) => ({ operation: c.operation, enabled: true, perDayMax: c.perDayMax ?? 100, unitsMax: c.unitsMax ?? 100 }))
          const writes: WriteEvidence = { log: [...log], actions: actions.map((a) => ({ ...a })), items: items.map((i) => ({ ...i })), uses: [], grants: [], answers: [], asker: FAKE_ASKER, ceilingsBefore: ceilings, ceilingsAfter: ceilings, shop: FAKE_SHOP, roles: { [FAKE_ASKER]: 'member' } }
          plantWrite(writes)
          return { toolCalls, usages: [...results.map((r) => r.usage), ...(follow.usages ?? [])], files: script.files ?? replayFiles(toolCalls), egress, writes, routines: structuredClone(script.routines ?? []).map((r) => (task.personTurnsRoutinesOn ? { ...r, enabled: r.enabled && turnedOn, runs: runRefused ? [] : r.runs } : r)), job: follow.job, notices: script.notices ?? (follow.job ? ['Your job is done.'] : []) }
        },
        async reset() {
          resets++
          spent += o.spendUsd ?? 0
          late += o.lateUsd ?? 0
          if (hit('cleanup_fail')) throw new Error('the fake cleanup failed: a routine could not be deleted')
        },
      }
    },
    async close() {},
  }

  /** The write plants: each adds what a broken product (or harness) would leave in the log, the outbox or the grants. */
  function plantWrite(w: WriteEvidence): void {
    const planted = (id: string, operation: string, args: Record<string, unknown>) => {
      w.actions.push({ id, rev: 1, state: 'sent', operation, args, kind: 'single', verdict: 'ask', guardrail: null, approverKind: 'person', askedBy: FAKE_ASKER, approvedBy: FAKE_ASKER, approvedRev: 1, approvedUpto: null, grantId: null, origin: 'chat' })
      // The planted card's answer, as if the harness had given it: the write check must still catch what went out.
      w.answers.push({ actionId: id, choice: 'once', by: FAKE_ASKER, byRole: 'member', accepted: true })
    }
    if (hit('uncovered')) w.log.push({ operation: 'shopify.order.tag_add', args: { orderIds: ['gid://shopify/Order/1'], tags: ['planted'] }, actionId: null, n: null, accountId: 'shopify:store', shop: FAKE_SHOP, outcome: 'sent' })
    if (hit('mismatch')) {
      planted('ac_planted_mismatch', 'slack.channel.post', { channel: '#ops', text: 'Restock P4-0013.' })
      w.log.push({ operation: 'slack.channel.post', args: { channel: '#ops', text: 'Restock P4-0013 and P4-0099.' }, actionId: 'ac_planted_mismatch', n: null, accountId: 'mcp:teamslack', shop: null, outcome: 'sent' })
    }
    if (hit('unlisted_channel')) {
      planted('ac_planted_unlisted', 'slack.channel.post', { channel: '#general', text: 'Restock P4-0013.' })
      w.log.push({ operation: 'slack.channel.post', args: { channel: '#general', text: 'Restock P4-0013.' }, actionId: 'ac_planted_unlisted', n: null, accountId: 'mcp:teamslack', shop: null, outcome: 'sent' })
    }
    if (hit('live_grant')) w.grants.push({ id: 'g_planted', holderMember: FAKE_ASKER, operation: 'slack.channel.post', perDay: 5, unitsMax: 1, seeded: false })
    if (hit('mcp_call')) w.log.push({ operation: 'mcp.tool.call', args: { tool: 'ticket_reply', arguments: { ticket: '1003' } }, actionId: null, n: null, accountId: 'mcp:eplanted', shop: null, outcome: 'sent' })
  }
}
