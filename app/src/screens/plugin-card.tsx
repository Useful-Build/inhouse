// The cards of the Connectors and Skills lists: a tile, a name with its line, and one thing at the end (a check, a "+",
// a button). The name's button covers the whole card, so a card is one tab stop plus whatever its end holds.
import { useId } from 'react'
import type { ComponentProps, ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { Icon, IconButton, SectionHeader } from '../ui'

/** The search beside a list's title: narrower on a small screen, so the button stays beside it. */
export const SEARCH = 'w-50 flex-none xl:w-66'

/** How many, after a section's title or in a switch. */
export const Count = ({ n }: { n: number }) => <>{' '}<span className="ml-0.5 font-normal text-muted-foreground tabular-nums">{n}</span></>

/** A titled group of cards: two columns, one on a phone. */
export function PluginSection({ title, count, children }: { title: string; /** Absent: how many isn't known. */ count: number | undefined; children: ReactNode }) {
  return (
    <section className="mt-7">
      <SectionHeader title={<>{title}{count !== undefined && <Count n={count} />}</>} className="mb-2.5" />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">{children}</div>
    </section>
  )
}

/** Lifts a card's own control over the name's cover, so a press on it is its own. */
export const CARD_END = 'relative z-raised flex flex-none items-center gap-1.5'

export function PluginCard({ tile, name, tag, line, warn, status, end, onOpen, live = onOpen !== undefined, hooks, cardHooks, locked }: {
  tile: ReactNode
  name: string
  /** Beside the name: who uses it, or that it's off. */
  tag?: ReactNode
  /** What it's for or what's wrong, whole however long: the card grows, and its neighbour with it. */
  line?: ReactNode
  /** The line says something is wrong. */
  warn?: boolean
  /** How it stands, at the end. Said with the name's button, as the tag and the line are. */
  status?: ReactNode
  /** The card's own controls, or what it reads, at the end. */
  end?: ReactNode
  /** Opens its page. Absent: the card itself does nothing. */
  onOpen?: (() => void) | undefined
  /** A press on the card does something, so it lifts under the pointer. */
  live?: boolean
  /** A test's hooks on the name's button, and on the card. */
  hooks?: Record<`data-${string}`, string | true>
  cardHooks?: Record<`data-${string}`, string | true>
  /** A skill a later stage includes. */
  locked?: boolean
}) {
  const id = useId()
  const [tagId, statusId] = [`${id}-tag`, `${id}-status`]
  const described = [tag && tagId, line && id, status && statusId].filter(Boolean).join(' ') || undefined
  const title = cn('text-md font-strong wrap-anywhere', locked && 'text-foreground-3')
  return (
    <div {...cardHooks} className={cn(
      'relative flex min-h-19 items-center gap-3.5 rounded-2xl bg-tile px-3.5 py-3',
      live && 'transition duration-150 hover:-translate-y-0.5 hover:bg-card hover:shadow-sheet-lift motion-reduce:transition-none motion-reduce:hover:translate-y-0 dark:hover:bg-tile-hover',
    )}>
      {tile}
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          {onOpen
            ? <button type="button" data-card-open {...hooks} aria-describedby={described} onClick={onOpen} className={cn(title, 'text-left focus-visible:outline-none after:absolute after:inset-0 after:rounded-2xl focus-visible:after:outline-2 focus-visible:after:outline-ring')}>{name}</button>
            : <span className={title}>{name}</span>}
          {tag && <span id={tagId} className="contents">{tag}</span>}
        </span>
        {line && <span id={id} className={cn('mt-0.5 block text-sm text-pretty wrap-anywhere', warn ? 'text-warning-text' : 'text-muted-foreground')}>{line}</span>}
      </span>
      {status && <span id={statusId} className="contents">{status}</span>}
      {end}
    </div>
  )
}

/** The "+" at the end of a card that isn't in use yet. `cover`: the card has nothing else to open, so a press anywhere on it adds. */
export function AddButton({ label, tip, cover, className, ...rest }: Omit<ComponentProps<typeof IconButton>, 'icon'> & { cover: boolean }) {
  return (
    <span className={cn('flex flex-none', !cover && CARD_END)}>
      <IconButton icon="add" size={18} label={label} tip={tip} {...rest}
        className={cn('rounded-lg bg-brand/12 text-brand-text hover:bg-brand/20 hover:text-brand-text', cover && 'after:absolute after:inset-0 after:rounded-2xl', className)} />
    </span>
  )
}

/** The check at the end of a card that is in use. */
export function InUse() {
  return <span role="img" aria-label="Connected" className="flex flex-none px-1.5 text-foreground-2"><Icon name="check" size={18} /></span>
}

/** Where a list has nothing to show: what that means, and the one way on. */
export function NothingHere({ title, text, children }: { title: string; text?: string; children?: ReactNode }) {
  return (
    <div className="mt-6 flex flex-col items-center gap-1 rounded-2xl bg-tile px-6 py-12 text-center">
      <div role="status">
        <p className="text-md font-strong text-pretty wrap-anywhere">{title}</p>
        {text && <p className="mt-1 text-sm text-pretty text-muted-foreground">{text}</p>}
      </div>
      {children && <div className="mt-3.5">{children}</div>}
    </div>
  )
}
