// The middle of an approval card on Approvals, where every card is one height: at most three rows, each given more room the
// fewer there are, one fact large, or a message in its own box. A row that doesn't fit whole is counted with the ones behind
// "Show all" (the side panel), never cut, and the card says when anything is out of sight (`onHides`), since a risky one is
// then approved in the panel. What it notes, warns or refuses stands outside the rows and always shows.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { MouseEvent, ReactNode } from 'react'
import type { ActionCard } from '../../agent/types'
import { cn } from '@/lib/utils'
import { fmtCount } from '../../lib/format'
import { display } from '../../state/display'
import { Icon } from '../../ui'
import { isTable, itemsText, moreItemsText } from './ask-card'
import { amountText, FRAME_ROWS, frameRisk, frameRows, frameWarnings, messageOf, oneFact } from './frame-rows'
import type { FrameRow } from './frame-rows'
import { stepCard, stepLine } from './fix-steps'
import { spendSource } from './spend-words'
import { cardTitle, rowView } from './item-detail'
import { ChangeAmount } from './ItemRow'
import { orderFacts, orderRows } from './OrderRows'
import { hasJoiners, isUnreviewed, JOINER_NOTE, unreviewedText } from './unreviewed'

/** The card's shell on Approvals (ask-look.ts `ACTION_CARD` at the page's one height). It grows only for what may not be hidden. */
export const FRAMED = 'w-full min-h-approval-card pb-3'
const LINE = 'text-sm leading-normal text-pretty wrap-anywhere'

/**
 * How many of `most` rows (or a message's lines) fit the card, worked out before it's painted: one fewer while they overflow.
 * `cut`: a text among them still doesn't show whole. Starts over when `key` or the card's width changes.
 */
function useFit(most: number, key: string) {
  const box = useRef<HTMLDivElement>(null)
  const [fit, setFit] = useState({ key, most, take: most, cut: false })
  if (fit.key !== key || fit.most !== most) setFit({ key, most, take: most, cut: false })
  const measure = useCallback(() => {
    const el = box.current
    if (!el) return
    const over = el.scrollHeight > el.clientHeight + 1
    const cut = [...el.querySelectorAll('[data-fit]')].some(t => t.scrollHeight > t.clientHeight + 1)
    setFit(f => (over && f.take > 1 ? { ...f, take: f.take - 1 } : f.cut === cut ? f : { ...f, cut }))
  }, [])
  useLayoutEffect(measure)
  useEffect(() => {
    const el = box.current
    if (!el || typeof ResizeObserver === 'undefined') return
    let live = true, width = el.clientWidth
    const again = () => { if (live) setFit(f => ({ ...f, take: f.most, cut: false })) }
    const seen = new ResizeObserver(() => {
      if (el.clientWidth === width) { measure(); return }
      width = el.clientWidth
      again()
    })
    seen.observe(el)
    // Measured in a stand-in face, a row can look longer than it is.
    if ('fonts' in document && document.fonts.status === 'loading') void document.fonts.ready.then(again)
    return () => { live = false; seen.disconnect() }
  }, [measure])
  return { box, take: fit.take, cut: fit.cut }
}

const ROW = 'flex max-h-20 shrink grow basis-10 items-center gap-3.5 border-t border-divider py-1.5 text-approval-row leading-snug text-foreground-2 first:border-t-0'
/** A row's shell, for a caller that draws its own (a group's requests). `whole`: in the panel, where nothing is clamped. */
export const frameRow = (whole: boolean) => cn(ROW, whole && 'max-h-none min-h-10.5 items-baseline py-2.5')

