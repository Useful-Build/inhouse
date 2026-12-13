// One row under Not connected on the Tools list: the tool's mark and name, its one status (or what it's for, on a tool only
// offered), and an Admin's buttons: the one that finishes, retries or starts it, and Remove on an unfinished connection.
// The name opens the tool's page when it has one; with no buttons the row ends in the same chevron as a Connected row.
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { intent } from '../../lib/intent'
import { preloadPage } from '../../shell/page-chunks'
import { Button, Icon, LogoTile } from '../../ui'
import { ToolMark } from './page/ToolMark'
import { BusyLabel } from './page/BusyLabel'
import type { NotConnectedRow as Row } from './list'

const NAME = 'text-md font-strong wrap-anywhere'

export function NotConnectedRow({ row, desc, logo, icon, personal, onOpen, onAction, onRemove, busy, removing, tap }: {
  row: Row
  /** What it's for: the line under a tool only offered to connect. */
  desc: string
  /** A connection's vendor logo (`ToolMark`); a built-in or catalog tool's tile is its key. */
  logo?: string | undefined
  /** Where a connection's own icon loads from (`iconOf`), shown when it has no logo. */
  icon?: string | undefined
  personal: boolean
  onOpen: (() => void) | null
  onAction: () => void
  onRemove: () => void
  busy: boolean
  /** This row's remove is on its way. */
  removing: boolean
  tap: string | undefined
}) {
  const failed = row.reason !== null
  const line = row.status === null ? desc : row.reason === null ? row.status : `${row.status} · ${row.reason}`
  const buttons = row.action !== null || row.remove
  const body = (
    <>
      {row.kind === 'mcp' ? <ToolMark name={row.name} logo={logo} icon={icon} /> : <LogoTile k={row.key} />}
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className={NAME}>{row.name}</span>
          {personal && <Badge variant="muted" data-only-you>Only you</Badge>}
        </span>
        {line !== '' && <span data-row-status className={cn('block text-sm text-pretty', failed ? 'text-warning-text' : 'text-muted-foreground')}>{line}</span>}
      </span>
      {onOpen !== null && !buttons && <Icon name="chevron_right" size={18} className="text-faint" />}
    </>
  )
  // Small buttons and a narrow basis keep the buttons beside the name in a half-width cell down to 1100 px; narrower, they
  // wrap under it whole.
  const main = 'flex min-w-0 grow basis-36 items-center gap-3.5 rounded-lg text-left'
  // Only a row that does something lights up under the pointer.
  const live = onOpen !== null || buttons
  const warm = row.action !== null && (row.action.does === 'resume' || row.action.does === 'catalog') ? intent(() => preloadPage('connect')) : undefined
  return (
    <div data-not-connected={row.key} data-tool-row {...(row.kind === 'mcp' ? { 'data-mcp-row': row.key } : {})}
      className={cn('flex flex-wrap items-center gap-x-3.5 gap-y-2 rounded-xl p-3', live && 'transition-colors hover:bg-card')}>
      {onOpen !== null ? <button type="button" data-row-main onClick={onOpen} className={main}>{body}</button> : <div data-row-main className={main}>{body}</div>}
      {buttons && (
        <span className="ml-auto flex flex-none gap-2">
          {row.action !== null && <Button variant="outline" size="sm" disabled={busy} {...warm} onClick={onAction} aria-label={`${row.action.label}, ${row.name}`} className={tap}>{row.action.label}</Button>}
          {row.remove && <Button variant="ghost" size="sm" disabled={busy} onClick={onRemove} aria-label={`Remove, ${row.name}`} className={tap}><BusyLabel busy={removing} idle="Remove" doing="Removing" /></Button>}
        </span>
      )}
    </div>
  )
}
