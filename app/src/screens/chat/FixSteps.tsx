// The steps of a whole fix on its card, in order: each a button that opens what it changes in full, inside the card, with a
// short line under its title while it's closed. Once the card is answered each says where it is, live. A step that needs a
// check is settled here, on its own id and revision. The card's shell, its answers and its reads are AskCard's.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { agent } from '../../agent'
import type { ActionCard, ActionItem, ActionResolution, ActionStep } from '../../agent/types'
import { cn } from '@/lib/utils'
import { fmtCount } from '../../lib/format'
import { display } from '../../state/display'
import { Button, Icon } from '../../ui'
import { refusalOf, riskLine } from './ask-card'
import { SheetDetails, SingleRows } from './card-rows'
import { CardLogo } from './card-logo'
import { goingLine, stepAsks, stepCard, stepLine, stepStatus } from './fix-steps'
import type { StepMark } from './fix-steps'
import { cardTitle } from './item-detail'
import { ItemOutcome } from './ItemOutcome'
import { ItemRowView } from './ItemRow'
import { ResolveAnswers } from './ResolveAnswers'
import { amountFirst } from './spend-words'
import { argRows, inputsOf, isUnreviewed } from './unreviewed'

type Resolve = (step: ActionStep, outcome: ActionResolution, item?: number) => void

/** A mark for each tool the steps use, once. */
export function StepsLogos({ steps }: { steps: readonly ActionStep[] }) {
  return <>{[...new Set(steps.map(s => s.tool.accountId))].map(id => <CardLogo key={id} accountId={id} />)}</>
}

/** Rows a step's list shows before it scrolls in its own box, so a long one never pushes the answers off the screen. */
const TALL = 10

/** A step as it was read. */
const atRev = (s: ActionStep) => `${s.id}@${s.rev}`

/** Every item of a step's batch: its first lines at once, then all of them as they are read (again when the step moves on). */
function StepItems({ step, busy, whole, onRead, onResolve }: { step: ActionStep; busy: boolean; whole: boolean; onRead: (step: string) => void; onResolve: Resolve }) {
  const batch = step.batch!
  const [items, setItems] = useState<ActionItem[]>(() => batch.firstRows.map((row, i) => ({ n: i + 1, line: batch.firstLines[i] ?? '', row, state: 'pending', ...(batch.firstDetails?.[i] ? { detail: batch.firstDetails[i] } : {}) })))
  const [error, setError] = useState<string | null>(null)
  const [tries, setTries] = useState(0)
  /** The step's revision the whole list was last read at: until it's this one, an item's state and what it may be answered aren't known. */
  const [readAt, setReadAt] = useState<number | null>(null)
  const at = atRev(step)
  useEffect(() => {
    let live = true
    const read = async () => {
      const all: ActionItem[] = []
      for (let after: number | undefined = 0; after !== undefined;) {
        const page = await agent.actionItems(step.id, after)
        if (!live) return
        all.push(...page.items)
        after = page.next
        // The rows already here keep their place: only the ones read replace them.
        setItems(old => [...all, ...old.slice(all.length)])
      }
      if (all.length >= batch.itemCount) onRead(at)
    }
    read().then(() => { if (live) { setError(null); setReadAt(step.rev) } }, (e: unknown) => { if (live) setError(refusalOf(e).text) })
    return () => { live = false }
  }, [step.id, step.rev, at, batch.itemCount, onRead, tries])
  const count = fmtCount(batch.itemCount, display())
  // In the panel nothing scrolls in a box of its own, where the rest would be easy to miss.
  const tall = !whole && batch.itemCount > TALL
  return (
    <>
      <div className={cn(tall && 'max-h-80 overflow-y-auto overscroll-contain')} data-step-items {...(tall ? { tabIndex: 0, role: 'region', 'aria-label': `All ${count} changes of step ${step.n}` } : {})}>
        <ul className="m-0 list-none p-0">
          {items.map(it => (
            <ItemRowView key={it.n} row={it.row} detail={it.detail} data-item={it.n} data-item-state={it.state}>
              <ItemOutcome item={it} answers={stepAsks(step)} disabled={busy || readAt !== step.rev} onResolve={outcome => onResolve(step, outcome, it.n)} />
            </ItemRowView>
          ))}
        </ul>
      </div>
      {items.length < batch.itemCount && error === null && <p role="status" className="m-0 pt-2 text-sm text-muted-foreground">{`Loading ${fmtCount(items.length, display())} of ${count}.`}</p>}
      {error !== null && (
        <div role="alert" className="flex flex-wrap items-center gap-2 pt-2 text-sm text-destructive-text">
          <span className="min-w-0 flex-1">{error}</span>
          <Button variant="outline" size="sm" onClick={() => { setError(null); setTries(n => n + 1) }}>Try again</Button>
        </div>
      )}
    </>
  )
}

const MARK: Readonly<Record<Exclude<StepMark, 'number'>, { icon: string; className: string }>> = {
  going: { icon: 'progress_activity', className: 'animate-spin text-brand motion-reduce:animate-none' },
  done: { icon: 'check', className: 'text-success' },
  part: { icon: 'error', className: 'text-warning-text' },
  failed: { icon: 'error', className: 'text-destructive' },
  check: { icon: 'error', className: 'text-warning-text' },
}
const WARNS: ReadonlySet<StepMark> = new Set(['part', 'failed', 'check'])