/** One row. On the card its text stops at three lines; in the panel (`whole`) it never does. `columns`: a table's, under its heads. */
export function FrameLine({ row, whole = false, columns = false }: { row: FrameRow; whole?: boolean; columns?: boolean }) {
  const clamp = whole ? {} : { 'data-fit': '' }
  const text = cn('min-w-0 flex-1 wrap-anywhere', !whole && 'line-clamp-3')
  if (row.kind === 'line') return <li className={frameRow(whole)} data-row><span className={cn(text, 'whitespace-pre-line')} {...clamp}>{row.text}</span></li>
  if (row.kind === 'input') return (
    <li className={frameRow(whole)} data-row data-arg data-spend-row={row.spend && row.label}>
      <span className={cn(row.wide ? 'w-44' : 'w-28', 'flex-none text-approval-meta text-muted-foreground wrap-anywhere', !whole && 'line-clamp-3', row.rawLabel && (whole || row.short === row.label) && 'font-mono text-xs')} {...clamp} data-arg-label>{whole ? row.label : row.short}</span>
      <span className={cn(text, 'whitespace-pre-wrap', row.rawValue && 'font-mono text-xs')} {...clamp} data-arg-value>{row.value}</span>
    </li>
  )
  const { view } = row
  return (
    <li className={frameRow(whole)} data-row>
      {view.ref && !view.change && <span className={cn('min-w-10 flex-none font-mono text-xs text-muted-foreground', columns && 'w-28')} data-row-ref>{view.ref}</span>}
      <span className={text} {...clamp}>
        <span data-row-main>{view.change ? view.ref : view.main}</span>
        {view.sub && <span className="text-muted-foreground" data-row-sub>{view.main ? `, ${view.sub}` : view.sub}</span>}
        {view.note && <span className="block text-xs text-muted-foreground" data-row-note>{view.note}</span>}
      </span>
      {view.change && <ChangeAmount change={view.change} />}
      {view.amount && <span className="flex-none text-right whitespace-nowrap text-foreground tabular-nums" data-row-amount>{view.amount}</span>}
    </li>
  )
}

/** Three rows at most, or what stands in for them, then the line with Show all and the risk. */
export function FrameBody({ title, fit: key, total, rows, head, message = null, fact = null, more, label, details = false, risk = null, grows = false, notes, onMore, onHides }: {
  /** The card's title: what Show all is of, for a screen reader. */
  title: string
  /** What's drawn, as a key: another one is measured anew. */
  fit: string
  /** How many rows there are in all; `rows` holds the first ones. */
  total: number
  rows: readonly ReactNode[]
  /** Over the rows, always shown and never counted: a table's heads, a line said once for all. */
  head?: ReactNode
  message?: string | null
  fact?: ReturnType<typeof oneFact>
  /** What isn't shown, counted ("and 447 more"), and Show all's words when they aren't "Show all 6". */
  more?: (n: number) => string
  label?: string
  /** The panel says more of each row than the card can (a whole fix's steps): Show all is always there. */
  details?: boolean
  risk?: string | null
  /** What to change is being written on the card: it grows by the form, so the person still reads what they're changing. */
  grows?: boolean
  /** Under the rows, always shown and never counted. */
  notes?: ReactNode
  onMore: (e: MouseEvent<HTMLButtonElement>) => void
  onHides: (hides: boolean) => void
}) {
  const plain = message === null && fact === null
  const { box, take, cut } = useFit(message !== null ? 4 : plain ? Math.max(1, Math.min(FRAME_ROWS, rows.length)) : 1, key)
  const left = plain ? total - Math.min(take, rows.length) : 0
  const hides = left > 0 || cut || details
  // Before the paint, so no answer ever stands beside something it doesn't know is out of sight.
  useLayoutEffect(() => { onHides(hides); return () => onHides(false) }, [hides, onHides])
  const all = label ?? `Show all${left > 0 ? ` ${fmtCount(total, display())}` : ''}`
  return (
    <>
      <div ref={box} className={cn('flex min-h-11 grow flex-col overflow-hidden', take > 1 && !grows ? 'basis-0' : 'shrink-0 basis-auto')} data-frame-body>
        {head}
        {message !== null ? (
          <div className="mt-3 rounded-xl bg-muted px-3.5 py-3 text-approval-row leading-normal text-foreground-2" data-card-message>
            <p className={cn('m-0 whitespace-pre-line wrap-anywhere', CLAMP[take])} data-fit>{message}</p>
          </div>
        ) : fact !== null ? (
          <div className="my-auto py-1" data-card-fact>
            {'change' in fact ? (
              <>
                <strong className="flex flex-wrap items-center gap-x-3 text-approval-hero leading-tight font-semibold tracking-approval-title tabular-nums"><span className="font-medium text-muted-foreground">{fact.change.from} →</span>{fact.change.to}</strong>
                {fact.of && <p className="m-0 mt-1.5 text-approval-row text-foreground-3 wrap-anywhere">{fact.of}</p>}
              </>
            ) : <strong className="text-2xl leading-tight font-semibold tracking-approval-title wrap-anywhere">{fact.text}</strong>}
          </div>
        ) : <ul className="m-0 flex min-h-0 grow list-none flex-col p-0" data-card-rows>{rows.slice(0, take)}</ul>}
      </div>
      {notes}
      {(hides || risk !== null) && (
        <div className="flex min-h-6 flex-none items-center gap-2 text-approval-meta text-muted-foreground" data-card-more>
          {left > 0 && <span className="whitespace-nowrap">{more ? more(left) : `and ${fmtCount(left, display())} more`}</span>}
          {hides && (
            <button type="button" aria-haspopup="dialog" aria-label={`${all}: ${title}`} onClick={onMore} data-show-all
              className="flex-none p-0 font-medium whitespace-nowrap text-foreground underline decoration-border-strong underline-offset-3 transition-colors hover:decoration-current">
              {all}
            </button>
          )}
          {risk !== null && <span className={cn('font-medium text-pretty text-warning-text', hides && 'ml-auto text-right')} data-card-risk>{risk}</span>}
        </div>
      )}
    </>
  )
}
const CLAMP: Readonly<Record<number, string>> = { 1: 'line-clamp-1', 2: 'line-clamp-2', 3: 'line-clamp-3', 4: 'line-clamp-4' }

