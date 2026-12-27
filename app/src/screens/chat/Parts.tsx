// Message parts inside an answer's card (decision D2): the agent's text (about 700px wide), a table between hairlines,
// routines and skills as inset blocks, the "worked for" row, the not-in-this-stage pill, the error line and suggested
// questions. The card itself is the thread's (Chats.tsx): a part draws no card of its own. A draft to approve is the
// exception: it is its own card after the answer's (`ApprovalCard`), drawn by the thread. The sources row is `SourcesRow`.
import { memo, useContext, useEffect, useLayoutEffect } from 'react'
import type { MessagePart } from '../../agent/types'
import { parseHostlist } from '../../../shared/contract/settings-table'
import { withoutJobDoneLine } from '../../../shared/job-done-line'
import { draftView } from '../../state/derive'
import { useCtx, useUi } from '../../state/store'
import { useFromSlack } from './from-slack'
import { Button, Icon } from '../../ui'
import { Markdown } from './markdown'
import { painted } from '../../lib/marks'
import { useLiveBlock } from '../../state/live-words'
import { useRevealed } from './reveal'
import { MODEL_OFF_TEXTS } from './notes'
import { DiagramsBeforeContext } from './diagram-numbers'
import { cn } from '@/lib/utils'
import { SuggestionChip } from '../../ui/chat'
import { CONFIRMATION_SHEET, Confirmation, ConfirmationButtons, ConfirmationResult } from '../../ui/agent'
import { AskPart } from './ask-part'
import { QuestionPart } from './question-part'
import { RoutinePart } from './RoutinePart'
import { MemoryPart } from './memory-part'

const OPEN_LINK = 'flex flex-none items-center gap-0.5 text-base text-foreground-3 hover:text-foreground'
/** A routine or skill inside the answer's card: an inset block a step off the card. */
const INSET = 'box-border max-w-full rounded-2xl border border-divider bg-muted px-4 py-3.5'

function CardHead({ icon, iconSize = 21, tile = 'bg-primary', kicker, title, openLabel, onOpen }: {
  icon: string; iconSize?: number; tile?: string; kicker: string; title: string; openLabel: string; onOpen: () => void
}) {
  return (
    <div className="flex items-center gap-3">
      <span aria-hidden="true" className={cn('flex size-10 flex-none items-center justify-center rounded-full text-primary-foreground', tile)}>
        <Icon name={icon} size={iconSize} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-sm text-muted-foreground">{kicker}</div>
        <div className="text-md font-strong tracking-card wrap-anywhere">{title}</div>
      </div>
      <button type="button" onClick={onOpen} aria-label={`${openLabel}: ${title}`} className={OPEN_LINK}>
        Open<Icon name="chevron_right" size={18} />
      </button>
    </div>
  )
}

/** A draft the agent made for approval: its own card after the answer's, in the brand-tint sheet look Today's cards use. */
export function ApprovalCard({ problemId }: { problemId: string }) {
  const ctx = useCtx()
  const approve = useUi(s => s.approve)
  const openProblem = useUi(s => s.openProblem)
  // A saved chat can name a draft the agent's data doesn't have now (another scenario, day one): say so, don't crash.
  if (!ctx.data.problems.some(p => p.id === problemId)) {
    return <div className={cn(CONFIRMATION_SHEET, 'text-sm text-muted-foreground')}>This draft isn't in today's list.</div>
  }
  const dv = draftView(ctx, problemId)
  const done = !!dv.approvedAt
  // Money and customer messages are approved from the panel, never with one tap.
  const sensitive = !!(dv.problem.draft.money || dv.problem.draft.customer)
  return (
    <Confirmation data-approval icon="edit_note" kicker="Drafted for your approval" title={dv.draftTitle} openLabel="Open draft"
      onOpen={() => openProblem(problemId)} body={dv.body} bodyLabel={dv.bodyLabel ?? undefined}>
      {!done && (
        <ConfirmationButtons>
          {sensitive
            ? <Button onClick={() => openProblem(problemId)}>Review</Button>
            : <>
                <Button onClick={() => { void approve(problemId) }}>{dv.cta}</Button>
                <Button variant="soft" onClick={() => openProblem(problemId)}>Review and edit</Button>
              </>}
        </ConfirmationButtons>
      )}
      {done && (
        <ConfirmationResult line={dv.approvedLine.replace(' · logged in Activity', '')} />
      )}
    </Confirmation>
  )
}

/** A text block whose words are still live (state/live-words.ts): its turn and block number. */
export type LiveBlock = { turnId: string; block: number }

