// What a single action asks, as rows: on its card (the first few) and whole in its panel and in a whole fix's opened step,
// drawn once so none of them reads apart from another.
import { cn } from '@/lib/utils'
import type { ActionCard } from '../../agent/types'
import { ArgList } from './ArgList'
import { detailRows, plainLines } from './item-detail'
import { RowLine } from './ItemRow'
import { OrderRows } from './OrderRows'
import { spendSource } from './spend-words'
import { SpendRows } from './SpendRows'
import { hasJoiners, isUnknown, JOINER_NOTE, unreviewedText } from './unreviewed'
import type { ArgRow } from './unreviewed'

/** What a single card asks, as rows: its arguments (or lines), then the store's facts. `limit` caps the rows (the card); none shows all (the panel). */
function singleRows(card: ActionCard, args: ArgRow[] | null): { main: ArgRow[] | string[]; facts: ReturnType<typeof detailRows> } {
  return { main: args ?? plainLines(card), facts: !card.batch && card.detail ? detailRows(card.detail, card) : [] }
}
export const singleCount = (card: ActionCard, args: ArgRow[] | null): number => { const r = singleRows(card, args); return r.main.length + r.facts.length }

/** A single action in full, under its title: its sentence, every row, and their notes. `full`: not even a long value is folded. */
export function SheetDetails({ card, unreviewed, args, full, onFolded, className }: { card: ActionCard; unreviewed: boolean; args: ArgRow[] | null; full?: boolean; onFolded?: (folded: boolean) => void; className: string }) {
  return (
    <div className={cn('flex flex-col', className)}>
      {card.says && <p className="m-0 mt-3 text-sm text-pretty text-foreground wrap-anywhere">{card.says}</p>}
      <SpendRows card={card} />
      {spendSource(card) !== null && <p className="m-0 mt-3 text-sm text-pretty text-muted-foreground">{spendSource(card)}</p>}
      {unreviewed && !card.reviewed && <p className="m-0 mt-3 text-sm text-pretty text-muted-foreground">{unreviewedText(card)}</p>}
      {card.purchaseOrder ? <OrderRows order={card.purchaseOrder} /> : <SingleRows card={card} args={args} full={full} onFolded={onFolded} />}
      {unreviewed && hasJoiners(card.lines) && <p className="m-0 mt-2.5 text-sm text-pretty text-muted-foreground">{JOINER_NOTE}</p>}
      {card.detail?.note && <p className="m-0 mt-2 text-sm text-muted-foreground">{card.detail.note}</p>}
    </div>
  )
}

/** How many facts and rows show under `limit`: the store's facts first (they say which order, who and what), then the rest. */
export function singleTake(card: ActionCard, args: ArgRow[] | null, limit?: number): { takeFacts: number; takeMain: number } {
  const { main, facts } = singleRows(card, args)
  const takeFacts = limit === undefined ? facts.length : Math.min(facts.length, limit)
  const takeMain = limit === undefined ? main.length : Math.min(main.length, limit - takeFacts)
  return { takeFacts, takeMain }
}

export function SingleRows({ card, args, limit, full, onFolded }: { card: ActionCard; args: ArgRow[] | null; limit?: number; full?: boolean; onFolded?: (folded: boolean) => void }) {
  const { main, facts } = singleRows(card, args)
  const { takeFacts, takeMain } = singleTake(card, args, limit)
  // The facts and the rows read as one list: under the facts the rows start on a divider, not a gap.
  const under = takeFacts > 0 ? 'border-t border-divider' : 'mt-2'
  return (
    <>
      {takeFacts > 0 && (
        <ul className="m-0 mt-2 list-none p-0" data-card-detail>
          {facts.slice(0, takeFacts).map((v, i) => <RowLine key={i} view={v} />)}
        </ul>
      )}
      {args !== null ? (takeMain > 0 && <ArgList rows={args} limit={limit === undefined ? undefined : takeMain} whole={card.movesMoney || isUnknown(card)} full={full} onFolded={onFolded} className={under} />)
        : takeMain > 0 && (
          <ul className={cn('m-0 list-none p-0 text-approval-row text-foreground-2', under)} data-card-rows>
            {(main as string[]).slice(0, takeMain).map((l, i) => <li key={`${i}|${l}`} className="border-b border-divider py-2 leading-body wrap-anywhere last:border-b-0">{l}</li>)}
          </ul>
        )}
    </>
  )
}