const Warning = ({ text }: { text: string }) => <p className={cn('m-0 mt-2 flex flex-none items-center gap-1.5 font-medium text-warning-text', LINE)} data-spend-row="Price"><Icon name="error" size={16} className="flex-none" />{text}</p>

/** What a card says around its rows. Never counted as one of them, never hidden. */
function Before({ card }: { card: ActionCard }) {
  return (
    <>
      {card.says && <p className={cn('m-0 mt-2.5 flex-none text-foreground-2', LINE)} data-card-says>{card.says}</p>}
      {isUnreviewed(card) && !card.reviewed && !card.spend && !card.movesMoney && <p className={cn('m-0 mt-2.5 flex-none text-foreground-3', LINE)} data-card-unreviewed>{unreviewedText(card)}</p>}
      {frameWarnings(card).map(w => <Warning key={w} text={w} />)}
    </>
  )
}
function After({ card }: { card: ActionCard }) {
  return (
    <>
      {isUnreviewed(card) && hasJoiners(card.lines) && <p className={cn('m-0 mt-1.5 flex-none text-foreground-3', LINE)} data-card-joiners>{JOINER_NOTE}</p>}
      {!card.batch && card.detail?.note && <p className={cn('m-0 mt-1.5 flex-none text-foreground-3', LINE)} data-card-detail-note>{card.detail.note}</p>}
      {card.state === 'waiting' && card.lapsed && <p className={cn('m-0 mt-1.5 flex-none text-warning-text', LINE)}>{card.lapsed}</p>}
    </>
  )
}

/** A waiting whole fix's steps: each one's title and what it changes. What goes out in full is in the panel. */
const stepRow = (card: ActionCard, s: NonNullable<ActionCard['steps']>['items'][number]) => {
  const own = stepCard(card, s)
  const line = [...new Set([amountText(own), stepLine(s)])].filter(Boolean).join(', ') || null
  return (
    <li key={s.id} className={frameRow(false)} data-row data-step={s.n}>
      <span className="w-4 flex-none text-muted-foreground tabular-nums">{s.n}</span>
      <span className="line-clamp-3 min-w-0 flex-1 wrap-anywhere" data-fit>
        <span className="font-medium text-foreground" data-step-title>{cardTitle(own)}</span>{line !== null && <span className="text-muted-foreground">{` ${line}`}</span>}
        {s.detail?.note && <span className="block text-warning-text" data-step-note>{s.detail.note}</span>}
      </span>
    </li>
  )
}

