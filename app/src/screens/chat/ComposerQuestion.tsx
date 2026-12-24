// While a question waits in this chat, the composer is the question: its header (Skip), the question and its options
// as numbered rows above a divider, and the field below them is the "Something else…" answer, the person's own words.
// Every key in the field is text (own words can start with a digit), and Send (or Enter) sends them. From an empty field
// ArrowUp moves into the rows; there 1 to 9 pick at once, the arrows move, Enter picks, and Escape or a typed character
// goes back to the field (the character with it). Skip leaves the question waiting on Approvals. Answered
// anywhere else, it leaves the composer as soon as the list says so (waiting-questions.ts). Loads outside Today's first
// load (Composer.tsx). A connect card stays in the thread (`composerQuestion`). A card of several questions asks them one
// at a time ("Question 2 of 3", Back to the one before) and sends every answer together once the last is answered. The
// answers given so far are kept with the session (`questionSteps`), so a reload asks the question it was on.
import { useEffect, useId, useImperativeHandle, useRef, useState } from 'react'
import type { KeyboardEvent, Ref } from 'react'
import { agent } from '../../agent'
import type { Question } from '../../agent/types'
import { AgentError } from '../../agent/types'
import { NOT_FOUND } from '../../../shared/contract/error-codes'
import { QUESTION_ANSWER_MAX_CHARS, ownWords } from '../../../shared/question-answers'
import type { QuestionReply, StepReply } from '../../../shared/question-answers'
import { useUi } from '../../state/store'
import { composerKey, dropDraft, own } from '../../state/store-types'
import type { SavedStep } from '../../state/store-types'
import { readAsks } from '../../shell/asks-count'
import { Button, Icon } from '../../ui'
import { InputGroupAddon } from '@/components/ui/input-group'
import { questionOutcome } from '../approvals/question-words'
import { composerQuestion, settledHere, skip, useWaitingQuestions } from './waiting-questions'
import { carryOn, dropCarry, noteAsking } from './carry-on'
import { IN_CHANNEL } from './in-channel'

/** What the composer's field hands the question: its keys, and its words on Send. */
export interface QuestionControl {
  /** A key in the field. True when the question took it (only ArrowUp from an empty field, into the rows). */
  key(e: KeyboardEvent<HTMLTextAreaElement>): boolean
  /** Sends the field's words as the person's own answer. */
  send(text: string): void
}

export function ComposerQuestion({ chatId, draft, control, onAsking, toField }: {
  chatId: string; draft: string
  control: Ref<QuestionControl>
  /** What a screen reader hears while the question is asked ("Your Inhouse agent asks: …. 3 options."), null once it isn't. */
  onAsking: (said: string | null) => void
  /** Focus the composer's field, adding the character typed in the rows (if any) to its words. */
  toField: (typed?: string) => void
}) {
  const q = composerQuestion(useWaitingQuestions(), chatId)
  // What a screen reader hears is the asked step's, so `Asking` says it; with no question it is nothing.
  const none = q === null
  useEffect(() => { if (none) onAsking(null) }, [none, onAsking])
  useEffect(() => () => onAsking(null), [onAsking])
  // The thread's status line says the chat waits on this question (carry-on.ts).
  const asked = q?.id ?? null
  useEffect(() => {
    noteAsking(chatId, asked)
    return () => noteAsking(chatId, null)
  }, [chatId, asked])
  // Each question starts with no row highlighted and nothing sent.
  return q === null ? null : <Asking key={q.id} q={q} chatId={chatId} draft={draft} control={control} onAsking={onAsking} toField={toField} />
}

const FILES_WAIT = "Files can't go with an answer. Remove them, or press Skip and send them as a message."

/** Own words were sent as an answer: they leave the field they came from, open now or put away as its chat's draft. */
function clearSent(chatId: string, sent: string) {
  const s = useUi.getState()
  if (composerKey(s) === chatId) { s.patch({ chatDraft: '' }); return }
  const kept = own(s.drafts, chatId)
  if (kept === undefined || ownWords(kept.text) !== sent) return
  s.patch({ drafts: kept.atts.length > 0 ? { ...s.drafts, [chatId]: { ...kept, text: '' } } : dropDraft(s.drafts, chatId) })
}