/**
 * The agent's text, one element from its first live word to its stored form: while `live`, it reads its block's words as
 * the model writes them (unchecked, so inert: markdown's `unchecked`); when the stored part takes over (Chats.tsx keys it
 * as its live block) the same element carries on with the checked text, its reveal where it was and its code and diagram
 * nodes kept. Text of a turn the view saw running shows a few words at a time (reveal.ts). The conversation is a live
 * region, so while stored words are still being revealed the part tells the log it is busy (`onBusy`, which sets aria-busy
 * on the log itself: the one place a screen reader looks), and the whole text is announced once, when it is all there.
 * While live the thread sets that itself (its status line says `words`), so a batch of words never redraws the thread.
 * `memo` with React's own comparison: a thread redraw skips a text none of whose props changed. All else it shows comes
 * through a hook or a context, which redraw it themselves.
 */
const TextPart = memo(function TextPart({ id, chat, text, live, linksChecked, toolLinks, animate, streaming, webFetchHosts, onBusy }: { id: string; chat: string | undefined; text: string; live?: LiveBlock; linksChecked: boolean; toolLinks?: readonly string[]; animate: boolean; streaming: boolean; webFetchHosts?: string; onBusy?: (id: string, busy: boolean) => void }) {
  const liveText = useLiveBlock(live === undefined ? undefined : chat, live?.turnId, live?.block)
  // A stored answer's trailing done line is the job engine's signal, not words for the person: it is drawn
  // without it (the stored text keeps it). Words still being written keep theirs: the turn is not final yet.
  const words = live === undefined ? withoutJobDoneLine(text) : liveText ?? ''
  const { shown, done } = useRevealed(words, animate, chat === undefined ? undefined : { chat, id })
  // The speed marks (lib/marks.ts): the first words of a turn this tab saw running (or written live) are on screen, and its
  // last stored text is whole.
  const hasWords = shown.length > 0
  const marked = animate || live !== undefined
  useEffect(() => { if (marked && chat !== undefined && hasWords) painted('first-words', chat) }, [marked, chat, hasWords])
  const stored = live === undefined
  useEffect(() => { if (stored && animate && chat !== undefined && done && text.length > 0) painted('last-word', chat, true) }, [stored, animate, chat, done, text.length])
  const diagramsBefore = useContext(DiagramsBeforeContext).get(id) ?? 0
  useLayoutEffect(() => {
    if (done || !onBusy || !stored) return
    onBusy(id, true)
    return () => onBusy(id, false)
  }, [id, done, onBusy, stored])
  // A partially streamed or revealed bare URL can look like a different destination. While the text is still coming, half-written markdown is closed for the moment.
  const coming = streaming || !stored || !done
  const linkHosts = coming ? [] : parseHostlist(webFetchHosts ?? '') ?? []
  // A stored part's tool links hold while it is revealed too: the answer check kept the text touching one on the promise
  // that it draws as a link, never as its label and then its address. The stamp is exact: a half-revealed address is a
  // tool link only if it is one itself.
  // While its words are still coming it holds at least one line, whatever the line before it was: a note's first frame is
  // never shorter than one line of its text, so the thread never gets shorter for a frame and a view held at the very end
  // (a question pinned) is never pulled up and put back.
  return (
    <div className={cn('max-w-answer-measure min-w-0 text-md leading-reading text-pretty wrap-anywhere', !done && 'min-h-lh')}><Markdown text={shown} linkHosts={linkHosts} toolLinks={stored ? toolLinks : undefined} live={coming} unchecked={!stored} linksChecked={linksChecked} diagramsBefore={diagramsBefore} /></div>
  )
})

/**
 * `animate`: this part is of a turn the view saw running, so its text is revealed (a part from a saved chat isn't). `chat`:
 * the chat's id, so a part revealed once is not revealed again. `live`: a text block still being written (`part` is then
 * an empty text part; its words are read from the live words). `onBusy`: see TextPart.
 */
