// Approvals' read of what waits: the questions the agent asked this person and the actions waiting on them, in their hold
// or needing a check. Read when the page opens. A live notice that Approvals changed reads both again: new ones join the end,
// each waiting for its own answer (never a group already drawn), and one that changed or left the list is read as it is now.
// A read that fails then is tried again until it lands, slower each time, so no card waits on for an answer it already had.
import { useCallback, useEffect, useRef, useState } from 'react'
import { agent } from '../../agent'
import type { ActionCard, AgentErrorCode, Question } from '../../agent/types'
import { AgentError } from '../../agent/types'
import { NOT_FOUND } from '../../../shared/contract/error-codes'
import { useCtx } from '../../state/store'
import { publishAsks, useBrandPerson } from '../../shell/asks-count'
import { OPEN_STATES, settleDelayMs, whoseCard } from '../chat/ask-card'
import type { Whose } from '../chat/ask-card'
import { openActions, openQuestions } from './open-questions'
import { oncePerRecord } from './rows'

type Lists = { status: 'loading' } | { status: 'error'; error: AgentErrorCode } | { status: 'ready'; actions: ActionCard[]; questions: Question[] }

export interface AgentAsksRead {
  /** `off` until `me()` is in: nothing is read and nothing shows. */
  state: 'off' | 'loading' | 'error' | 'ready'
  error: AgentErrorCode | null
  retry: () => void
  questions: readonly Question[]
  actions: readonly ActionCard[]
  whose: (a: ActionCard) => Whose
  /** A card as it is now: from its own reads, or an answer. */
  update: (next: ActionCard) => void
  /** These cards now wait for their own answer: no group holds them. */
  split: (ids: readonly string[]) => void
  dropQuestion: (id: string) => void
  /** Questions still listed that need no answer any more, and one more of them. */
  settled: ReadonlySet<string>
  settleQuestion: (id: string) => void
  /** Cards an answer found no longer there: their rows stay to say so, and are counted no more. */
  uncount: (ids: readonly string[]) => void
}

const NONE: readonly never[] = []
const NO_IDS: ReadonlySet<string> = new Set()

