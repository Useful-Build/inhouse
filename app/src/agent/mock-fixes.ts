// The demo's fixes: what pressing a Today card's button does. It opens a task, the agent reads and proposes its change
// as a card, a change asked for gets a new version, and what was approved is counted from the cards, as the server counts
// it (server/today/fix-result.ts). The story is sample-data/fixes.json; a card with none gets a read and a next step.
// Loaded with the first press. In memory only, as the demo's tasks are: a reload starts the card afresh.
import { NOT_RUN } from '../../shared/contract/action-states'
import fixesRaw from '@sample/fixes.json'
import { ACTION_CARRIED_ON_TEXT, FIX_STARTED_TEXT } from '../../shared/server-turn-text'
import type { TodayFix, TodayFixed } from '../../shared/contract/today'
import type { MockActions, ProposedBatch, ProposedSingle } from './mock-actions'
import { ORDER_FILE } from './demo-files'
import type { ProposedOrder } from './mock-order'
import type { Script } from './mock-saved'
import type { MessagePart } from '../../shared/contract/chat'
import type { ActionCard, ActionStep, Instant } from './types'

type Change = ProposedSingle | ProposedBatch | ProposedOrder
type Round = { steps: string[]; text: string; changes: Change[]; stopAt?: number }
type Story = { kind: string; rounds: Round[]; left?: Round; stopped?: Round; again: string; done: string; partly: string; nothing: string }
const STORIES = fixesRaw.stories as unknown as Record<string, Story>

/** A step every 800 ms (mock-data.ts `THINKING_STEP_MS`). */
const STEP_MS = 800
/** After an answer, how long the agent takes to pick the task up again: the card shows its change going out first. */
const RESUME_MS = 1500

export interface MockFixesHost {
  meId: string
  now(): Instant
  session: string
  actions(): Promise<MockActions>
  /** Makes the task, in the task list. */
  makeTask(id: string, title: string): void
  /** Opens a turn the server wrote in a task: its source's line, then `script`. */
  turn(chatId: string, source: 'fix' | 'action', text: string, script: Script, model: string): void
  /** Whether the agent is at work in this task. */
  running(chatId: string): boolean
  /** What Today shows of the fixes started here. */
  show(fixes: { open: Record<string, TodayFix>; closed: TodayFixed[] }): void
}

interface Fix {
  cardId: string; taskId: string; startedAt: Instant; story: Story | null; round: number; next: string; title: string; model: string
  /** Every card proposed, in order, with what it proposed and in which round. */
  cards: { id: string; round: number; changes: Change[] }[]
  /** It has offered what a stopped run left. */
  offeredLeft: boolean
  /** It has said how it ended. */
  told: boolean
}

const fill = (text: string, by: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (_, k: string) => String(by[k]))

type Came = 'done' | 'failed' | 'open' | 'declined' | 'sentBack' | 'withdrawn'
/** What became of a card's records, as the server counts them (fix-result.ts): by step, and by item where some didn't go out. */
function cameOf(card: ActionCard): [Came, number][] {
  if (card.state === 'denied') return [[card.changeNote === undefined ? 'declined' : 'sentBack', card.records]]
  const one = (state: ActionCard['state'] | ActionStep['state'], records: number, failed: number): [Came, number][] =>
    state === 'failed' && failed === 0 ? [['failed', records]] : state === 'sent' || state === 'done' || state === 'failed' ? [['done', records - failed], ['failed', failed]] : state === NOT_RUN ? [['withdrawn', records]] : [['open', records]]
  return card.steps ? card.steps.items.flatMap(s => one(s.state, s.records, s.batch?.failedCount ?? 0)) : one(card.state, card.records, 0)
}

/** The server's counted line for these cards, or null when none counts. `replaced`: a newer version stands for what a card didn't send. */
export function countedLine(cards: readonly { card: ActionCard; replaced: boolean }[]): TodayFix['result'] | null {
  const n: Record<Came, number> = { done: 0, failed: 0, open: 0, declined: 0, sentBack: 0, withdrawn: 0 }
  for (const { card, replaced } of cards) for (const [came, records] of cameOf(card)) if (came === 'done' || came === 'open' || !replaced) n[came] += records
  const total = Object.values(n).reduce((a, b) => a + b, 0)
  const { done, failed } = n
  if (total === 0) return null
  if (done === total) return { verdict: 'done', line: total === 1 ? fixesRaw.lines.one : fill(fixesRaw.lines.all, { n: total }) }
  const rest = total - done - failed
  const line = fill(n.open > 0 ? fixesRaw.lines.open : failed > 0 ? fixesRaw.lines.stopped : fixesRaw.lines.declined, { done, n: total, failed, rest, was: rest === 1 ? 'was' : 'were', is: rest === 1 ? 'isn’t' : 'aren’t' })
  return { verdict: n.open > 0 ? 'unfinished' : done > 0 ? 'partly' : 'nothing', line }
}

export class MockFixes {
  private open = new Map<string, Fix>()
  private closed: TodayFixed[] = []
  private made = 0
  /** Counts Reset demo, so a turn or an answer from before one never moves the fresh demo. */
  private epoch = 0
  private readonly h: MockFixesHost
  constructor(h: MockFixesHost) { this.h = h }