export function AgentPart({ part, trace, id, chat, animate = false, streaming = false, live, onBusy }: { part: MessagePart; trace: string; id: string; chat?: string; animate?: boolean; streaming?: boolean; live?: LiveBlock; onBusy?: (id: string, busy: boolean) => void }) {
  const go = useUi(s => s.go)
  const ask = useUi(s => s.ask)
  const retryAnswer = useUi(s => s.retryAnswer)
  const openModelMenu = useUi(s => s.openModelMenu)
  const fromSlack = useFromSlack()
  const openTrace = useUi(s => s.openTrace)
  const { agent } = useCtx()

  switch (part.type) {
    case 'text':
      return <TextPart id={id} chat={chat} text={part.text} live={live} linksChecked={part.linksChecked === true} toolLinks={part.toolLinks} animate={animate} streaming={streaming} webFetchHosts={agent.settings['t:webfetch']} onBusy={onBusy} />

    case 'table': {
      const t = part.table
      return (
        <div className="box-border w-prose-measure max-w-full tabular-nums">
          <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <Icon name={t.icon ?? 'local_shipping'} size={16} className="text-foreground" />
            <b className="font-semibold text-foreground">{t.title}</b>· {t.summary}
          </div>
          {/* A wide table scrolls sideways inside the card instead of being cut, by keyboard too. The rows take the
              table's full width, so their lines run under every column. */}
          <div role="region" aria-label={`Table: ${t.title}`} tabIndex={0} className="mt-2 overflow-x-auto border-y border-divider">
            <div className="min-w-fit divide-y divide-divider">
            {t.rows.map(o => (
              <div key={o.order} className="flex min-h-10 items-center gap-2.5 text-sm">
                <span className="w-14 flex-none font-mono text-xs">{o.order}</span>
                <span className="w-14.5 flex-none text-muted-foreground">{o.age}</span>
                <span className="min-w-0 flex-1 text-foreground-2">{o.why}</span>
                <span className="w-12 flex-none text-right font-strong">{o.value}</span>
              </div>
            ))}
            </div>
          </div>
        </div>
      )
    }

    case 'approval':
      return <ApprovalCard problemId={part.problemId} />

    case 'skill':
      return (
        <div className={cn(INSET, 'w-prose-measure')}>
          <CardHead icon="menu_book" iconSize={20} kicker="Created skill" title={part.skill.name} openLabel="Open skill" onOpen={() => go('skills')} />
          <div className="mt-3 text-base leading-normal text-foreground-2">{part.skill.desc}</div>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {[`Reads ${part.skill.tools}`, part.skill.mode].map(c => (
              <span key={c} className="inline-flex h-7 items-center rounded-md bg-fill-hover px-2.5 text-xs">{c}</span>
            ))}
          </div>
        </div>
      )

    case 'routine':
      return <RoutinePart card={part.routine} />

    case 'workRow':
      // No time of its own: the thread's time markers say when (UI_BASE_V2 decision 7), so a time never shows twice. No
      // tooltip: its words and the chevron already say it opens; its name tells a screen reader where to.
      return (
        <button type="button" onClick={() => openTrace(trace)} aria-label={`${part.text}. See every step`}
          className="-ml-2 flex h-7.5 items-center gap-2 self-start rounded-md pr-1.5 pl-2 text-sm text-foreground-3 hover:bg-fill-hover hover:text-foreground">
          <Icon name="check" size={16} />
          <span>{part.text}</span>
          <Icon name="chevron_right" size={17} />
        </button>
      )

    case 'notInThisStage':
      return (
        <div className="inline-flex min-h-8 items-center gap-1.5 self-start rounded-full border border-dashed border-border-strong px-3 text-sm text-muted-foreground">
          <Icon name="lock" size={14} />{part.text}
        </div>
      )

    // Try again replaces the failed run, so a routine or skill it carried on is updated, not made a second time.
    case 'error':
      return (
        <div className="box-border flex max-w-prose-measure items-center gap-3 text-base leading-normal">
          <Icon name="error" size={19} className="text-destructive" />
          <span className="min-w-0 flex-1">{part.text}</span>
          {MODEL_OFF_TEXTS.some(t => part.text.startsWith(t)) && !fromSlack && <Button variant="soft" onClick={() => openModelMenu()}>Pick another model</Button>}
          {/* No question to ask again: the turn was the server's own (a job's or an action's), never the person's words. */}
          {part.retryQuestion !== '' && !fromSlack && <Button variant="soft" onClick={() => { retryAnswer(id, trace, part.retryQuestion) }}>Try again</Button>}
        </div>
      )

    // The off-script answer's suggested questions (decision D8): each chip asks it.
    case 'suggestions':
      return (
        <div className="flex flex-wrap gap-2 self-start">
          {part.questions.map(q => <SuggestionChip key={q} question={q} onAsk={x => { void ask(x) }} />)}
        </div>
      )

    // Stage 1 M2-H: an action the agent proposed. The card reads itself (`action(id)`) and offers what `can` allows.
    case 'ask':
      return <AskPart actionId={part.actionId} />

    // The question the agent asked: the person answers it here, or on Approvals.
    case 'question':
      return <QuestionPart questionId={part.questionId} />

    // A team rule the agent proposed: an admin decides on it here.
    case 'memory':
      return <MemoryPart rule={part.rule} />

    // A newer server's part (agent/read-parts.ts): this tab's code can't draw it, the code a reload brings can.
    case 'unknown':
      return (
        <div className="flex max-w-prose-measure items-center gap-3 text-base text-muted-foreground">
          <span className="min-w-0">Reload to see this part</span>
          <Button variant="soft" size="sm" onClick={() => location.reload()}>Reload</Button>
        </div>
      )
  }
}
