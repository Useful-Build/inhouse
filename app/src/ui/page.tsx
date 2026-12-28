// Page parts every screen repeats: the page column, its header, its tabs, section heads, card grids, key and value lists
// and empty states. Screens compose these instead of rebuilding the look by hand.
import type { ComponentProps, ReactNode } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { Tabs as TabsPrimitive } from 'radix-ui'
import { cn } from '@/lib/utils'
import { Tooltip, TooltipContent, TooltipTrigger } from './tooltip'

const pageVariants = cva('page', {
  variants: {
    // The page width steps (--app-page-* in src/index.css): every list page shares `default`, so the content edge
    // doesn't move between them; Today and Usage are `wide`.
    width: { default: 'max-w-page-default', wide: 'max-w-page-wide' },
  },
  defaultVariants: { width: 'default' },
})

export type PageWidth = NonNullable<VariantProps<typeof pageVariants>['width']>

/** A page's centered column, at one of the page width steps. */
export function Page({ width, className, ...rest }: ComponentProps<'div'> & { width?: PageWidth }) {
  return <div className={cn(pageVariants({ width }), className)} {...rest} />
}

/** A Plugins page's column: its switch or back link starts at the very top, level with the bar's buttons. */
export function PluginPage({ className, ...rest }: ComponentProps<'div'>) {
  return <Page className={cn('plugin-page', className)} {...rest} />
}

/**
 * A page's title (the h1), an optional line under it that adds information, and actions on the right. `leading` sits
 * before the title and stays beside it on a phone too (a tool's logo); `tag` sits beside the title, or under it with
 * 8px gaps when the screen is narrow (a tool's status).
 */
export function PageHeader({ title, description, actions, leading, tag, truncate, size = 'default', className }: {
  title: ReactNode; description?: ReactNode; actions?: ReactNode; leading?: ReactNode; tag?: ReactNode; className?: string
  /** Keep a long title on one line and cut it with an ellipsis (a name the user chose, like a library place). The full name shows in a tooltip. */
  truncate?: boolean
  /** `compact` is a step smaller, for a page beside its own menu (Settings on a computer). `plugin` is a Plugins page's (PluginPage). */
  size?: 'default' | 'compact' | 'plugin'
}) {
  const plugin = size === 'plugin'
  // A cut title keeps 2px under its line for descenders, so the block (37px) stays under the 38px actions beside it
  // and the row is the actions' height: the Library's type tabs then sit level with the place list.
  // max-w-full: a cut title beside or above a tag still ends at its column's edge.
  const h1 = <h1 className={cn('leading-title', size === 'compact' ? 'text-2xl font-semibold tracking-stat' : 'text-3xl font-medium tracking-title', plugin && 'leading-9', truncate && 'ellipsis max-w-full pb-0.5')}>{title}</h1>
  // The title with its tooltip first, then the tag beside it, so a cut title keeps its tag.
  const named = truncate && typeof title === 'string'
    ? <Tooltip><TooltipTrigger asChild>{h1}</TooltipTrigger><TooltipContent className="max-w-80">{title}</TooltipContent></Tooltip>
    : h1
  const text = <>
    {tag
      // The tag's box centres on the line box, which sits 2px above the title's capitals: it moves down by that much.
      ? <div className={cn('flex flex-col items-start gap-2 sm:flex-row sm:items-center', plugin ? 'sm:gap-1.5' : 'sm:gap-3')}>{named}<div className={cn('flex flex-none', !plugin && 'sm:translate-y-0.5')}>{tag}</div></div>
      : named}
    {description && <p className={cn('text-md text-pretty', plugin ? cn('text-muted-foreground', leading ? 'mt-0.75' : 'mt-1.25') : 'mt-2 text-foreground-3')}>{description}</p>}
  </>
  const basis = description ? 'basis-80' : truncate ? 'basis-40' : 'basis-0'
  return (
    <div className={cn('flex flex-wrap items-end gap-x-5 gap-y-3.5', plugin && 'items-start gap-x-4', leading && 'items-center', plugin && leading && 'gap-x-4.5', className)}>
      {leading
        ? <div className={cn('flex min-w-32 grow items-center gap-4', plugin && 'gap-4.5', basis)}>{leading}<div className="min-w-0 flex-1">{text}</div></div>
        : <div className={cn('min-w-32 grow', basis)}>{text}</div>}
      {actions && <div className={cn('flex max-w-full flex-none flex-wrap items-center gap-2.5', plugin && leading && 'gap-1.5')}>{actions}</div>}
    </div>
  )
}

const sectionTitleVariants = cva('flex items-center gap-2.5 text-base font-semibold', {
  variants: {
    // Straight on the dotted page (Today): a page-coloured patch keeps it readable.
    onDots: { true: 'on-page', false: '' },
  },
  defaultVariants: { onDots: false },
})

/**
 * A section's title (an h2), with an optional count as "Title · 6", a leading mark and actions on the right. It sits on
 * the page's content edge: never indent it at the call.
 */
export function SectionHeader({ title, count, icon, actions, onDots, id, className }: {
  /** The h2's id, for a section that names itself with `aria-labelledby`. */
  id?: string
  title: ReactNode; count?: ReactNode; icon?: ReactNode; actions?: ReactNode; onDots?: boolean; className?: string
}) {
  return (
    <div className={cn('flex flex-wrap items-center gap-x-4 gap-y-1', className)}>
      {/* The title takes the free space and wraps in balanced lines, so the action keeps its place on the first row.
          The dot is held to the words on both sides, so a line never starts with it. */}
      <div className="min-w-0 flex-1">
        <h2 id={id} className={cn(sectionTitleVariants({ onDots }), 'w-fit max-w-full text-balance')}>
          {icon}
          <span>{title}{count != null && <>{'\u00a0'}<span className="font-normal text-muted-foreground">{'·\u00a0'}{count}</span></>}</span>
        </h2>
      </div>
      {actions && <div className="ml-auto flex-none">{actions}</div>}
    </div>
  )
}

