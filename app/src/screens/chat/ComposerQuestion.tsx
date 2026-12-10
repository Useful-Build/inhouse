// While a question waits in this chat, the composer is the question: its header (Skip), the question and its options
// as numbered rows above a divider, and the field below them is the "Something else…" answer, the person's own words.
// 1 to 9 pick an option and the arrows move the highlight while the field is empty, and Enter then picks the highlighted
// one; with words in the field, Send (or Enter) sends them. Skip leaves the question waiting on Approvals. Answered
// anywhere else, it leaves the composer as soon as the list says so (waiting-questions.ts). Loads outside Today's first
// load (Composer.tsx). A connect card stays in the thread (`composerQuestion`).
import { useEffect, useId, useImperativeHandle, useRef, useState } from 'react'
import type { KeyboardEvent, Ref } from 'react'
import { agent } from '../../agent'
import type { Question } from '../../agent/types'
import { AgentError } from '../../agent/types'
import { NOT_FOUND } from '../../../shared/contract/error-codes'
import { ownWords } from '../../../shared/question-answers'
import { useUi } from '../../state/store'
import { readAsks } from '../../shell/asks-count'
import { Button, Icon } from '../../ui'
import { InputGroupAddon } from '@/components/ui/input-group'
import { questionOutcome } from '../approvals/question-words'
import { composerQuestion, settledHere, skip, useWaitingQuestions } from './waiting-questions'

/** What the composer's field hands the question: its keys while it is empty, and its words on Send. */
export interface QuestionControl {
  /** A key in the field. True when the question took it (the field does nothing more with it). */
  key(e: KeyboardEvent<HTMLTextAreaElement>): boolean
  /** Sends the field's words as the person's own answer. */
  send(text: string): void
}

type Answer = string | { text: string }

export function ComposerQuestion({ chatId, draft, touch, control, onAsking }: {
  chatId: string; draft: string; touch: boolean
  control: Ref<QuestionControl>
  onAsking: (asking: boolean) => void
}) {
  const q = composerQuestion(useWaitingQuestions(), chatId)
  const asking = q !== null
  useEffect(() => { onAsking(asking) }, [asking, onAsking])
  useEffect(() => () => onAsking(false), [onAsking])
  // Each question starts with its first option highlighted and nothing sent.
  return q === null ? null : <Asking key={q.id} q={q} draft={draft} touch={touch} control={control} />
}

