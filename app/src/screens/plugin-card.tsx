// The cards of the Connectors and Skills lists: a tile, a name with its line, and one thing at the end (a check, a "+",
// a button). The name's button covers the whole card, so a card is one tab stop plus whatever its end holds. Under the
// pointer, or once focus is inside, a card's own actions take the place of its check.
import { useId, useRef, useState } from 'react'
import type { ComponentProps, ReactElement, ReactNode } from 'react'
import { DropdownMenu, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { Button, Icon, IconButton, MenuContent, MenuItem } from '../ui'
import { rememberTrigger } from '../ui/dialogs'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'

/** The search beside a list's title: narrower on a small screen, so the button stays beside it. */
export const SEARCH = 'w-50 flex-none xl:w-66'

/** How many, after a title or in a switch, whose segments (`data-spacing`) already keep their own gap. */
export const Count = ({ n }: { n: number }) => <span className="ml-0.75 font-normal text-muted-foreground tabular-nums in-data-spacing:ml-0">{n}</span>

/** A titled group of cards, two to a row. */
export function PluginSection({ title, count, fold, children }: {
  title: string
  /** Absent: how many isn't known. */
  count: number | undefined
  /** A long group folds to its first few: whether it's open, and what its button does. */
  fold?: { open: boolean; toggle: () => void } | undefined
  children: ReactNode
}) {
  return (
    <section aria-label={title} className="mt-7.5">
      <div className="mb-2.5 flex h-7 items-center justify-between px-0.5">
        <h2 className="text-md font-medium">{title}{count !== undefined && <>{' '}<Count n={count} /></>}</h2>
        {fold && (
          <Button variant="ghost" size="sm" aria-expanded={fold.open} aria-label={`${fold.open ? 'Show less' : 'Show all'}, ${title}`} onClick={fold.toggle}
            className="-mr-1.5 gap-1.75 rounded-plugin-small pr-1.5! pl-2.5! text-sm font-normal text-muted-foreground hover:bg-fill hover:text-muted-foreground">
            {fold.open ? 'Show less' : 'Show all'}<Icon name={fold.open ? 'expand_less' : 'expand_more'} size={18} />
          </Button>
        )}
      </div>
      <div className="grid grid-cols-plugin-cards gap-3">{children}</div>
    </section>
  )
}

/** Lifts a card's own control over the name's cover, so a press on it is its own. */
export const CARD_END = 'relative z-raised flex flex-none items-center gap-1.5'

// A lifted card's cover reaches back down to the still box's bottom, or a press on that edge does nothing. Only while it's
// lifted: a cover that always reached past the card would take the hover where the box doesn't.
const COVER_REACH = 'motion-safe:group-hover/card:after:-bottom-0.5 motion-safe:group-has-aria-expanded/card:after:-bottom-0.5'

// What shows on a card under the pointer, once focus is inside it, or while its menu is open. A touch screen has no hover.
const REST = 'transition-opacity duration-150 group-focus-within/card:opacity-0 group-hover/card:opacity-0 group-has-aria-expanded/card:opacity-0 motion-reduce:transition-none pointer-coarse:opacity-100'
const ACTIONS = 'pointer-events-auto flex items-center gap-1 opacity-0 transition-opacity duration-150 group-focus-within/card:opacity-100 group-hover/card:opacity-100 group-has-aria-expanded/card:opacity-100 motion-reduce:transition-none pointer-coarse:opacity-100'

/** The line of this button's card, when it's cut short. */
function cutLine(button: HTMLElement | null): string | null {
  const line = button?.closest('[data-card-face]')?.querySelector('[data-plugin-line]')
  return line && (line.scrollWidth > line.clientWidth || line.scrollHeight > line.clientHeight + 1) ? line.textContent : null
}

/** The tooltip of the button that covers a card: the card's line in full where it's cut short, else `tip` if there is one. */
function CardTip({ tip, children }: { tip?: string | undefined; children: ReactElement }) {
  const button = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  // Kept while it closes, so the words don't go before the tooltip does.
  const [text, setText] = useState('')
  const change = (next: boolean) => {
    const words = next ? cutLine(button.current) ?? tip : undefined
    if (words) setText(words)
    setOpen(!!words)
  }
  return (
    <Tooltip open={open} onOpenChange={change}>
      <TooltipTrigger ref={button} data-card-tip asChild>{children}</TooltipTrigger>
      <TooltipContent className="max-w-72" collisionPadding={16}>{text}</TooltipContent>
    </Tooltip>
  )
}

export function PluginCard({ tile, name, tag, line, lines = 1, warn, status, actions, end, onOpen, live = onOpen !== undefined, hooks, cardHooks, locked }: {
  tile: ReactNode
  name: string
  /** Beside the name: who uses it, or that it's off. */
  tag?: ReactNode
  /** What it's for or what's wrong. */
  line?: ReactNode
  /** A line on what it's for is cut after one row, or two. What's wrong is never cut: the card grows. */
  lines?: 1 | 2
  /** The line says something is wrong. */
  warn?: boolean
  /** How it stands, at the end. Said with the name's button, as the tag and the line are. */
  status?: ReactNode
  /** What can be done from here, in place of its status under the pointer or with focus inside. */
  actions?: ReactNode
  /** The card's own control, always there. */
  end?: ReactNode
  /** Opens its page. Absent: the card itself does nothing. */
  onOpen?: (() => void) | undefined
  /** A press on the card does something, so it lifts under the pointer. */
  live?: boolean
  /** A test's hooks on the name's button, and on the card. */
  hooks?: Record<`data-${string}`, string | true> & { 'aria-haspopup'?: 'dialog' }
  cardHooks?: Record<`data-${string}`, string | true>
  /** A skill a later stage includes. */
  locked?: boolean
}) {
  const id = useId()
  const [tagId, statusId] = [`${id}-tag`, `${id}-status`]
  const described = [tag && tagId, line && id, status && statusId].filter(Boolean).join(' ') || undefined
  const title = cn('ellipsis min-w-0 text-md font-strong', locked && 'text-foreground-3')
  return (
    // The outer box takes the hover and never moves: a card that lifted itself would slide out from under a pointer at its edge.
    <div {...cardHooks} className="group/card flex flex-col rounded-plugin-card">
      <div data-card-face className={cn(
        'relative flex min-h-19 flex-1 items-center gap-3.5 rounded-plugin-card bg-tile py-3.5 pr-4 pl-3.5',
        live && 'transition duration-300 group-hover/card:-translate-y-0.5 group-hover/card:bg-card group-hover/card:shadow-plugin-lift has-aria-expanded:-translate-y-0.5 has-aria-expanded:bg-card has-aria-expanded:shadow-plugin-lift motion-reduce:transition-none motion-reduce:group-hover/card:translate-y-0 motion-reduce:has-aria-expanded:translate-y-0 dark:group-hover/card:bg-tile-hover dark:has-aria-expanded:bg-tile-hover',
      )}>
        {tile}
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            {onOpen
              ? <CardTip><button type="button" data-card-open {...hooks} aria-describedby={described} onClick={onOpen} className={cn(title, 'text-left focus-visible:outline-none after:absolute after:inset-0 after:rounded-plugin-card focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-ring', COVER_REACH)}>{name}</button></CardTip>
              : <span className={title}>{name}</span>}
            {tag && <span id={tagId} className="contents">{tag}</span>}
          </span>
          {line && <span id={id} data-plugin-line className={cn('text-sm', warn ? 'block text-pretty text-warning-text' : cn('text-muted-foreground', lines === 2 ? 'line-clamp-2 leading-menu text-pretty' : 'ellipsis block'))}>{line}</span>}
        </span>
        {(status || actions) && (
          <span className="pointer-events-none relative z-raised grid min-h-8 min-w-8 flex-none items-center justify-items-end *:col-start-1 *:row-start-1 pointer-coarse:flex pointer-coarse:gap-1">
            {status && <span id={statusId} className={cn(actions && REST)}>{status}</span>}
            {actions && <span className={ACTIONS}>{actions}</span>}
          </span>
        )}
        {end}
      </div>
    </div>
  )
}

/** The "+" at the end of a card that isn't in use yet. `cover`: the card has nothing else to open, so a press anywhere on it adds. */
export function AddButton({ label, tip, cover, className, ...rest }: Omit<ComponentProps<typeof IconButton>, 'icon'> & { cover: boolean }) {
  // A button that covers its card never scales: a transformed button holds its own `after:` cover, so the cover shrinks to it mid-press.
  const button = (
    <IconButton icon="add" label={label} tip={cover ? false : tip} {...rest}
      className={cn('rounded-lg bg-plus text-brand-text transition hover:bg-brand hover:text-background', cover ? cn('after:absolute after:inset-0 after:rounded-plugin-card', COVER_REACH) : 'active:scale-97', className)} />
  )
  return <span className={cn('flex flex-none', !cover && CARD_END)}>{cover ? <CardTip tip={tip === false ? undefined : tip ?? label}>{button}</CardTip> : button}</span>
}

/** The check at the end of a card that is in use. */
export function InUse() {
  return <span role="img" aria-label="Connected" className="flex w-8 justify-center text-foreground-3"><Icon name="check" weight={450} /></span>
}

/** How a card stands, in a word or two at its end. */
export function CardStatus({ children }: { children: string }) {
  return <span data-row-status className="text-sm whitespace-nowrap text-muted-foreground">{children}</span>
}

/** Whose it is, when it isn't the whole team's: "Only you" or "Only Priya". */
export function OnlyTag({ children, ...hooks }: { children: ReactNode } & Record<`data-${string}`, string | true>) {
  return <span className="inline-flex flex-none items-center gap-0.75 text-xs whitespace-nowrap text-muted-foreground"><Icon name="lock" size={13} /><span {...hooks}>{children}</span></span>
}

export interface CardAction {
  icon: string
  label: string
  go: () => void
  /** It asks a question first, and Cancel gives focus back to the menu's button. */
  asks?: boolean
  destructive?: boolean
}

/** A card's "more" button, and the menu it opens. `busy`: one of them is on its way, so it turns, keeps focus and opens nothing. */
export function CardMenu({ name, items, busy = false }: { name: string; items: readonly CardAction[]; busy?: boolean }) {
  const button = useRef<HTMLButtonElement>(null)
  // A pick closes it here too, and a press while busy opens nothing: `busy` only hides the menu, so one left open would show once the work is done.
  const [open, setOpen] = useState(false)
  return (
    <DropdownMenu modal={false} open={open && !busy} onOpenChange={o => setOpen(o && !busy)}>
      <DropdownMenuTrigger asChild>
        <IconButton ref={button} icon={busy ? 'progress_activity' : 'more_horiz'} label={`More for ${name}`} tip={false} aria-disabled={busy || undefined}
          className={cn('rounded-plugin-small text-muted-foreground hover:bg-fill hover:text-foreground aria-expanded:bg-fill', busy && 'animate-spin hover:bg-transparent')} />
      </DropdownMenuTrigger>
      <MenuContent align="end" collisionPadding={16} aria-label={`More for ${name}`} aria-labelledby={undefined} className="min-w-52 rounded-plugin-tile p-1.25">
        {items.map(({ icon, label, go, asks, destructive }) => (
          <MenuItem key={label} variant={destructive ? 'destructive' : 'default'} className="h-8.5 gap-2.5 rounded-md py-0" onSelect={() => { if (asks) rememberTrigger(button.current); setOpen(false); go() }}>
            <Icon name={icon} size={18} />{label}
          </MenuItem>
        ))}
      </MenuContent>
    </DropdownMenu>
  )
}

/** Where a list has nothing to show: what that means, and the one way on. */
export function NothingHere({ title, text, children }: { title: string; text?: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center py-22 text-center">
      <div role="status">
        <p className="text-plugin-lead font-medium text-pretty wrap-anywhere">{title}</p>
        {text && <p className="mt-1 text-pretty text-muted-foreground">{text}</p>}
      </div>
      {children && <div className="mt-4.5">{children}</div>}
    </div>
  )
}
