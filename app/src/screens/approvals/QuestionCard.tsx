// A question the agent asked this person: the question, its 2 to 4 options as buttons, and what
// happened once answered. The answer is the option's text, exactly. Answered by someone else, expired or withdrawn:
// the card says so. Kept but not delivered (503): the same answer can be sent again. A live notice that Approvals changed
// reads the open questions again: one no longer there (answered in another tab, expired) stops offering its options.
// A connect card (`q.connect`, the agent's connect proposal) draws ConnectBody.tsx in place of its two options, and a
// Library delete card (`q.libraryDelete`) LibraryDeleteBody.tsx. A card of several questions asks them one at a time
// ("Question 2 of 3", Back) and sends every answer together after the last. On Approvals on a computer (`wide`) it's a card
// across the page with its answers side by side (QuestionAnswers.tsx), signed with the house mark; a chat and a phone keep the buttons.
import { useEffect, useId, useRef, useState } from 'react'
import { agent } from '../../agent'
import type { Question } from '../../agent/types'
import { AgentError } from '../../agent/types'
import { NOT_FOUND } from '../../../shared/contract/error-codes'
import { holdReload } from '../../release'
import { useUi } from '../../state/store'
import { cn } from '@/lib/utils'
import { focusBack } from '@/lib/focus-back'
import { Button, Icon, InhouseMark, LogoTile } from '../../ui'
import { fmtAskedAgo } from '../../lib/format'
import { display, nowOf } from '../../state/display'
import { ConnectBody } from './ConnectBody'
import { LibraryDeleteBody } from './LibraryDeleteBody'
import { proposalName } from '../tools/connect/from-chat'
import { ACTION_CARD } from '../chat/ask-look'
import { IN_CHANNEL } from '../chat/in-channel'
import { pickedMs, QuestionAnswers, SHOWN_MS } from './QuestionAnswers'
import { questionOutcome } from './question-words'
import { readAsks } from '../../shell/asks-count'
import { openQuestions } from './open-questions'
import type { QuestionReply, StepReply } from '../../../shared/question-answers'

const GONE_TEXT = "Your Inhouse agent isn't waiting for this answer any more."

/**
 * Whether this person gave the answer, here or in another tab. Never for a connect card: its own Connect is told by the
 * connected line ConnectBody draws only right after the answer, so one read again says who chose.
 */
const answeredByMe = (q: Question): boolean => q.connect === undefined && q.state === 'answered' && q.answeredBy !== null && q.answeredBy === agent.me()?.memberId

