// Approvals' sections: the questions the agent asked this person ("Needs your answer") and the actions
// waiting on them, in their hold or needing a check ("Needs your approval"). Each list is read when the page opens. Nothing shows until both are read and
// at least one holds something (the demo's actions are its sample cards, mock-actions.ts). A card answered here stays
// on the page, showing where it got to, until the page is opened again. An admin also sees members' cards (their facts,
// no buttons): those are listed apart, under "Waiting on your team", each saying whose it is. A
// member's admins card that this admin may answer is theirs to act on, so it's listed under "Needs your approval", saying
// who asked. A batch answered here may leave items that joined while it was open on a new card: the list is read
// again then, and new cards join the end (the answered ones stay where they were). A live notice that Approvals changed
// reads both lists again the same way: new questions and cards join the end, and each card on the page reads itself.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { agent } from '../../agent'
import type { ActionCard, AgentErrorCode, Question } from '../../agent/types'
import { AgentError } from '../../agent/types'
import { useCtx, useUi } from '../../state/store'
import { SectionHeader } from '../../ui'
import { LoadError } from '../../ui/retry'
import { AskCard } from '../chat/AskCard'
import { OPEN_STATES, whoseCard } from '../chat/ask-card'
import { QuestionCard } from './QuestionCard'
import { openActions, openQuestions } from './open-questions'
import { publishAsks, useBrandPerson } from '../../shell/asks-count'

type Lists = { status: 'loading' } | { status: 'error'; error: AgentErrorCode } | { status: 'ready'; actions: ActionCard[]; questions: Question[] }

export interface AgentAsksRead {
  /** `off` until `me()` is in: nothing is read and nothing shows. */
  state: 'off' | 'loading' | 'error' | 'ready'
  error: AgentErrorCode | null
  retry: () => void
  questions: Question[]
  /** The actions this person can act on, and the team's they can only see. */
  mine: ActionCard[]
  team: ActionCard[]
  whose: (a: ActionCard) => string | null
  onBatchChange: (before: ActionCard) => (next: ActionCard) => void
}

/** Approvals' read of the agent's questions and actions, once when the page opens. */
export function useAgentAsks(): AgentAsksRead {
  const { data } = useCtx()
  // Only a brand person has any (routes 120 and 140): before `me()` is in nothing is read and nothing shows.
  const brandPerson = useBrandPerson()
  const [lists, setLists] = useState<Lists>({ status: 'loading' })
  const read = useCallback(() => {
    Promise.all([agent.questions(), agent.actions({ states: OPEN_STATES })]).then(
      ([questions, actions]) => { setLists({ status: 'ready', actions, questions }); publishAsks(actions, questions) },
      (e: unknown) => setLists({ status: 'error', error: e instanceof AgentError ? e.code : 'unknown' }),
    )
  }, [])
  useEffect(() => { if (brandPerson) read() }, [brandPerson, read])
  // New cards since the page opened (the rest of a batch answered here) join the end; every card on the page stays.
  const readNew = useCallback(() => {
    openActions().then(fresh => setLists(l => (l.status === 'ready'
      ? { ...l, actions: [...l.actions, ...fresh.filter(f => !l.actions.some(a => a.id === f.id))] }
      : l)), (e: unknown) => console.warn('Inhouse: could not read the actions again.', e))
  }, [])
  // A live notice: new questions join the end too (one asked in a chat while the page is open).
  useEffect(() => agent.onApprovalsChanged(() => {
    readNew()
    openQuestions().then(fresh => setLists(l => (l.status === 'ready'
      ? { ...l, questions: [...l.questions, ...fresh.filter(f => !l.questions.some(q => q.id === f.id))] }
      : l)), (e: unknown) => console.warn('Inhouse: could not read the questions again.', e))
  }), [readNew])
  // Once per batch: when it stops waiting (answered here, or elsewhere), never again on its later reads.
  const settled = useRef(new Set<string>())
  const onBatchChange = (before: ActionCard) => (next: ActionCard) => {
    if (before.state !== 'waiting' || next.state === 'waiting' || settled.current.has(next.id)) return
    settled.current.add(next.id)
    readNew()
  }
  const retry = () => { setLists({ status: 'loading' }); read() }
  const meId = agent.me()?.memberId
  const whose = (a: ActionCard) => whoseCard(a, meId, id => data.people.members.find(m => m.id === id)?.name)
  if (!brandPerson) return { state: 'off', error: null, retry, questions: [], mine: [], team: [], whose, onBatchChange }
  if (lists.status !== 'ready') return { state: lists.status, error: lists.status === 'error' ? lists.error : null, retry, questions: [], mine: [], team: [], whose, onBatchChange }
  // Someone else's card this person can act on is theirs too, listed with their own: an admins card they may answer,
  // a Needs a check they may resolve. Only cards they can't act on wait under the team.
  const forMe = (a: ActionCard) => whose(a) === null || Object.values(a.can).some(Boolean)
  return { state: 'ready', error: null, retry, questions: lists.questions, mine: lists.actions.filter(forMe), team: lists.actions.filter(a => !forMe(a)), whose, onBatchChange }
}