function Asking({ q, draft, touch, control }: { q: Question; draft: string; touch: boolean; control: Ref<QuestionControl> }) {
  const [hi, setHi] = useState(0)
  const [busy, setBusy] = useState(false)
  // Set at once on a press (state lags a render), so a double press can't send twice.
  const pressing = useRef(false)
  const [error, setError] = useState<{ text: string; retry: Answer | null } | null>(null)
  const { showToast, followActiveRuns, patch } = useUi.getState()
  const titleId = useId()
  // The highlight is what Enter picks: only while the field is empty (with anything in it, Enter is the field's).
  const empty = draft === ''
  const rows = useRef<(HTMLButtonElement | null)[]>([])

  const answer = (a: Answer) => {
    if (pressing.current) return
    pressing.current = true
    setBusy(true)
    setError(null)
    agent.answerQuestion(q.id, a).then(() => {
      settledHere(q.id)
      if (typeof a !== 'string') patch({ chatDraft: '' })
      void readAsks()
      // The answer resumes the chat on the server; the open thread follows the run that starts, as it does for a message it sent.
      followActiveRuns()
      showToast('Answer sent. Your Inhouse agent carries on.', { icon: 'check', ms: 4000 })
    }, (e: unknown) => {
      if (e instanceof AgentError && (e.code === 'conflict' || e.code === NOT_FOUND)) {
        // Answered by someone else, expired, withdrawn or gone: it no longer waits on this person, so the composer lets go
        // of it and says how it ended. The field keeps any words typed.
        settledHere(q.id)
        void readAsks()
        const now = e.code === 'conflict' && e.current ? e.current as unknown as Question : null
        const said = now ? questionOutcome(now, now.answeredBy !== null && now.answeredBy === agent.me()?.memberId) : null
        showToast(said ?? "This question isn't waiting for an answer any more.", { icon: 'info', ms: 6000 })
      } else if (e instanceof AgentError && e.code === 'unavailable') setError({ text: "Your answer is saved, but the chat couldn't be reached.", retry: a })
      else setError({ text: e instanceof AgentError ? e.message : 'Something went wrong. Try again.', retry: null })
    }).finally(() => { pressing.current = false; setBusy(false) })
  }

  const pick = (i: number) => { const o = q.options[i]; if (o !== undefined) answer(o) }
  const move = (by: number) => setHi(h => Math.min(q.options.length - 1, Math.max(0, h + by)))
  /** A digit that names an option: its index, else -1. */
  const digit = (key: string) => (/^[1-9]$/.test(key) && Number(key) <= q.options.length ? Number(key) - 1 : -1)

  // The composer reads this on each key and Send, so it always holds this render's draft and highlight.
  useImperativeHandle(control, () => ({
    key(e) {
      if (busy || !empty || e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing || e.keyCode === 229) return false
      const i = digit(e.key)
      if (i >= 0) { e.preventDefault(); pick(i); return true }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); move(e.key === 'ArrowDown' ? 1 : -1); return true }
      // A touch-only screen makes a new line on Enter (Composer.tsx): an option is tapped there.
      if (e.key === 'Enter' && !e.shiftKey && !touch) { e.preventDefault(); pick(hi); return true }
      return false
    },
    send(text) {
      const words = ownWords(text)
      if (words !== '') answer({ text: words })
    },
  }))

  // On an option row: the arrows move between the rows, a digit picks (Enter and Space press the row itself).
  const onRowKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return
    const i = digit(e.key)
    if (i >= 0) { e.preventDefault(); pick(i); return }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const next = Math.min(q.options.length - 1, Math.max(0, hi + (e.key === 'ArrowDown' ? 1 : -1)))
    setHi(next)
    rows.current[next]?.focus()
  }

  return (
    <InputGroupAddon align="block-start" aria-labelledby={titleId} data-composer-question={q.id} onClick={undefined}
      className="mb-1 w-auto cursor-default flex-col items-stretch gap-0 p-0 text-left font-normal text-foreground select-text">
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Icon name="chat_bubble" size={16} />
        <span className="min-w-0 flex-1">Your Inhouse agent asks</span>
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => skip(q.id)} className="-my-1 -mr-1 flex-none text-sm font-normal text-muted-foreground">Skip</Button>
      </div>
      <p id={titleId} className="m-0 mt-1.5 text-md font-strong tracking-card whitespace-pre-line wrap-anywhere text-foreground">{q.question}</p>
      <div className="mt-2 -ml-2.5 flex flex-col gap-0.5" onKeyDown={onRowKey}>
        {q.options.map((o, i) => (
          <button key={o} ref={el => { rows.current[i] = el }} type="button" disabled={busy} aria-keyshortcuts={String(i + 1)}
            data-highlighted={(empty && i === hi) || undefined} onMouseEnter={() => setHi(i)} onFocus={() => setHi(i)} onClick={() => pick(i)}
            className="flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left text-md text-foreground hover:bg-accent disabled:text-muted-foreground data-highlighted:bg-accent">
            <span aria-hidden="true" className="flex size-6 flex-none items-center justify-center rounded-md border border-border font-mono text-xs text-muted-foreground">{i + 1}</span>
            <span className="min-w-0 flex-1 wrap-anywhere">{o}</span>
            {empty && i === hi && !busy && <span aria-hidden="true" className="flex-none font-mono text-xs text-muted-foreground">Enter</span>}
          </button>
        ))}
      </div>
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