const cardGridVariants = cva('grid', {
  variants: {
    // The narrowest a card gets before the row wraps (--app-grid-cards-*).
    size: { sm: 'grid-cols-cards-sm', default: 'grid-cols-cards', lg: 'grid-cols-cards-lg' },
    // `cards` for bordered cards, `rows` for borderless list rows laid out in columns (Tools, Skills). A row's hover
    // fill bleeds out by its 12px padding (`p-3`), so its icon and its button sit on the content edge with the headings.
    variant: { cards: 'gap-4', rows: '-mx-3 gap-x-4 gap-y-0.5' },
  },
  defaultVariants: { size: 'default', variant: 'cards' },
})

/** An auto-filling grid of cards or list rows. */
export function CardGrid({ size, variant, className, ...rest }: ComponentProps<'div'> & VariantProps<typeof cardGridVariants>) {
  return <div className={cn(cardGridVariants({ size, variant }), className)} {...rest} />
}

const detailRowVariants = cva('flex gap-x-4', {
  variants: {
    // ruled: a divider under each row (inside a card). compact: tight rows (a detail panel, a side column).
    // relaxed: roomy rows that put the value under the key when the row is narrow.
    variant: {
      ruled: 'min-h-11.25 items-center border-b border-divider py-1',
      compact: 'py-1',
      relaxed: 'flex-wrap gap-y-0.5 py-2.25',
    },
  },
  defaultVariants: { variant: 'compact' },
})

const detailKeyVariants = cva('flex-none text-muted-foreground', {
  variants: {
    variant: { ruled: 'w-45 max-w-19/50', compact: 'w-24', relaxed: 'shrink-0 basis-45' },
  },
  defaultVariants: { variant: 'compact' },
})

/** Key and value rows. `strong` sets the values in medium weight. Text size comes from the parent. */
export function DetailList({ items, variant, strong, className }: {
  items: [string, ReactNode][]; strong?: boolean; className?: string
} & VariantProps<typeof detailRowVariants>) {
  return (
    <dl className={className}>
      {items.map(([k, v]) => (
        <div key={k} className={detailRowVariants({ variant })}>
          <dt className={detailKeyVariants({ variant })}>{k}</dt>
          <dd className={cn('min-w-0 text-pretty wrap-anywhere', variant === 'relaxed' ? 'grow basis-50' : 'flex-1', strong && 'font-medium tabular-nums')}>{v}</dd>
        </div>
      ))}
    </dl>
  )
}

const emptyStateVariants = cva('text-center text-foreground-3', {
  variants: {
    // card: a bordered card where a list would be. inline: a quiet line in the page (a search with no results).
    variant: {
      card: 'rounded-2xl border border-border bg-card p-5.5 text-base',
      inline: 'my-10 text-md',
    },
  },
  defaultVariants: { variant: 'card' },
})

/** What shows where a list is empty. */
export function EmptyState({ variant, className, children }: { className?: string; children: ReactNode } & VariantProps<typeof emptyStateVariants>) {
  return <p role="status" className={cn(emptyStateVariants({ variant }), className)}>{children}</p>
}

/**
 * A page's tabs under its header (a connector's Overview and Permissions): the Radix tabs, so the arrow keys move between
 * them and each panel is labelled by its tab. A soft track with the open tab raised on it; on a
 * Plugins page the raised part slides to the next one (index.css `plugin-page`).
 * Put each panel's content in a `TabPanel` inside it.
 */
export function PageTabs<T extends string>({ value, onChange, tabs, label, className, children }: {
  value: T; onChange: (v: T) => void
  /** `[value, label]` or `[value, label, count]`, in the order they read. The count is drawn only: the panel's headings say it. */
  tabs: readonly (readonly [T, string, number?])[]
  label: string; className?: string; children: ReactNode
}) {
  return (
    <TabsPrimitive.Root value={value} onValueChange={v => onChange(v as T)} className={className}>
      <TabsPrimitive.List aria-label={label} className="inline-flex rounded-xl bg-fill p-0.75">
        {tabs.map(([k, t, n]) => (
          <TabsPrimitive.Trigger key={k} value={k}
            className="inline-flex h-7.5 cursor-pointer items-center gap-1.5 rounded-md px-3.25 text-sm font-strong text-muted-foreground transition-colors hover:text-foreground data-[state=active]:picked-muted data-[state=active]:bg-fill-picked data-[state=active]:text-foreground data-[state=active]:shadow-plugin-thumb">
            {t}{n !== undefined && <span aria-hidden="true" className="font-normal text-muted-foreground tabular-nums">{n}</span>}
          </TabsPrimitive.Trigger>
        ))}
      </TabsPrimitive.List>
      {children}
    </TabsPrimitive.Root>
  )
}

/** One tab's panel in `PageTabs`. Radix mounts only the open one. */
export function TabPanel({ value, className, children }: { value: string; className?: string; children: ReactNode }) {
  return <TabsPrimitive.Content value={value} className={className}>{children}</TabsPrimitive.Content>
}