/** The questions and actions on their own (Approvals adds its drafts to Needs your approval through `AskSections`). */
export function AgentAsks() {
  return <AskSections asks={useAgentAsks()} />
}

/**
 * Needs your answer (questions), Needs your approval (actions, then `drafts`: the demo's drafted fixes) and Waiting on your
 * team, each with its count. A section with nothing in it isn't shown; a failed read says so, never an empty page.
 */
export function AskSections({ asks, drafts, draftCount = 0, okActions }: { asks: AgentAsksRead; drafts?: ReactNode; draftCount?: number; okActions?: ReactNode }) {
  const openChat = useUi(s => s.openChat)
  if (asks.state === 'error') return <LoadError what="what your Inhouse agent asked you" error={asks.error ?? 'unknown'} onRetry={asks.retry} />
  const { questions, mine, team, whose, onBatchChange } = asks
  // The count is what this person can act on now: their own card that's waiting on someone else (no `can`) is listed, not
  // counted. The section shows while it lists anything, so such a card alone still tells its asker it waits (never a
  // blank page), with no count.
  const ok = mine.filter(a => Object.values(a.can).some(Boolean)).length + draftCount
  return (
    <>
      {questions.length > 0 && (
        <section aria-labelledby="agent-questions">
          <SectionHeader id="agent-questions" title="Needs your answer" count={questions.length} className="mt-7.5 mb-3" />
          <div className="flex max-w-160 flex-col gap-3">
            {questions.map(q => <QuestionCard key={q.id} question={q} onOpenChat={openChat} />)}
          </div>
        </section>
      )}
      {mine.length + draftCount > 0 && (
        <section aria-labelledby="agent-actions">
          <SectionHeader id="agent-actions" title="Needs your approval" count={ok > 0 ? ok : undefined} className="mt-7.5 mb-3" actions={okActions} />
          <div className="flex max-w-160 flex-col gap-3">
            {mine.map(a => <AskCard key={a.id} actionId={a.id} initial={a} whose={whose(a)} onOpenChat={openChat} onChange={a.batch ? onBatchChange(a) : undefined} className="w-full" />)}
            {drafts}
          </div>
        </section>
      )}
      {team.length > 0 && (
        <section aria-labelledby="agent-team-actions">
          <SectionHeader id="agent-team-actions" title="Waiting on your team" count={team.length} className="mt-7.5 mb-3" />
          <div className="flex max-w-160 flex-col gap-3">
            {team.map(a => <AskCard key={a.id} actionId={a.id} initial={a} whose={whose(a)} onOpenChat={openChat} className="w-full" />)}
          </div>
        </section>
      )}
    </>
  )
}