type Step = { question: string; options: string[] }

/** The saved answers as the card's (an option back from its index), or null when they don't fit its questions. */
function givenOf(steps: readonly Step[], saved: readonly SavedStep[]): StepReply[] | null {
  const given = saved.map((a, i) => (typeof a === 'number' ? steps[i]?.options[a] : a))
  return saved.length < steps.length && given.every(a => a !== undefined) ? given as StepReply[] : null
}

/** The answers as saved: an option by its index. */
const savedOf = (steps: readonly Step[], given: readonly StepReply[]): SavedStep[] =>
  given.map((a, i) => (typeof a === 'string' ? steps[i]!.options.indexOf(a) : { text: a.text }))

function Asking({ q, chatId, draft, control, onAsking, toField }: {
  q: Question; chatId: string; draft: string; control: Ref<QuestionControl>; onAsking: (said: string) => void; toField: (typed?: string) => void
}) {
  // A card of several questions: the one asked now, and the answers given to the ones before it.
  const steps: Step[] = q.steps ?? [{ question: q.question, options: q.options }]
  const saved = useUi(s => own(s.questionSteps, q.id))
  const kept = saved === undefined ? [] : givenOf(steps, saved)
  const given = kept ?? []
  const setGiven = (next: StepReply[]) => keepQuestionSteps(q.id, savedOf(steps, next))
  const misfit = kept === null
  useEffect(() => {
    if (!misfit) return
    console.warn('Inhouse: the answers kept for this question no longer fit it, so it starts again.')
    useUi.getState().keepQuestionSteps(q.id, [])
  }, [misfit, q.id])
  const step = given.length
  const { question, options } = steps[step]!
  const ofN = steps.length > 1 ? `Question ${step + 1} of ${steps.length}` : null
  const said = `Your Inhouse agent asks${ofN === null ? '' : `, ${ofN.toLowerCase()}`}: ${question}. ${options.length} ${options.length === 1 ? 'option' : 'options'}.${q.inChannel ? ` ${IN_CHANNEL}` : ''}`
  useEffect(() => { onAsking(said) }, [said, onAsking])
  // The highlighted row (hovered or focused), -1 for none. ArrowUp from the field lands on it, else on the last row.
  const [hi, setHi] = useState(-1)
  // Focus is on a row: Enter picks the highlighted one, and its hint says Enter (else it says ArrowUp).
  const [inRows, setInRows] = useState(false)
  const [busy, setBusy] = useState(false)
  // The option picked, marked on the click's frame while the answer is on its way.
  const [chosen, setChosen] = useState<string | null>(null)
  // Set at once on a press (state lags a render), so a double press can't send twice.
  const pressing = useRef(false)
  // Set when a step is answered from its rows, so the next step's first row takes the keyboard.
  const refocus = useRef(false)
  const [error, setError] = useState<{ text: string; retry: QuestionReply | null } | null>(null)
  // An answer holds only words, so one given while a file is attached doesn't go: it would leave the file behind unsaid.
  const files = useUi(s => s.atts.length > 0)
  const [heldForFiles, setHeldForFiles] = useState(false)
  const { showToast, followActiveRuns, patch, keepQuestionSteps } = useUi.getState()
  const titleId = useId()
  const empty = draft === ''
  const rows = useRef<(HTMLButtonElement | null)[]>([])
  const box = useRef<HTMLDivElement>(null)
  const last = options.length - 1
  const target = hi >= 0 ? hi : last
  // The panel is leaving (answered, settled or skipped): focus on it (a row, Skip) would fall to the page, so it goes to
  // the field. Focus the person moved elsewhere stays there.
  const done = () => {
    const a = document.activeElement
    if (a === null || a === document.body || box.current?.contains(a)) toField()
  }

  // A step's answer: the next question, or with the last one every answer goes.
  const answerStep = (a: StepReply) => {
    if (busy) return
    setHeldForFiles(files)
    if (files) { setError(null); return }
    if (step < steps.length - 1) {
      // Own words for a step before the last are its answer now: the field empties for the next one.
      if (typeof a !== 'string') patch({ chatDraft: '' })
      // Focus on a row of this step would fall to the page as the rows change: it goes to the next step's first row.
      if (inRows) refocus.current = true
      setHi(-1)
      setError(null)
      setGiven([...given, a])
      return
    }
    answer(steps.length === 1 ? a : { answers: [...given, a] })
  }
  // Back: the question before, its answer taken back. Own words go back in the field (when it's empty) to be sent again
  // or changed, and the keyboard goes to the rows, since Back itself leaves on the first question.
  const back = () => {
    if (busy || step === 0) return
    const dropped = given.at(-1)
    if (typeof dropped === 'object' && empty) patch({ chatDraft: dropped.text })
    refocus.current = true
    setHi(-1)
    setError(null)
    setGiven(given.slice(0, -1))
  }

  const answer = (a: QuestionReply) => {
    if (pressing.current) return
    pressing.current = true
    setBusy(true)
    setError(null)
    // On the click's frame: the pick is marked here, and the thread's line says the agent carries on (carry-on.ts).
    const lastStep = typeof a === 'object' && 'answers' in a ? a.answers.at(-1)! : a
    setChosen(typeof lastStep === 'string' ? lastStep : null)
    carryOn(chatId)
    agent.answerQuestion(q.id, a).then(() => {
      done()
      settledHere(q.id)
      keepQuestionSteps(q.id, [])
      if (typeof lastStep !== 'string') clearSent(chatId, lastStep.text)
      void readAsks()
      // The answer resumes the chat on the server; the open thread follows the run that starts, as it does for a message it sent.
      followActiveRuns()
      showToast('Answer sent. Your Inhouse agent carries on.', { icon: 'check' })
    }, (e: unknown) => {
      dropCarry(chatId)
      setChosen(null)
      if (e instanceof AgentError && (e.code === 'conflict' || e.code === NOT_FOUND)) {
        // Answered by someone else, expired, withdrawn or gone: it no longer waits on this person, so the composer lets go
        // of it and says how it ended. The field keeps any words typed.
        done()
        settledHere(q.id)
        keepQuestionSteps(q.id, [])
        void readAsks()
        const now = e.code === 'conflict' && e.current ? e.current as unknown as Question : null
        const said = now ? questionOutcome(now, now.answeredBy !== null && now.answeredBy === agent.me()?.memberId) : null
        showToast(said ?? "This question isn't waiting for an answer any more.", { icon: 'info', tier: 'error' })
      } else if (e instanceof AgentError && e.code === 'unavailable') setError({ text: "Your answer is saved, but the task couldn't be reached.", retry: a })
      else setError({ text: e instanceof AgentError ? e.message : 'Something went wrong. Try again.', retry: null })
    }).finally(() => { pressing.current = false; setBusy(false) })
  }

  const pick = (i: number) => { const o = options[i]; if (o !== undefined) answerStep(o) }
  const focusRow = (i: number) => { setHi(i); rows.current[i]?.focus() }
  useEffect(() => {
    if (refocus.current) { refocus.current = false; focusRow(0) }
  }, [step])
  /** A digit that names an option: its index, else -1. */
  const digit = (key: string) => (/^[1-9]$/.test(key) && Number(key) <= options.length ? Number(key) - 1 : -1)

  // The composer reads this on each key and Send, so it always holds this render's draft and highlight.
  useImperativeHandle(control, () => ({
    key(e) {
      if (busy || !empty || e.key !== 'ArrowUp' || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return false
      e.preventDefault()
      focusRow(target)
      return true
    },
    send(text) {
      const words = ownWords(text)
      // The server refuses longer words; the field is capped too, so only words past it some other way land here.
      if (words.length > QUESTION_ANSWER_MAX_CHARS) { setError({ text: `Your answer is too long: ${QUESTION_ANSWER_MAX_CHARS} characters at most.`, retry: null }); return }
      if (words !== '') answerStep({ text: words })
    },
  }))

  // On an option row: a digit picks, the arrows move (down from the last row is the field), Enter picks the highlighted
  // row, and Escape or a typed character goes back to the field (Space presses the row itself).
  const onRowKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (busy || e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return
    const i = digit(e.key)
    if (i >= 0) { e.preventDefault(); pick(i); return }
    if (e.key === 'ArrowUp') { e.preventDefault(); focusRow(Math.max(0, target - 1)); return }
    if (e.key === 'ArrowDown') { e.preventDefault(); if (target < last) focusRow(target + 1); else toField(); return }
    if (e.key === 'Enter') { e.preventDefault(); pick(target); return }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); toField(); return }
    if (e.key.length === 1 && e.key !== ' ') { e.preventDefault(); toField(e.key) }
  }

  return (
    <InputGroupAddon ref={box} align="block-start" aria-labelledby={titleId} data-composer-question={q.id} onClick={undefined}
      className="mb-1 w-auto cursor-default flex-col items-stretch gap-0 p-0 text-left font-normal text-foreground select-text">
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Icon name="chat_bubble" size={16} />
        <span className="min-w-0 flex-1">Your Inhouse agent asks{ofN !== null && <span data-question-step className="text-muted-foreground"> · {ofN}</span>}</span>
        {step > 0 && <Button variant="ghost" size="sm" disabled={busy} onClick={back} className="-my-1 flex-none text-sm font-normal text-muted-foreground">Back</Button>}
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => { done(); skip(q.id) }} className="-my-1 -mr-1 flex-none text-sm font-normal text-muted-foreground">Skip</Button>
      </div>
      <p id={titleId} className="m-0 mt-1.5 text-md font-strong tracking-card whitespace-pre-line wrap-anywhere text-foreground">{question}</p>
      {q.inChannel && <p className="m-0 mt-1 text-sm text-muted-foreground">{IN_CHANNEL}</p>}
      <div className="mt-2 -ml-2.5 flex flex-col gap-0.5" onKeyDown={onRowKey} onFocus={() => setInRows(true)}
        onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setInRows(false) }} onMouseLeave={() => { if (!inRows) setHi(-1) }}>
        {/* The second click of a double click would land on the next question's option, not read yet. A keyboard press has detail 0. */}
        {options.map((o, i) => (
          <button key={o} ref={el => { rows.current[i] = el }} type="button" disabled={busy} aria-keyshortcuts={String(i + 1)}
            data-highlighted={i === hi || undefined} data-chosen={o === chosen || undefined} onMouseMove={() => { if (i !== hi) { if (inRows) focusRow(i); else setHi(i) } }} onFocus={() => setHi(i)} onClick={e => { if (e.detail < 2) pick(i) }}
            className="flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left text-md text-foreground hover:bg-accent disabled:text-muted-foreground data-highlighted:bg-accent data-chosen:bg-accent data-chosen:text-foreground">
            <span aria-hidden="true" className="flex size-6 flex-none items-center justify-center rounded-md border border-border font-mono text-xs text-muted-foreground">{i + 1}</span>
            <span className="min-w-0 flex-1 wrap-anywhere">{o}</span>
            {i === target && !busy && (inRows || empty) && <span aria-hidden="true" className="flex-none font-mono text-xs text-muted-foreground">{inRows ? 'Enter' : '↑'}</span>}
            {o === chosen && <Icon name="check" size={16} className="flex-none" />}
          </button>
        ))}
      </div>
      {heldForFiles && files && <p role="alert" className="m-0 mt-2 text-sm text-destructive-text">{FILES_WAIT}</p>}
      {error && (
        <div role="alert" className="mt-2 flex flex-wrap items-center gap-2 text-sm text-destructive-text">
          <span className="min-w-0 flex-1">{error.text}</span>
          {error.retry !== null && <Button variant="outline" size="sm" disabled={busy} onClick={() => answer(error.retry!)}>Try again</Button>}
        </div>
      )}
      <div aria-hidden="true" className="mt-2 -ml-2.5 border-t border-divider" />
    </InputGroupAddon>
  )
}
