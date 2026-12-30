// The parts a plugin's own page repeats, whatever the plugin is (a connector, Slack, a skill): questions to try as cards,
// the main column beside a side rail, the card its rows sit in, and the rail's titled lists. Pages fill them and never
// rebuild the look.
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { keepUnitsTogether } from '../agent/clock'
import { Icon } from './index'

/** The card rows sit in, its hairline drawn outside it so a row keeps the card's full width. */
export const PANEL = 'rounded-3xl bg-card ring-1 ring-border'
/** One part's title, the same on every plugin's page. */
export const PART_TITLE = 'text-md font-medium'

/** What follows a title sits closer the smaller it is: cards, then a list's rows, then key and value rows. `access` lines its title up with the rail's beside it. */
const TITLE_GAP = { access: 'mb-2.5 min-h-8', cards: 'mb-3', rows: 'mb-1.5', facts: 'mb-1', none: '' } as const

/** A titled part of the page. `action` sits at the title's end. */
export function DetailSection({ title, action, gap = 'cards', children, className }: {
  title: string; action?: ReactNode; gap?: keyof typeof TITLE_GAP; children: ReactNode; className?: string
}) {
  return (
    <section aria-label={title} className={className}>
      <div className={cn('flex items-center justify-between gap-3', TITLE_GAP[gap])}>
        <h2 className={PART_TITLE}>{title}</h2>
        {action}
      </div>
      {children}
    </section>
  )
}

/** The main column beside the side rail; the rail goes under it when the page is narrow. `main`: what the main column's parts are spaced by. */
export function DetailColumns({ rail, railLabel, main = 'gap-8', children, className }: { rail: ReactNode; railLabel: string; main?: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn('flex flex-wrap items-start gap-7', className)}>
      <div className={cn('flex min-w-0 grow-999 basis-130 flex-col', main)}>{children}</div>
      <aside aria-label={railLabel} className="flex min-w-0 grow basis-detail-rail flex-col gap-7">{rail}</aside>
    </div>
  )
}

/** Questions to start a task with, one card each. Nothing at all when there are none. */
export function TryAsking({ questions, onAsk }: { questions: readonly string[]; onAsk: (question: string) => void }) {
  if (questions.length === 0) return null
  return (
    <DetailSection title="Try asking">
      <div className="grid grid-cols-asks gap-3">
        {questions.map(q => (
          // The button takes the hover and never moves: a card that lifted itself would slide out from under a pointer at its edge.
          <button key={q} type="button" data-try-asking onClick={() => onAsk(q)} className="group/ask flex cursor-pointer flex-col rounded-plugin-card text-left">
            <span data-card-face className="flex min-h-29 flex-1 flex-col justify-between gap-4.5 rounded-plugin-card bg-tile p-4 text-md leading-menu text-pretty transition duration-320 ease-plugin group-hover/ask:-translate-y-0.5 group-hover/ask:bg-card group-hover/ask:shadow-plugin-lift dark:group-hover/ask:bg-tile-hover">
              {keepUnitsTogether(q)}
              <Icon name="arrow_forward" size={20} className="text-muted-foreground transition duration-320 ease-plugin group-hover/ask:translate-x-0.75 group-hover/ask:text-brand" />
            </span>
          </button>
        ))}
      </div>
    </DetailSection>
  )
}

export interface DetailFact {
  label: string
  value: ReactNode
  /** What can be done about it, under the value. */
  action?: ReactNode
}

/** The rail's key and value rows, a hairline between them. */
export function DetailFacts({ facts }: { facts: readonly DetailFact[] }) {
  return (
    <dl>
      {facts.map((f, i) => (
        <div key={f.label} data-fact={f.label} className={cn('flex justify-between gap-3.5 py-2.25 text-sm', i > 0 && 'border-t border-border')}>
          <dt className="flex-none text-muted-foreground">{f.label}</dt>
          <dd className="flex min-w-0 flex-col items-end text-right wrap-anywhere">{f.value}{f.action}</dd>
        </div>
      ))}
    </dl>
  )
}

const RAIL_ROW = 'flex min-h-9 w-full items-center gap-2.5 text-left text-base text-foreground-2 wrap-anywhere'

/**
 * One line of a rail list: a mark and a name, its hover filling the rail's width. `onClick` absent: nothing to open.
 * `current`: the one that's open, in a list that picks what the page shows.
 */
export function RailRow({ mark, onClick, current, disabled, danger, label, hooks, children }: {
  mark?: ReactNode; onClick?: (() => void) | undefined; current?: boolean; disabled?: boolean; danger?: boolean
  /** The row's name, when its words alone don't say it. */
  label?: string; hooks?: Record<`data-${string}`, string | true>; children: ReactNode
}) {
  if (onClick === undefined) return <span className={cn(RAIL_ROW, 'py-1')}>{mark}{children}</span>
  return (
    // The hover reaches 8px past the text on both sides, so the marks stay on the titles' edge.
    <span className="-mx-2 flex">
      <button type="button" aria-label={label} aria-current={current === undefined ? undefined : current} disabled={disabled} onClick={onClick} {...hooks}
        className={cn(RAIL_ROW, 'cursor-pointer rounded-lg px-2 py-1 transition-colors hover:bg-fill hover:text-foreground disabled:cursor-default',
          current === true && 'bg-fill font-medium text-foreground', danger && 'text-level-block hover:text-level-block', mark === undefined && 'pl-9 text-muted-foreground')}>
        {mark}{children}
      </button>
    </span>
  )
}

/** A rail row's icon. */
export const RailIcon = ({ name }: { name: string }) => <Icon name={name} size={18} className="text-muted-foreground" />

/** A rail list: rows one under the other. */
export function RailList({ children, className }: { children: ReactNode; className?: string }) {
  return <ul className={cn('m-0 flex list-none flex-col p-0', className)}>{children}</ul>
}