export function useAgentAsks(): AgentAsksRead {
  const { data } = useCtx()
  // Only a brand person has any (routes 120 and 140): before `me()` is in nothing is read and nothing shows.
  const brandPerson = useBrandPerson()
  const [lists, setLists] = useState<Lists>({ status: 'loading' })
  const [closed, setClosed] = useState(NO_IDS)
  const close = useCallback((ids: readonly string[]) => setClosed(s => (ids.every(x => s.has(x)) ? s : new Set([...s, ...ids]))), [])
  const change = useCallback((f: (l: { actions: ActionCard[]; questions: Question[] }) => { actions?: ActionCard[]; questions?: Question[] }) => {
    setLists(l => (l.status === 'ready' ? { ...l, ...f(l) } : l))
  }, [])
  // A live notice that came while the lists were still being read: they may be older than what it told of.
  const missed = useRef(false)
  const read = useCallback(() => {
    missed.current = false
    Promise.all([agent.questions(), agent.actions({ states: OPEN_STATES })]).then(
      ([questions, actions]) => { setLists({ status: 'ready', actions: oncePerRecord(actions), questions }) },
      (e: unknown) => setLists({ status: 'error', error: e instanceof AgentError ? e.code : 'unknown' }),
    )
  }, [])
  useEffect(() => { if (brandPerson) read() }, [brandPerson, read])
  // The header's count and the badge are worked out from what the list holds, each time that changes.
  useEffect(() => { if (lists.status === 'ready') publishAsks(lists.actions.filter(a => !closed.has(a.id)), lists.questions.filter(q => !closed.has(q.id))) }, [lists, closed])

  // The first read groups; a later one never adds a card to a group. A card still waiting stays in its group only while the
  // server says the same of it; one that stopped waiting keeps its place, so its row can say why.
  const update = useCallback((next: ActionCard) => change(l => ({
    actions: l.actions.map(a => (a.id === next.id && next.rev >= a.rev ? { ...next, like: next.state !== 'waiting' || next.like?.key === a.like?.key ? a.like : undefined } : a)),
  })), [change])
  const known = useRef<readonly ActionCard[]>(NONE)
  const asked = useRef<readonly Question[]>(NONE)
  useEffect(() => {
    known.current = lists.status === 'ready' ? lists.actions : NONE
    asked.current = lists.status === 'ready' ? lists.questions : NONE
  }, [lists])
  // How many times in a row a read after a live notice failed: 0 once one lands whole.
  const [failures, setFailures] = useState(0)
  const landed = useCallback((ok: boolean) => setFailures(n => (ok ? 0 : n + 1)), [])
  const readNew = useCallback((): Promise<boolean> => {
    // One that isn't there any more stays as it was read: another read says the same.
    const warn = (e: unknown) => { console.warn('Inhouse: could not read the actions again.', e); return e instanceof AgentError && e.code === NOT_FOUND }
    return openActions().then(async fresh => {
      for (const f of fresh) update(f)
      change(l => ({ actions: [...l.actions, ...fresh.filter(f => !l.actions.some(a => a.id === f.id)).map(f => ({ ...f, like: undefined }))] }))
      // Answered or settled elsewhere: only its own read says how.
      const left = known.current.filter(a => OPEN_STATES.includes(a.state) && !fresh.some(f => f.id === a.id))
      return (await Promise.all(left.map(a => agent.action(a.id).then(next => { update(next); return true }, warn)))).every(Boolean)
    }, warn)
  }, [change, update])
  const refresh = useCallback(() => {
    const actions = readNew()
    const questions = openQuestions().then(fresh => {
      close(asked.current.filter(q => !fresh.some(f => f.id === q.id)).map(q => q.id))
      change(l => ({ questions: [...l.questions, ...fresh.filter(f => !l.questions.some(q => q.id === f.id))] }))
      return true
    }, (e: unknown) => { console.warn('Inhouse: could not read the questions again.', e); return false })
    void Promise.all([actions, questions]).then(ok => landed(ok.every(Boolean)))
  }, [readNew, change, close, landed])
  useEffect(() => {
    if (failures === 0) return
    const t = setTimeout(refresh, settleDelayMs(failures - 1))
    return () => clearTimeout(t)
  }, [failures, refresh])
  const isReady = lists.status === 'ready'
  useEffect(() => {
    if (isReady && missed.current) { missed.current = false; refresh() }
    return agent.onApprovalsChanged(() => { if (isReady) refresh(); else missed.current = true })
  }, [isReady, refresh])
  useEffect(() => agent.onQuestionUpdated(u => { if (u.state !== 'open') close([u.questionId]) }), [close])

  // A batch that stops waiting may have left items that joined meanwhile on a new card: once per batch, never on its later reads.
  const settled = useRef(new Set<string>())
  const updateAndFollow = useCallback((next: ActionCard) => {
    const before = known.current.find(a => a.id === next.id)
    update(next)
    if (!next.batch || before?.state !== 'waiting' || next.state === 'waiting' || settled.current.has(next.id)) return
    settled.current.add(next.id)
    void readNew().then(ok => { if (!ok) landed(false) })
  }, [update, readNew, landed])
  const split = useCallback((ids: readonly string[]) => change(l => ({ actions: l.actions.map(a => (ids.includes(a.id) ? { ...a, like: undefined } : a)) })), [change])
  const dropQuestion = useCallback((id: string) => change(l => ({ questions: l.questions.filter(q => q.id !== id) })), [change])

  const meId = agent.me()?.memberId
  const ready = brandPerson && lists.status === 'ready' ? lists : null
  return {
    state: !brandPerson ? 'off' : lists.status, error: lists.status === 'error' ? lists.error : null,
    retry: () => { setLists({ status: 'loading' }); read() },
    questions: ready?.questions ?? NONE, actions: ready?.actions ?? NONE,
    whose: a => whoseCard(a, meId, id => data.people.members.find(m => m.id === id)?.name),
    update: updateAndFollow, split, dropQuestion, settled: closed, settleQuestion: id => close([id]), uncount: close,
  }
}