  /** Starts the card's fix, or finds it running: one press or many, one task. A stopped one starts again in its own task. `stopped`: the card says its stop was done before, so only what's left is offered. The card shows it by the time this answers. */
  async start(card: { id: string; next: string; title: string }, model: string, stopped = false): Promise<string> {
    const have = this.open.get(card.id)
    if (have && !have.told) return have.taskId
    const story = Object.hasOwn(STORIES, card.id) ? STORIES[card.id]! : null
    const fix: Fix = {
      cardId: card.id, taskId: have?.taskId ?? `c_fix${this.h.session}${++this.made}`, startedAt: this.h.now(), story, round: 0, next: card.next, title: card.title, model, cards: [], offeredLeft: false, told: false,
    }
    this.open.set(card.id, fix)
    if (!have) this.h.makeTask(fix.taskId, `Fix: ${card.title}`)
    this.play(fix, 'fix', stopped ? story?.stopped : undefined)
    await this.moved()
    return fix.taskId
  }

  /** The agent's next turn: it reads, says what it found and proposes these changes as cards. */
  private play(fix: Fix, source: 'fix' | 'action', round: Round = fix.story?.rounds[0] ?? {
    steps: fixesRaw.other.steps, changes: [], text: fill(fixesRaw.other.text, { next: `${fix.next.charAt(0).toLowerCase()}${fix.next.slice(1).replace(/\.?$/, '.')}` }),
  }) {
    const parts: MessagePart[] = [{ type: 'text', text: round.text }]
    const epoch = this.epoch
    this.h.turn(fix.taskId, source, source === 'fix' ? FIX_STARTED_TEXT : ACTION_CARRIED_ON_TEXT, {
      thinking: round.steps, delayMs: (round.steps.length + 1) * STEP_MS, trace: 'generic', parts,
      // The card exists from the moment the answer shows it, as the outbox makes it inside the turn.
      before: async () => {
        if (round.changes.length === 0) return
        const actionId = (await this.h.actions()).propose(fix.taskId, round.changes, round.stopAt)
        if (this.epoch !== epoch) return
        fix.cards.push({ id: actionId, round: fix.round, changes: round.changes })
        parts.push({ type: 'ask', actionId })
      },
    }, fix.model)
  }

  /** A card of a task was answered: the agent goes on once the change has had its moment to go out. */
  answered(actionId: string) {
    if ([...this.open.values()].some(f => f.cards.some(c => c.id === actionId))) this.soon()
  }
  private soon() {
    const epoch = this.epoch
    setTimeout(() => { if (this.epoch === epoch) void this.moved() }, RESUME_MS)
  }

  /** Works out where each fix stands, from its task and its cards, and tells Today. Runs when a turn ends and after an answer. */
  async moved(): Promise<void> {
    const epoch = this.epoch
    const actions = await this.h.actions()
    if (this.epoch !== epoch) return
    const shown: Record<string, TodayFix> = {}
    for (const fix of [...this.open.values()]) {
      const cards = fix.cards.map(c => ({ ...c, card: actions.get(c.id) }))
      const waits = cards.some(c => c.card.state === 'waiting')
      // Its steps are still going out: looked at again until the last has.
      const sends = cards.some(c => c.card.state === 'approved' || c.card.state === 'sending')
      if (sends) this.soon()
      const count = () => countedLine(cards.map(c => ({ card: c.card, replaced: c.round < fix.round })))
      if (!this.h.running(fix.taskId) && !waits && !sends && !fix.told) {
        const back = cards.filter(c => c.round === fix.round && c.card.changeNote !== undefined)
        if (back.length > 0) {
          const next = fix.story!.rounds[++fix.round]
          this.play(fix, 'action', next ?? { steps: [], text: fix.story!.again, changes: back.flatMap(c => c.changes) })
        } else if (fix.story?.left && !fix.offeredLeft && cards.some(c => c.card.state === 'failed')) {
          fix.offeredLeft = true
          fix.round++
          this.play(fix, 'action', fix.story.left)
        } else {
          fix.told = true
          const end = count()
          if (end) this.sayEnd(fix, end.verdict)
        }
      }
      const result = count() ?? undefined
      if (fix.told && result?.verdict === 'done') {
        this.open.delete(fix.cardId)
        this.closed = [{ kind: fix.story!.kind, name: fix.title, cardId: fix.cardId, result, by: this.h.meId, closedAt: this.h.now(), taskId: fix.taskId }, ...this.closed.filter(c => c.cardId !== fix.cardId)]
        continue
      }
      // Its turns always end well here, so one that proposed nothing answered.
      const state = fix.told ? (result ? 'stopped' : 'answered') : waits && !this.h.running(fix.taskId) ? 'waiting' : 'working'
      shown[fix.cardId] = { state, ...(state === 'waiting' ? { waitingFor: 'starter' as const } : {}), by: this.h.meId, startedAt: fix.startedAt, taskId: fix.taskId, ...(result ? { result } : {}) }
    }
    this.h.show({ open: shown, closed: this.closed })
  }

  private sayEnd(fix: Fix, verdict: NonNullable<TodayFix['result']>['verdict']) {
    const text = verdict === 'done' ? fix.story!.done : verdict === 'partly' ? fix.story!.partly : fix.story!.nothing
    this.h.turn(fix.taskId, 'action', ACTION_CARRIED_ON_TEXT, { thinking: [], delayMs: 0, trace: 'generic', parts: [{ type: 'text', text }], files: verdict === 'done' && fix.cards.some(c => c.changes.some(x => 'supplier' in x)) ? [ORDER_FILE] : [] }, fix.model)
  }

  /** The store check ran again: a problem whose fix only answered is still there, so its card has its button back. */
  checked() {
    for (const f of [...this.open.values()]) if (f.told && f.cards.length === 0) this.open.delete(f.cardId)
    void this.moved()
  }

  /** The card was set aside: its fix is over, and its task stays. */
  aside(cardId: string) {
    if (this.open.delete(cardId)) void this.moved()
  }
  reset() { this.epoch++; this.open.clear(); this.closed = [] }
}
