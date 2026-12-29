// The chat's `question` part: the question the agent asked. While it waits, the composer asks it (ComposerQuestion.tsx),
// so the thread shows nothing; once it leaves the open list (answered here or anywhere else, expired, withdrawn) it is
// read again and shows how it ended. A connect card or a Library delete card is the card the person answers here, as on Approvals. One that isn't
// open is read by its id (route 140's `settled`), so after a reload the card still says how it ended ("You answered:
// Blue"); one that can't be read says only that it isn't waiting, except on a routine run's page (the team's to read),
// where it was asked of someone else: its open read and its settled read are only for the person asked. The list of open questions is read once for every card
// the thread mounts at the same time. A card read before in this tab (the chat opened again) draws as it was last read
// (kept-cards.ts) and reads itself again behind it: "Loading the question." shows only for a card never read here, once it is slow (QuestionLoading.tsx).
import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import { agent } from '../../agent'
import type { Question } from '../../agent/types'
import { Button } from '../../ui'
import { CONFIRMATION_SHEET } from '../../ui/agent/confirmation-sheet'
import { cn } from '@/lib/utils'
import { useUi } from '../../state/store'
import { QuestionCard } from '../approvals/QuestionCard'
import { openQuestions } from '../approvals/open-questions'
import { isSkipped, useWaitingQuestions } from './waiting-questions'
import { noteQuestion } from './card-fold'
import { keepQuestion, lastQuestion } from './kept-cards'
import { QuestionLoading } from './QuestionLoading'
import { carryOn } from './carry-on'
import { ComposerAsksContext } from './composer-asks'
import { isChoiceCard } from '../../../shared/library-delete-card'

/** `again`: read on the person's Try again. */
type Read = { state: 'loading'; again?: true } | { state: 'card'; question: Question } | { state: 'settled' } | { state: 'error' }

/** The card as last read in this tab, or loading for one never read here. */
function lastRead(questionId: string): Read {
  const q = lastQuestion(questionId)
  return q === undefined ? { state: 'loading' } : q === null ? { state: 'settled' } : { state: 'card', question: q }
}

export function ChatQuestion({ questionId }: { questionId: string }) {
  const followActiveRuns = useUi(s => s.followActiveRuns)
  const [read, setRead] = useState<Read>(() => lastRead(questionId))
  // Drawn from this tab's memory until its first read lands: its answers wait until then (it may have settled elsewhere).
  const [reread, setReread] = useState(() => lastQuestion(questionId) === undefined)
  // Each read is the open list, then the settled read when the list doesn't hold it (sent with the list when this tab last
  // read it settled, as it most likely still is). Only the newest read's answer is drawn, so an older one that lands late
  // (a question asked again meanwhile) never draws it as settled.
  const latest = useRef(0)
  const load = useCallback(() => {
    const n = ++latest.current
    const last = lastQuestion(questionId)
    const find = (list: Question[]) => list.find(q => q.id === questionId)
    const question = last === null || (last !== undefined && last.state !== 'open')
      ? Promise.all([openQuestions(), agent.settledQuestion(questionId)]).then(([list, settled]) => find(list) ?? settled)
      : openQuestions().then(list => find(list) ?? agent.settledQuestion(questionId))
    question
      .then(
        question => {
          if (n !== latest.current) return
          // What it read tells the thread too: one settled elsewhere (on Approvals) folds into its turn's steps.
          keepQuestion(questionId, question)
          if (question) noteQuestion(question)
          setRead(question ? { state: 'card', question } : { state: 'settled' })
          setReread(true)
        },
        (e: unknown) => { if (n !== latest.current) return; console.warn('Inhouse: could not read the question.', e); setRead({ state: 'error' }); setReread(true) },
      )
  }, [questionId])
  useEffect(() => { load() }, [load])
  // Asked (or asked again after a retry) while this card shows something else: read it again.
  useEffect(() => agent.onQuestionUpdated(u => { if (u.questionId === questionId && u.state === 'open') load() }), [questionId, load])

  // Open, not a card with its own body (a connect card, a Library delete card) and not skipped: the composer asks it, on a
  // page that has one (a routine run's has none: the card is drawn there). Once the live list no longer holds it, it is read again (settled).
  const composerAsks = useContext(ComposerAsksContext)
  const waiting = useWaitingQuestions()
  // The composer may have its list before this card's own read lands: nothing is loading then either.
  const asked = read.state === 'card' ? read.question : read.state === 'loading' ? waiting?.find(q => q.id === questionId) : undefined
  const inComposer = composerAsks && asked?.state === 'open' && !isChoiceCard(asked) && !isSkipped(questionId)
  useEffect(() => {
    if (inComposer && waiting !== null && !waiting.some(q => q.id === questionId)) load()
  }, [inComposer, waiting, questionId, load])
  if (inComposer) return null

  // The answer resumes the chat on the server; the open thread follows the run that starts, as it does for a message it sent.
  // The answered question tells the thread, which folds it into the turn's steps (card-fold.ts).
  const answered = (q: Question) => {
    keepQuestion(questionId, q)
    noteQuestion(q)
    // The thread's line says the agent carries on until the turn the answer resumes is here (carry-on.ts).
    if (q.chatId !== null) carryOn(q.chatId)
    followActiveRuns()
  }
  if (read.state === 'card') return <QuestionCard key={`${read.question.id}:${read.question.state}`} question={read.question} onAnswered={answered} held={!reread} />
  if (read.state === 'loading') return <QuestionLoading now={read.again} />
  return (
    <div role="group" aria-label="Question from your Inhouse agent" data-question={read.state} className={cn(CONFIRMATION_SHEET, 'flex w-prose-measure flex-wrap items-center gap-2 text-sm text-muted-foreground')}>
      {read.state === 'settled' && <span className="min-w-0 flex-1">{composerAsks ? "Your Inhouse agent asked a question here. It isn't waiting for an answer any more." : 'Your Inhouse agent asked someone else on your team a question here.'}</span>}
      {read.state === 'error' && (
        <>
          <span className="min-w-0 flex-1">Couldn't read the question.</span>
          <Button variant="outline" size="sm" onClick={() => { setRead({ state: 'loading', again: true }); load() }}>Try again</Button>
        </>
      )}
    </div>
  )
}
