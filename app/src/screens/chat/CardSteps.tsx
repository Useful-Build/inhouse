// A settled question or approval as steps in its turn's opened row (bubbles.ts `cards`): what the agent asked, with the
// tool and a way to its details (a batch's full list, a single card's panel, the files of a Library delete card), then how it ended. Part of the lists chunk (StepsLists.tsx), so it loads on demand.
import { Suspense, lazy, useState, type ReactNode } from 'react'
import { agent } from '../../agent'
import type { ActionCard } from '../../agent/types'
import { fmtCount } from '../../lib/format'
import { display } from '../../state/display'
import { draftView } from '../../state/derive'
import { useCtx, useUi } from '../../state/store'
import { Button } from '../../ui'
import { Trace, TraceLine, TraceRowMark, TraceTitle } from '../../ui/agent'
import { hasSettledDetails, showsFullList } from './ask-card'
import { SettledCardDetails } from './AskCard'
import type { AgentMsg } from './bubbles'
import { cardFoldOf } from './card-fold'
import { actionFoldWords, questionFoldWords, type FoldWords } from './fold-words'
import { NO_CHANGE } from './change-slot'
import { cardTitle } from './item-detail'
import { LibraryDeleteBody } from '../approvals/LibraryDeleteBody'

const BatchSheet = lazy(async () => {
  const m = await import('./BatchSheet')
  return m === undefined ? new Promise<never>(() => {}) : { default: m.BatchSheet }
})

/** A settled card's sheet offers no answer (BatchSheet shows them only while the card waits or needs a check). */
const NO_ANSWER = () => { throw new Error('Inhouse: a settled card has no answer to send.') }

const LINE = 'w-full gap-2.5 px-1 py-0.5 text-sm'
const DETAIL = 'h-auto px-0 py-0 text-sm text-brand-text'

/** A batch's full list, opened from its step ("See all 450"): the same sheet its card opens, its items' outcomes. */
function SeeAll({ card }: { card: ActionCard }) {
  const [open, setOpen] = useState(false)
  const count = fmtCount(card.batch!.itemCount, display())
  return (
    <>
      <Button variant="link" size="sm" className={DETAIL} aria-haspopup="dialog" aria-label={`See all ${count}: ${cardTitle(card)}`} onClick={() => setOpen(true)}>
        {`See all ${count}`}
      </Button>
      {open && (
        <Suspense fallback={null}>
          <BatchSheet card={card} opened={card} whose={null} busy={false} refusal={null} onClose={() => setOpen(false)} onSawTip={() => {}} onAnswer={NO_ANSWER} {...NO_CHANGE} onResolve={NO_ANSWER} />
        </Suspense>
      )}
    </>
  )
}

function CardStep({ id, words, details }: { id: string; words: FoldWords; details: ReactNode }) {
  return (
    <div data-fold-card={id} className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-w-0 flex-col">
        <TraceLine className={LINE}>
          <TraceRowMark logo={null} icon={words.icon} iconSize={15} />
          <TraceTitle className="flex-1 whitespace-normal text-foreground wrap-anywhere">{words.asked}</TraceTitle>
        </TraceLine>
        {(words.facts || details) && (
          // Under the words, past the mark: the row's padding, the mark and the gap.
          <div className="flex flex-wrap items-center gap-x-1.5 pl-7.5 text-sm text-muted-foreground">
            {words.facts && <span className="wrap-anywhere">{words.facts}</span>}
            {words.facts && details && <span aria-hidden="true">·</span>}
            {details}
          </div>
        )}
      </div>
      <TraceLine data-fold-outcome className={LINE}>
        <TraceRowMark logo={null} icon={words.outcomeIcon} iconSize={15} />
        <TraceTitle className="flex-1 whitespace-normal text-foreground-2 wrap-anywhere">{words.outcome}</TraceTitle>
      </TraceLine>
    </div>
  )
}

/** The cards, in order. Each was folded because its state is known settled, so its words are here. */
export function CardSteps({ cards }: { cards: readonly AgentMsg[] }) {
  const ctx = useCtx()
  const openProblem = useUi(s => s.openProblem)
  return (
    <Trace data-fold-cards className="gap-1.5 *:has-[>[data-slot=trace-line]]:w-full">
      {cards.map(m => {
        const p = m.part
        if (p.type === 'approval') {
          // The demo's draft card: approved, its panel still opens (and takes it back while it can).
          const dv = draftView(ctx, p.problemId)
          const words: FoldWords = {
            icon: 'edit_note', asked: `Asked you to approve: ${dv.draftTitle}`, facts: null,
            outcomeIcon: 'check_circle', outcome: dv.approvedLine.replace(' · logged in Activity', ''),
          }
          return <CardStep key={m.id} id={m.id} words={words} details={<Button variant="link" size="sm" className={DETAIL} onClick={() => openProblem(p.problemId)}>Open draft</Button>} />
        }
        const fold = cardFoldOf(p)
        if (!fold) return null
        if (fold.kind === 'question') {
          const q = fold.question
          // The one list of which files the person said yes or no to: the question itself only counts them.
          const files = q.libraryDelete && <LibraryDeleteBody card={q.libraryDelete} open={false} busy={false} onAnswer={NO_ANSWER} className="mt-0.5 w-full" />
          return <CardStep key={m.id} id={m.id} words={questionFoldWords(q, q.answeredBy !== null && q.answeredBy === agent.me()?.memberId)} details={files} />
        }
        const details = fold.card.batch ? (showsFullList(fold.card) ? <SeeAll card={fold.card} /> : null) : hasSettledDetails(fold.card) ? <SettledCardDetails card={fold.card} className={DETAIL} /> : null
        return <CardStep key={m.id} id={m.id} words={actionFoldWords(fold.card)} details={details} />
      })}
    </Trace>
  )
}
