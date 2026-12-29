// The Connectors list's cards for what isn't simply working: one that needs a person, with the button that settles it,
// and one that isn't connected, with an Admin's "+" or how it gets connected. A card opens the tool's page when it has
// one; an offered one with nothing to press opens a few words on who connects it.
import type { ToolDetail } from '../../agent/types'
import { intent } from '../../lib/intent'
import { preloadPage } from '../../shell/page-chunks'
import { Button, IconButton, LogoTile, Window } from '../../ui'
import { useEscape } from '../../ui/fields'
import { Spinner } from '@/components/ui/spinner'
import { AddButton, CARD_END, CardStatus, PluginCard } from '../plugin-card'
import { ToolMark } from './page/ToolMark'
import { iconOf } from './page/icon-src'
import { CARD_TILE, OnlyYou, cardLine } from './page/McpRow'
import { BusyLabel } from './page/BusyLabel'
import type { NeedsRow, OfferedRow } from './list'
import { isReview } from './page/states'
import type { Who } from './page/view'
import { useCardMenu } from './use-card-menu'

interface Shared {
  /** Its own details; a catalog tool by address has none until it is started. */
  detail: ToolDetail | undefined
  onAction: () => void
  /** One of the list's requests is on its way, so no card starts another. */
  busy: boolean
  /** That request is this card's own. */
  mine: boolean
  tap: string | undefined
}

const tileOf = (row: { key: string; name: string }, d: ToolDetail | undefined) =>
  d?.connection ? <ToolMark name={row.name} logo={d.connection.logo} icon={iconOf(d.connection)} className={CARD_TILE} /> : <LogoTile k={row.key} className={CARD_TILE} />
const dialogSoon = intent(() => preloadPage('connect'))

export function NeedsCard({ row, detail, onOpen, onAction, busy, mine, tap, checking, who }: Shared & { row: NeedsRow; onOpen: (() => void) | undefined; checking: boolean; who: Who }) {
  const connection = detail?.connection
  // A connect left unfinished can be dropped from here. One that has worked is removed on its page.
  const unfinished = who === 'admin' && !row.connected && connection !== undefined
  const { menu, busy: removing, question } = useCardMenu({
    toolKey: row.key, name: row.name,
    rights: { pause: false, resume: false, disconnect: false, remove: unfinished ? { id: connection.id, signsOut: connection.path !== 'none' && isReview(connection.state) } : null },
  })
  return (
    <>
      <PluginCard
        cardHooks={{ 'data-needs': row.key, 'data-tool-row': true, ...(row.kind === 'mcp' ? { 'data-mcp-row': row.key } : {}), ...(row.connected ? {} : { 'data-not-connected': row.key }) }}
        hooks={{ 'data-row-main': true }}
        tile={tileOf(row, detail)}
        name={row.name}
        tag={detail?.connection?.personal === true && <OnlyYou />}
        line={checking ? 'Checking its actions' : <span data-row-status>{row.line}</span>}
        warn={!checking}
        onOpen={onOpen}
        end={row.action !== null && (
          <span className={CARD_END}>
            <Button variant="outline" disabled={busy || removing !== null} {...(row.action.does === 'resume' ? dialogSoon : {})} onClick={onAction} aria-label={`${row.action.label}, ${row.name}`} className={tap}>
              <BusyLabel busy={mine} idle={row.action.label} doing={row.action.label} />
            </Button>
            {menu}
          </span>
        )}
      />
      {question}
    </>
  )
}

/** `onOpen`: its page, when it has a history here. Without one, a card with nothing to press opens `onAsk`'s words. */
export function OfferedCard({ row, onOpen, onAsk, onAction, busy, mine, tap }: Omit<Shared, 'detail'> & { row: OfferedRow; onOpen: (() => void) | undefined; onAsk: () => void }) {
  const open = onOpen ?? (row.action === null ? onAsk : undefined)
  return (
    <PluginCard
      cardHooks={{ 'data-not-connected': row.key, 'data-tool-row': true }}
      hooks={{ 'data-row-main': true, ...(open === onAsk ? { 'aria-haspopup': 'dialog' } : {}) }}
      tile={<LogoTile k={row.key} className={CARD_TILE} />}
      name={row.name}
      line={cardLine(row.desc)}
      onOpen={open}
      live
      status={row.action === null && row.note !== null && <CardStatus>{row.note}</CardStatus>}
      end={row.action !== null && (mine
          ? <Spinner label={`Connecting ${row.name}`} className="mx-2 text-muted-foreground" />
          : <AddButton label={`${row.action.label}, ${row.name}`} tip={row.action.label} cover={open === undefined} disabled={busy} {...(row.action.does === 'catalog' ? dialogSoon : {})} onClick={onAction} className={open === undefined ? undefined : tap} />)}
    />
  )
}

/** What a card with nothing to press says when it's opened: who connects the tool, and when. */
export function WaitsWindow({ row, text, onClose }: { row: Pick<OfferedRow, 'key' | 'name'>; text: string; onClose: () => void }) {
  useEscape(onClose)
  return (
    <Window onClose={onClose} label={row.name} size="connect">
      <div className="min-h-0 overflow-y-auto p-6">
        <div className="flex items-start justify-between">
          <LogoTile k={row.key} size="xl" className="size-14" />
          <IconButton icon="close" label="Close" tip={false} onClick={onClose} className="-mt-1.5 -mr-1.5 text-muted-foreground hover:bg-fill hover:text-foreground" />
        </div>
        <h2 className="mt-4.5 text-pretty wrap-anywhere">{row.name}</h2>
        <p className="mt-0.5 text-md text-pretty text-muted-foreground">{text}</p>
      </div>
    </Window>
  )
}
