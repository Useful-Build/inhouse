// The Connectors list's cards for what isn't simply working: one that needs a person, with the button that settles it,
// and one that isn't connected, with an Admin's "+". The name opens the tool's page when it has one.
import { cn } from '@/lib/utils'
import type { ToolDetail } from '../../agent/types'
import { intent } from '../../lib/intent'
import { preloadPage } from '../../shell/page-chunks'
import { Button, IconButton, LogoTile } from '../../ui'
import { Spinner } from '@/components/ui/spinner'
import { AddButton, CARD_END, PluginCard } from '../plugin-card'
import { ToolMark } from './page/ToolMark'
import { iconOf } from './page/icon-src'
import { CardStatus, OnlyYou } from './page/McpRow'
import { BusyLabel } from './page/BusyLabel'
import type { NeedsRow, NotConnectedRow as Row } from './list'

interface Shared {
  /** Its own details; a catalog tool by address has none until it is started. */
  detail: ToolDetail | undefined
  onOpen: (() => void) | undefined
  onAction: () => void
  /** One of the list's requests is on its way, so no card starts another. */
  busy: boolean
  /** That request is this card's own. */
  mine: boolean
  tap: string | undefined
}

const tileOf = (row: Pick<Row, 'key' | 'name'>, d: ToolDetail | undefined) =>
  d?.connection ? <ToolMark name={row.name} logo={d.connection.logo} icon={iconOf(d.connection)} /> : <LogoTile k={row.key} />
const dialogSoon = intent(() => preloadPage('connect'))

export function NeedsCard({ row, detail, onOpen, onAction, onRemove, busy, mine, checking, tap }: Shared & { row: NeedsRow; onRemove: () => void; checking: boolean }) {
  return (
    <PluginCard
      cardHooks={{ 'data-needs': row.key, 'data-tool-row': true, ...(row.kind === 'mcp' ? { 'data-mcp-row': row.key } : {}), ...(row.connected ? {} : { 'data-not-connected': row.key }) }}
      hooks={{ 'data-row-main': true }}
      tile={tileOf(row, detail)}
      name={row.name}
      tag={detail?.connection?.personal === true && <OnlyYou />}
      line={checking ? 'Checking its actions' : <span data-row-status>{row.line}</span>}
      warn={!checking}
      onOpen={onOpen}
      end={(row.action !== null || row.remove) && (
        <span className={CARD_END}>
          {row.action !== null && (
            <Button variant="outline" disabled={busy} {...(row.action.does === 'resume' ? dialogSoon : {})} onClick={onAction} aria-label={`${row.action.label}, ${row.name}`} className={tap}>
              <BusyLabel busy={mine && !row.remove} idle={row.action.label} doing={row.action.label} />
            </Button>
          )}
          {/* Quiet, beside the button that finishes it: a setup nobody wants goes from here. */}
          {row.remove && (mine
            ? <span className="flex size-8 items-center justify-center text-muted-foreground"><Spinner label="Removing" /></span>
            : <IconButton icon="delete" size={18} label={`Remove, ${row.name}`} tip="Remove" disabled={busy} onClick={onRemove} className={cn('text-muted-foreground', tap)} />)}
        </span>
      )}
    />
  )
}

export function NotConnectedRow({ row, line, detail, onOpen, onAction, busy, mine, tap }: Shared & { row: Row; line: string }) {
  return (
    <PluginCard
      cardHooks={{ 'data-not-connected': row.key, 'data-tool-row': true }}
      hooks={{ 'data-row-main': true }}
      tile={tileOf(row, detail)}
      name={row.name}
      line={line}
      onOpen={onOpen}
      live={onOpen !== undefined || row.action !== null}
      status={row.action === null && row.status !== null && <CardStatus>{row.status}</CardStatus>}
      end={row.action !== null && (mine
          ? <Spinner label={`Connecting ${row.name}`} className="mx-2 text-muted-foreground" />
          : <AddButton label={`${row.action.label}, ${row.name}`} tip={row.action.label} cover={onOpen === undefined} disabled={busy} {...(row.action.does === 'catalog' ? dialogSoon : {})} onClick={onAction} className={onOpen === undefined ? undefined : tap} />)}
    />
  )
}