/** `onSettled` hears that it needs no answer any more, however that came. `settled`: the page heard that before this card did (it was opened later). `quiet`: the page says what was answered itself (Approvals), so no toast. `held`: drawn as last read in this tab and not read again yet, so its answers wait (it may have settled meanwhile). `wide`: drawn across the page, on Approvals on a computer, with the task's name when the page knows it. */
export function QuestionCard({ question, onOpenChat, onAnswered, onSettled, onRefused, settled = false, held = false, quiet = false, wide = false, taskName }: { question: Question; onSettled?: () => void; onRefused?: () => void; settled?: boolean; onOpenChat?: (chatId: string) => void; onAnswered?: (q: Question) => void; held?: boolean; quiet?: boolean; wide?: boolean; taskName?: string }) {
  const [q, setQ] = useState(question)
  // Answered by this person already (a card read again after a reload): it says what they chose.
  const [mine, setMine] = useState(() => answeredByMe(question))
  const [busy, setBusy] = useState<string | null>(null)
  // Set at once on a press (state lags a render), so a double click can't send twice.
  const pressing = useRef(false)
  const [error, setError] = useState<{ text: string; retry: QuestionReply | null } | null>(null)
  // A card of several questions: the answers given to the ones before the one asked now.
  const steps = q.steps ?? [{ question: q.question, options: q.options }]
  const [given, setGiven] = useState<StepReply[]>([])
  // The answer just picked, while the wide card shows it chosen, and the own words being typed.
  const [picked, setPicked] = useState<StepReply | null>(null)
  const [typed, setTyped] = useState('')
  // When the last answer was picked: a quick second press was meant for that question, however soon the next one shows.
  const pickedAt = useRef(-Infinity)
  const showing = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (showing.current) clearTimeout(showing.current) }, [])
  const step = Math.min(given.length, steps.length - 1)
  const showToast = useUi(s => s.showToast)
  const titleId = useId()
  const headingRef = useRef<HTMLHeadingElement>(null)
  // A step's buttons leave as it changes: the keyboard goes to the question's heading, not the page (not on first show).
  const shownStep = useRef(step)
  useEffect(() => {
    if (shownStep.current === step) return
    shownStep.current = step
    headingRef.current?.focus()
  }, [step])

  // Settled from outside (answered on another page, expired, withdrawn): the card says so. This card's own answer reaches
  // it through the route's reply, so an event that comes while it is sending, or after it answered, changes nothing.
  useEffect(() => agent.onQuestionUpdated(u => {
    if (u.questionId !== question.id || u.state === 'open' || pressing.current || mine) return
    setQ(prev => (prev.state === 'open' ? { ...prev, state: u.state } : prev))
    void readAsks()
  }), [question.id, mine])
  // Settled where no followed run says so (another tab, another page): it is no longer among the open questions. How it
  // settled isn't in that list, so the card says only that it isn't waiting; a `question.updated` that follows says which.
  const [missing, setGone] = useState(false)
  // Never over this person's own answer while it's out: its reply says what came of it.
  const gone = missing || (settled && busy === null)
  const open = q.state === 'open' && !gone
  // The answers given so far are only in this card until the last one sends them all.
  const partWay = open && (given.length > 0 || picked !== null)
  useEffect(() => (partWay ? holdReload() : undefined), [partWay])
  const settledRef = useRef(onSettled)
  useEffect(() => { settledRef.current = onSettled })
  useEffect(() => { if (!open) settledRef.current?.() }, [open])
  useEffect(() => agent.onApprovalsChanged(() => {
    if (!open || mine) return
    openQuestions().then(list => {
      if (!pressing.current && !list.some(x => x.id === question.id)) setGone(true)
    }, (e: unknown) => console.warn('Inhouse: could not read the questions again.', e))
  }), [question.id, open, mine])

  // A step's option: the next question, or with the last one every answer goes.
  const pickStep = (choice: StepReply) => {
    if (busy !== null || held || picked !== null || (wide && performance.now() - pickedAt.current < SHOWN_MS)) return
    setError(null)
    if (wide) { pickedAt.current = performance.now(); setPicked(choice) }
    if (step === steps.length - 1) { answer(steps.length === 1 ? choice : { answers: [...given, choice] }); return }
    const next = () => { setGiven([...given, choice]); setPicked(null); setTyped('') }
    const ms = wide ? pickedMs() : 0
    if (ms === 0) next()
    else showing.current = setTimeout(next, ms)
  }
  const goBack = () => {
    const last = given.at(-1)
    setError(null)
    setGiven(given.slice(0, -1))
    setTyped(typeof last === 'object' ? last.text : '')
  }

  const answer = (choice: QuestionReply) => {
    if (pressing.current) return
    pressing.current = true
    setBusy(typeof choice === 'string' ? choice : 'card')
    setError(null)
    agent.answerQuestion(q.id, choice).then(next => {
      setMine(true)
      setQ(next)
      // The option buttons are gone once answered: keep the keyboard on the card.
      focusBack(headingRef.current)
      void readAsks()
      onAnswered?.(next)
      if (!quiet) showToast('Answer sent. Your Inhouse agent carries on.', { icon: 'check' })
    }, (e: unknown) => {
      onRefused?.()
      // A conflict: answered already (by someone else, or by this person in another tab), expired or withdrawn, so it no longer waits on this person.
      if (e instanceof AgentError && e.code === 'conflict') void readAsks()
      if (e instanceof AgentError && e.code === 'conflict' && e.current) {
        const now = e.current as unknown as Question
        setQ(now)
        setMine(answeredByMe(now))
      } else if (e instanceof AgentError && e.code === 'unavailable') setError({ text: "Your answer may not have reached the task.", retry: choice })
      else if (e instanceof AgentError && e.code === NOT_FOUND) setError({ text: "This question isn't there any more.", retry: null })
      else setError({ text: e instanceof AgentError ? e.message : 'Something went wrong. Try again.', retry: null })
    }).finally(() => { pressing.current = false; setBusy(null); setPicked(null) })
  }

  const outcome = questionOutcome(q, mine) ?? (gone && q.state === 'open' ? GONE_TEXT : null)
  const connect = q.connect ?? null
  const libraryDelete = q.libraryDelete ?? null
  // An address card's own words are the agent's reason, shown in its body: its heading says only where the tool is.
  const heading = connect?.kind === 'address' ? `Connect ${proposalName(connect)}?` : open ? steps[step]!.question : q.question
  const ofN = open && steps.length > 1 ? `Question ${step + 1} of ${steps.length}` : null
  const asks = open && connect === null && libraryDelete === null
  return (
    <div role="group" aria-labelledby={titleId} data-question={open || q.state !== 'open' ? q.state : 'settled'} className={cn(ACTION_CARD, 'w-full')}>
      <div className="flex min-h-4.5 min-w-0 items-center gap-1.5 text-approval-meta text-muted-foreground">
        {connect?.kind === 'catalog'
          ? <span aria-hidden="true" className="flex"><LogoTile k={connect.catalogKey} size="meta" /></span>
          : wide && connect === null && libraryDelete === null ? <InhouseMark size={20} />
          : <span aria-hidden="true" className="flex size-4 flex-none items-center justify-center"><Icon name={connect !== null ? 'link' : libraryDelete !== null ? 'delete' : 'forum'} size={14} /></span>}
        {wide ? (
          <>
            <span className="flex-none font-medium text-foreground-2">{connect !== null ? 'Your Inhouse agent proposes' : 'Your Inhouse agent asks'}</span>
            {taskName !== undefined && <span className="ml-1 min-w-0 truncate" data-question-task>{taskName}</span>}
            {ofN !== null && (
              <span className="ml-1.5 flex flex-none items-center gap-1">
                <span className="sr-only" data-question-step>{ofN}</span>
                {steps.map((_, i) => <span key={i} aria-hidden="true" className={cn('h-1 w-4 rounded-full', i <= step ? 'bg-foreground' : 'bg-fill-strong')} />)}
              </span>
            )}
            {asks && step > 0 && <button type="button" disabled={busy !== null || picked !== null} onClick={goBack} className="ml-1.5 flex-none p-0 font-medium text-foreground-3 transition-colors hover:text-foreground">Back</button>}
            <span className="ml-auto flex-none pl-2.5 text-approval-small tabular-nums" data-card-time>{fmtAskedAgo(q.askedAt, nowOf(), display())}</span>
          </>
        ) : <span className="min-w-0 flex-1">{connect !== null ? 'Your Inhouse agent proposes' : 'Your Inhouse agent asks'}{ofN !== null && <span data-question-step> · {ofN}</span>}</span>}
        {onOpenChat && q.chatId && (
          <button type="button" onClick={() => onOpenChat(q.chatId!)} aria-label={`Open the task: ${heading}`}
            className="-my-0.75 -mr-1.5 ml-1 flex h-6 flex-none items-center gap-px rounded-approval-open pr-1 pl-2 font-medium text-foreground-2 transition-colors hover:bg-answer-tint">
            Open<Icon name="chevron_right" size={14} />
          </button>
        )}
      </div>
      <h3 id={titleId} ref={headingRef} tabIndex={-1} className="m-0 mt-3 text-approval-title leading-tight font-semibold tracking-approval-title text-balance whitespace-pre-line wrap-anywhere outline-none">{heading}</h3>
      {open && q.inChannel && <p className="m-0 mt-1 text-sm text-muted-foreground">{IN_CHANNEL}</p>}
      {connect !== null && <ConnectBody question={q} connect={connect} open={open} busy={busy !== null || held} onAnswer={answer} />}
      {libraryDelete !== null && <LibraryDeleteBody card={libraryDelete} open={open} busy={busy !== null || held} onAnswer={answer} />}
      {asks && wide && (
        <QuestionAnswers labelledBy={titleId} options={steps[step]!.options} optionsOnly={q.optionsOnly === true} picked={picked} disabled={busy !== null || held} text={typed} onText={setTyped} onPick={pickStep} />
      )}
      {asks && !wide && (
        <div className="mt-3 flex flex-wrap gap-2">
          {/* The second click of a double click would land on the next question's option, not read yet. A keyboard press has detail 0. */}
          {steps[step]!.options.map(o => (
            <Button key={o} variant="soft" disabled={busy !== null || held} onClick={e => { if (e.detail < 2) pickStep(o) }} className="h-auto min-h-8 py-1.5 text-left whitespace-normal wrap-anywhere">{o}</Button>
          ))}
          {step > 0 && <Button variant="ghost" disabled={busy !== null} onClick={goBack} className="h-auto min-h-8 py-1.5">Back</Button>}
        </div>
      )}
      {outcome && <p className="m-0 mt-3 text-sm font-strong text-foreground-2 whitespace-pre-line wrap-anywhere">{outcome}</p>}
      {error && (
        <div role="alert" className="mt-3 flex flex-wrap items-center gap-2 text-sm text-destructive-text">
          <span className="min-w-0 flex-1">{error.text}</span>
          {error.retry !== null && <Button variant="outline" size="sm" disabled={busy !== null} onClick={() => answer(error.retry!)}>Try again</Button>}
        </div>
      )}
    </div>
  )
}