function Step({ card, step, busy, whole, onRead, onResolve }: { card: ActionCard; step: ActionStep; busy: boolean; whole: boolean; onRead: (step: string) => void; onResolve?: Resolve }) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  // Closed until pressed, but for a batch step with items to settle: they are what the card waits for.
  const [pressed, setPressed] = useState<boolean | null>(null)
  const asks = onResolve !== undefined && stepAsks(step)
  const open = whole || (pressed ?? (asks && step.batch !== undefined))
  const own = stepCard(card, step)
  const inputs = inputsOf(own)
  const args = isUnreviewed(own) ? argRows(amountFirst(inputs.card)) : null
  // One yes runs every step, opened or not, so a closed step on a tool nobody has reviewed shows its card's rows.
  const hidden = inputs.unknown ? Math.max(0, inputs.card.lines.length - inputs.cap) : 0
  const { mark, word, why } = stepStatus(card, step)
  const line = inputs.unknown ? null : stepLine(step)
  const title = cardTitle(own)
  const warns = WARNS.has(mark)
  const risk = riskLine(own)
  const settle: Resolve = (s, outcome, item) => {
    // The pressed answer goes with its state: the keyboard stays on the step.
    trigger.current?.focus()
    onResolve?.(s, outcome, item)
  }
  const head = (
    <>
      <span className="flex h-5 w-4 flex-none items-center text-sm text-muted-foreground tabular-nums">
        <span className="sr-only">Step </span>
        {mark === 'number' ? step.n : <><span className="sr-only">{step.n}</span><Icon name={MARK[mark].icon} size={16} className={MARK[mark].className} /></>}
        <span className="sr-only">{` of ${card.steps!.items.length}. `}</span>
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-base leading-5 font-medium text-foreground wrap-anywhere" data-step-title>{title}</span>
        {line !== null && !open && <span className="mt-0.5 block text-sm leading-body text-muted-foreground wrap-anywhere" data-step-line>{line}</span>}
        {/* Said with the step closed too: one yes answers them all, and this can be money someone has to pay by hand. */}
        {!open && step.detail?.note && <span className="mt-0.5 block text-sm leading-body text-muted-foreground wrap-anywhere" data-step-note>{step.detail.note}</span>}
      </span>
      {word !== null && <span className={cn('flex-none text-sm leading-5', warns ? 'font-medium text-warning-text' : 'text-muted-foreground')} data-step-word><span className="sr-only">. </span>{word}</span>}
      {!whole && <Icon name="expand_more" size={18} className={cn('mt-px flex-none text-muted-foreground transition group-hover/step:text-foreground', open && 'rotate-180')} />}
    </>
  )
  return (
    <li className="border-b border-divider last:border-b-0" data-step={step.n} data-step-state={step.state}>
      {whole ? <div className="flex items-start gap-3 py-3">{head}</div> : (
        <button ref={trigger} type="button" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setPressed(!open)}
          className="group/step flex w-full items-start gap-3 rounded-xs py-3 text-left">{head}</button>
      )}
      {inputs.unknown && !open && (
        <div className="pb-3 pl-7">
          <SingleRows card={inputs.card} args={args} limit={inputs.cap} />
          {hidden > 0 && <p className="m-0 mt-0.5 text-sm text-muted-foreground" data-step-more>{`and ${fmtCount(hidden, display())} more`}</p>}
        </div>
      )}
      {(why !== null || (asks && !step.batch)) && (
        <div className="pb-3 pl-7">
          {why !== null && <p className={cn('m-0 text-sm leading-body text-pretty wrap-anywhere', warns ? 'text-warning-text' : 'text-muted-foreground')} data-step-why>{why}</p>}
          {asks && !step.batch && <ResolveAnswers of={title} seenOnly={step.partDone === true} disabled={busy} onResolve={outcome => settle(step, outcome)} />}
        </div>
      )}
      {open && (
        <div id={id} className="pb-3 pl-7" data-step-details>
          {step.batch
            ? <><SheetDetails card={{ ...own, lines: [] }} unreviewed={false} args={null} className="-mt-2 mb-1" /><StepItems step={step} busy={busy} whole={whole} onRead={onRead} onResolve={settle} /></>
            : <SheetDetails card={inputs.card} unreviewed={isUnreviewed(own)} args={args} full={whole} className="-mt-2" />}
          {risk && <p className="m-0 mt-2 text-sm text-warning-text">{risk}</p>}
          {step.state === 'done' && step.result && why === null && <p className="m-0 mt-2 text-sm text-foreground-2" data-step-result>{step.result}</p>}
        </div>
      )}
    </li>
  )
}

/**
 * `onResolve`: none in a card's panel, where no step is settled. `whole`: every step is open and nothing in it is
 * folded, so one yes to all of them has everything in view; `onWaits` hears while a step's items aren't all read.
 */
export function FixSteps({ card, busy = false, whole = false, onWaits, className, onResolve }: { card: ActionCard; busy?: boolean; whole?: boolean; onWaits?: (waits: boolean) => void; className?: string; onResolve?: Resolve }) {
  const [read, setRead] = useState<ReadonlySet<string>>(new Set())
  const onRead = useCallback((step: string) => setRead(r => new Set([...r, step])), [])
  const waits = whole && card.steps!.items.some(s => s.batch !== undefined && !read.has(atRev(s)))
  // Before the paint, so no yes ever stands beside rows that aren't here.
  useLayoutEffect(() => { onWaits?.(waits); return () => onWaits?.(false) }, [waits, onWaits])
  return (
    <div className={className} data-fix-steps>
      <ol className="m-0 list-none p-0" aria-label="Steps">
        {card.steps!.items.map(s => <Step key={s.id} card={card} step={s} busy={busy} whole={whole} onRead={onRead} onResolve={onResolve} />)}
      </ol>
      <p role="status" className="sr-only">{goingLine(card)}</p>
    </div>
  )
}
