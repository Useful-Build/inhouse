// The chat's `question` part: the question the agent asked, as the card the person answers (the same card Approvals
// lists). Only an open question has anything to answer; once it isn't open the part says so, so a reload keeps the card
// in the thread. The list of open questions is read once for every card the thread mounts at the same time.
import { useCallback, useEffect, useState } from 'react'
import { agent } from '../../agent'
import type { Question } from '../../agent/types'
import { Button } from '../../ui'
import { CONFIRMATION_SHEET } from '../../ui/agent'
import { cn } from '@/lib/utils'
import { useUi } from '../../state/store'
import { QuestionCard } from '../approvals/QuestionCard'

type Read = { state: 'loading' } | { state: 'open'; question: Question } | { state: 'settled' } | { state: 'error' }

let reading: Promise<Question[]> | null = null
/** One read of route 140 for the cards asking at once: it makes the server check every wait. */
const openQuestions = (): Promise<Question[]> => (reading ??= agent.questions().finally(() => { reading = null }))

export function ChatQuestion({ questionId }: { questionId: string }) {
  const followActiveRuns = useUi(s => s.followActiveRuns)
  const [read, setRead] = useState<Read>({ state: 'loading' })
  const load = useCallback(() => {
    openQuestions().then(
      list => { const question = list.find(q => q.id === questionId); setRead(question ? { state: 'open', question } : { state: 'settled' }) },
      (e: unknown) => { console.warn('Inhouse: could not read the question.', e); setRead({ state: 'error' }) },
    )
  }, [questionId])
  useEffect(() => { load() }, [load])
  // Asked (or asked again after a retry) while this card shows something else: read it again.
  useEffect(() => agent.onQuestionUpdated(u => { if (u.questionId === questionId && u.state === 'open') load() }), [questionId, load])

  // The answer resumes the chat on the server; the open thread follows the run that starts, as it does for a message it sent.
  if (read.state === 'open') return <QuestionCard question={read.question} onAnswered={followActiveRuns} />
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
