// The demo's fixes: what pressing a Today card's button does. It opens a task, the agent reads and proposes its change
// as a card, a change asked for gets a new version, and what was approved is counted from the cards, as the server counts
// it (server/today/fix-result.ts). The story is sample-data/fixes.json; a card with none gets a read and a next step.
// Loaded with the first press. In memory only, as the demo's tasks are: a reload starts the card afresh.
import fixesRaw from '@sample/fixes.json'
import { ACTION_CARRIED_ON_TEXT, FIX_STARTED_TEXT } from '../../shared/server-turn-text'
import type { TodayFix, TodayFixed } from '../../shared/contract/today'
import type { MockActions, ProposedBatch, ProposedSingle } from './mock-actions'
import type { Script } from './mock-saved'
import type { ActionCard, Instant, MessagePart } from './types'

type Change = ProposedSingle | ProposedBatch
type Round = { steps: string[]; text: string; changes: Change[] }
type Story = { kind: string; title: string; rounds: Round[]; again: string; done: string; partly: string; nothing: string }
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
  cards: { id: string; round: number; change: Change }[]
  /** It has said how it ended. */
  told: boolean
}

const fill = (text: string, by: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (_, k: string) => String(by[k]))

/** The server's counted line for these cards, or null when none counts. One sent back is left out once a newer version stands for it. */
export function countedLine(cards: readonly { card: ActionCard; replaced: boolean }[]): TodayFix['result'] | null {
  const counted = cards.filter(c => !(c.replaced && c.card.changeNote !== undefined)).map(c => c.card)
  const sum = (of: readonly ActionCard[]) => of.reduce((n, c) => n + c.records, 0)
  const n = sum(counted)
  if (n === 0) return null
  const done = sum(counted.filter(c => c.state === 'sent'))
  const open = sum(counted.filter(c => c.state === 'waiting' || c.state === 'approved' || c.state === 'sending'))
  if (done === n) return { verdict: 'done', line: n === 1 ? fixesRaw.lines.one : fill(fixesRaw.lines.all, { n }) }
  const rest = open > 0 ? open : n - done
  const line = fill(open > 0 ? fixesRaw.lines.open : fixesRaw.lines.declined, { done, n, rest, was: rest === 1 ? 'was' : 'were', is: rest === 1 ? 'isn’t' : 'aren’t' })
  return { verdict: open > 0 ? 'unfinished' : done > 0 ? 'partly' : 'nothing', line }
}

export class MockFixes {
  private open = new Map<string, Fix>()
  private closed: TodayFixed[] = []
  private made = 0
  /** Counts Reset demo, so a turn or an answer from before one never moves the fresh demo. */
  private epoch = 0
  private readonly h: MockFixesHost
  constructor(h: MockFixesHost) { this.h = h }

  /** Starts the card's fix, or finds it running: one press or many, one task. A stopped one starts again in its own task. The card shows it by the time this answers. */
  async start(card: { id: string; next: string; title: string }, model: string): Promise<string> {
    const have = this.open.get(card.id)
    if (have && !have.told) return have.taskId
    const story = Object.hasOwn(STORIES, card.id) ? STORIES[card.id]! : null
    const fix: Fix = {
      cardId: card.id, taskId: have?.taskId ?? `c_fix${this.h.session}${++this.made}`, startedAt: this.h.now(), story, round: 0, next: card.next, title: card.title, model, cards: [], told: false,
    }
    this.open.set(card.id, fix)
    if (!have) this.h.makeTask(fix.taskId, story?.title ?? `Fix: ${card.title}`)
    this.play(fix, 'fix')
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
      // The cards exist from the moment the answer shows them, as the outbox makes them inside the turn.
      before: async () => {
        if (round.changes.length === 0) return
        const ids = (await this.h.actions()).propose(fix.taskId, round.changes)
        if (this.epoch !== epoch) return
        fix.cards.push(...ids.map((id, i) => ({ id, round: fix.round, change: round.changes[i]! })))
        parts.push(...ids.map(actionId => ({ type: 'ask' as const, actionId })))
      },
    }, fix.model)
  }

  /** A card of a task was answered: the agent goes on once the change has had its moment to go out. */
  answered(actionId: string) {
    const epoch = this.epoch
    if ([...this.open.values()].some(f => f.cards.some(c => c.id === actionId))) setTimeout(() => { if (this.epoch === epoch) void this.moved() }, RESUME_MS)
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
      const count = () => countedLine(cards.map(c => ({ card: c.card, replaced: c.round < fix.round })))
      if (!this.h.running(fix.taskId) && !waits && !fix.told) {
        const back = cards.filter(c => c.round === fix.round && c.card.changeNote !== undefined)
        if (back.length > 0) {
          const next = fix.story!.rounds[++fix.round]
          this.play(fix, 'action', next ?? { steps: [], text: fix.story!.again, changes: back.map(c => c.change) })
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
      const state = fix.told ? 'stopped' : waits && !this.h.running(fix.taskId) ? 'waiting' : 'working'
      shown[fix.cardId] = { state, ...(state === 'waiting' ? { waitingFor: 'starter' as const } : {}), by: this.h.meId, startedAt: fix.startedAt, taskId: fix.taskId, ...(result ? { result } : {}) }
    }
    this.h.show({ open: shown, closed: this.closed })
  }

  private sayEnd(fix: Fix, verdict: NonNullable<TodayFix['result']>['verdict']) {
    const text = verdict === 'done' ? fix.story!.done : verdict === 'partly' ? fix.story!.partly : fix.story!.nothing
    this.h.turn(fix.taskId, 'action', ACTION_CARRIED_ON_TEXT, { thinking: [], delayMs: 0, trace: 'generic', parts: [{ type: 'text', text }] }, fix.model)
  }

  /** The card was set aside: its fix is over, and its task stays. */
  aside(cardId: string) {
    if (this.open.delete(cardId)) void this.moved()
  }
  reset() { this.epoch++; this.open.clear(); this.closed = [] }
}
