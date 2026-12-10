// The chat's `question` part: the question the agent asked, as the card the person answers (the same card Approvals
// lists). Only an open question has anything to answer. One that isn't open is read by its id (route 140's `settled`), so
// after a reload the card still says how it ended ("You answered: Blue"); one that can't be read says only that it isn't
// waiting. The list of open questions is read once for every card the thread mounts at the same time.
import { useCallback, useEffect, useRef, useState } from 'react'
import { agent } from '../../agent'
import type { Question } from '../../agent/types'
import { Button } from '../../ui'
import { CONFIRMATION_SHEET } from '../../ui/agent'
import { cn } from '@/lib/utils'
import { useUi } from '../../state/store'
import { QuestionCard } from '../approvals/QuestionCard'
import { openQuestions } from '../approvals/open-questions'
import { noteQuestion } from './card-fold'

type Read = { state: 'loading' } | { state: 'card'; question: Question } | { state: 'settled' } | { state: 'error' }

export function ChatQuestion({ questionId }: { questionId: string }) {
  const followActiveRuns = useUi(s => s.followActiveRuns)
  const [read, setRead] = useState<Read>({ state: 'loading' })
  // Each read is two requests (the open list, then the settled one): only the newest read's answer is drawn, so an older
  // one that lands late (a question asked again meanwhile) never draws it as settled.
  const latest = useRef(0)
  const load = useCallback(() => {
    const n = ++latest.current
    openQuestions()
      .then(async list => list.find(q => q.id === questionId) ?? await agent.settledQuestion(questionId))
      .then(
        question => {
          if (n !== latest.current) return
          // What it read tells the thread too: one settled elsewhere (on Approvals) folds into its turn's steps.
          if (question) noteQuestion(question)
          setRead(question ? { state: 'card', question } : { state: 'settled' })
        },
        (e: unknown) => { if (n !== latest.current) return; console.warn('Inhouse: could not read the question.', e); setRead({ state: 'error' }) },
      )
  }, [questionId])
  useEffect(() => { load() }, [load])
  // Asked (or asked again after a retry) while this card shows something else: read it again.
  useEffect(() => agent.onQuestionUpdated(u => { if (u.questionId === questionId && u.state === 'open') load() }), [questionId, load])

  // The answer resumes the chat on the server; the open thread follows the run that starts, as it does for a message it sent.
  // The answered question tells the thread, which folds it into the turn's steps (card-fold.ts).
  const answered = (q: Question) => { noteQuestion(q); followActiveRuns() }
  if (read.state === 'card') return <QuestionCard key={`${read.question.id}:${read.question.state}`} question={read.question} onAnswered={answered} />
  return (
    <div role="group" aria-label="Question from your Inhouse agent" data-question={read.state} className={cn(CONFIRMATION_SHEET, 'flex w-prose-measure flex-wrap items-center gap-2 text-sm text-muted-foreground')}>
      {read.state === 'loading' && <span className="min-w-0 flex-1" role="status">Loading the question.</span>}
      {read.state === 'settled' && <span className="min-w-0 flex-1">Your Inhouse agent asked a question here. It isn't waiting for an answer any more.</span>}
      {read.state === 'error' && (
        <>
          <span className="min-w-0 flex-1">Couldn't read the question.</span>
          <Button variant="outline" size="sm" onClick={() => { setRead({ state: 'loading' }); load() }}>Try again</Button>
        </>
      )}
    </div>
  )
}