/** An approval's middle on Approvals, for every kind of card. `fit`: what else on the card changes the room its rows have. */
export function CardFrame({ card, fit, grows, onMore, onHides }: { card: ActionCard; fit: string; grows: boolean; onMore: (e: MouseEvent<HTMLButtonElement>) => void; onHides: (hides: boolean) => void }) {
  const { batch, steps, purchaseOrder: order } = card
  const common = { title: cardTitle(card), fit: `${card.rev}|${batch?.itemCount ?? 0}|${fit}|${grows}`, grows, risk: frameRisk(card), notes: <After card={card} />, onMore, onHides }
  const body = () => {
    if (batch) {
      const rows = batch.firstRows.slice(0, FRAME_ROWS).map((r, i): FrameRow => ({ kind: 'record', view: rowView(r, batch.firstDetails?.[i]) }))
      const table = isTable(batch)
      const head = table && (
        <div className="flex flex-none gap-3.5 border-b border-divider pt-2 pb-1 text-approval-small font-medium text-muted-foreground" data-card-heads>
          <span className="w-28 flex-none">{batch.heads!.ref}</span><span className="flex-1">{batch.heads!.change}</span><span>{batch.heads!.amount}</span>
        </div>
      )
      return <FrameBody {...common} total={batch.itemCount} head={head} fact={oneFact(rows, batch.itemCount)} rows={rows.map((r, i) => <FrameLine key={i} row={r} columns={table} />)}
        more={n => moreItemsText(batch, n)} {...(batch.itemCount > 1 ? { label: `Show all ${itemsText(batch)}` } : {})} />
    }
    if (steps) return <FrameBody {...common} total={steps.items.length} details label={`Show all ${steps.items.length} steps`} rows={steps.items.slice(0, FRAME_ROWS).map(s => stepRow(card, s))} />
    if (order) {
      const rows = orderRows(order)
      return <FrameBody {...common} total={rows.length} rows={rows.slice(0, FRAME_ROWS).map((view, i) => <FrameLine key={i} row={{ kind: 'record', view }} />)}
        notes={<><p className="m-0 mt-1 flex-none text-approval-row font-medium text-foreground tabular-nums" data-order-total>{orderFacts(order)}</p>{common.notes}</>} />
    }
    const rows = frameRows(card)
    return <FrameBody {...common} total={rows.length} message={messageOf(card, rows)} fact={oneFact(rows, rows.length)} rows={rows.slice(0, FRAME_ROWS).map((r, i) => <FrameLine key={i} row={r} />)} />
  }
  return <><Before card={card} />{body()}</>
}

/** Everything a single action sends, in its panel: every row whole, then its notes and its risk. */
export function FrameDetails({ card, children }: { card: ActionCard; children?: ReactNode }) {
  const risk = frameRisk(card)
  const rows = frameRows(card)
  const source = spendSource(card)
  // A quote's own rows stand apart from the call's: only the call's are what goes out.
  const quoted = source === null ? [] : rows.filter(r => r.kind === 'input' && r.spend)
  const box = (shown: readonly FrameRow[]) => shown.length > 0 && <div className={PANEL_BOX}><ul className="m-0 list-none p-0" data-card-rows>{shown.map((r, i) => <FrameLine key={i} row={r} whole />)}</ul></div>
  return (
    <div className="px-6.5 pb-4">
      <Before card={card} />
      {box(quoted)}
      {source !== null && <p className={cn('m-0 mt-3.5 text-muted-foreground', LINE)} data-spend-source>{source}</p>}
      {children ? <div className={PANEL_BOX}>{children}</div> : box(rows.filter(r => !quoted.includes(r)))}
      <After card={card} />
      {risk !== null && <p className="m-0 mt-3 text-approval-meta font-medium text-warning-text" data-card-risk>{risk}</p>}
    </div>
  )
}
/** The white box a panel's rows stand in. */
export const PANEL_BOX = 'mt-3.5 rounded-2xl bg-card px-4 py-1 shadow-card'
