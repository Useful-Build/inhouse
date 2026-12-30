// Where Inhouse posts in Slack: whether it may post its own messages and how many, and the channels it may post in. An Admin sets
// them; everyone reads the channels. Which one gets the alerts and the morning summary is Settings > Notifications.
import { useCallback, useRef, useState } from 'react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { agent } from '../../../agent'
import type { AvailableChannel, CeilingRow } from '../../../agent/types'
import { useUi } from '../../../state/store'
import { useLiveRead } from '../../../state/store-hooks'
import { Button, Icon, MenuItem, Switch } from '../../../ui'
import { DetailSection, PANEL } from '../../../ui/detail'
import { triggerTogglesMenu } from '../../../ui/dialogs'
import { Confirm, TAP } from '../../../ui/fields'
import { useNotifyChannels } from '../../settings/notify-channels'
import type { NotifyView } from '../../settings/content'
import { ActionRow } from '../page/ActionRows'
import { limitParts, turnOffWords, valuesOf } from '../page/ceiling-words'
import { Limits, useOpenForms } from '../page/Limits'
import { saveCeiling, saveLimits } from '../page/save-limits'
import { Row } from './row'

/** Slack's own actions, for an Admin: today there is one, posting a message. */
function useSlackActions(on: boolean) {
  const [rows, setRows] = useState<CeilingRow[]>([])
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const { typing, onForm } = useOpenForms()
  const read = useCallback(() => agent.ceiling().then(list => { setRows(list.items.filter(r => r.tool === 'Slack')); setFailed(false) }, (e: unknown) => {
    setFailed(true)
    console.warn("Inhouse: could not read Slack's limits.", e)
  }), [])
  useLiveRead(['permissions'], read, { on, hold: busy || typing })
  const put = (row: CeilingRow) => setRows(all => all.map(r => (r.operation === row.operation ? row : r)))
  const during = async <T,>(work: Promise<T>): Promise<T> => { setBusy(true); try { return await work } finally { setBusy(false) } }
  return {
    // An Admin made a Member keeps none of an Admin's controls.
    rows: on ? rows : [], failed: on && failed && rows.length === 0, busy, onForm, retry: () => void read(),
    turn: (row: CeilingRow, enabled: boolean) => during(saveCeiling(row, { ...valuesOf(row), enabled }, { put, read })),
    limit: (row: CeilingRow, next: Parameters<typeof saveLimits>[1]) => during(saveLimits(row, next, { put, read })),
  }
}

export function Posting({ manage }: { manage: boolean }) {
  const notify = useNotifyChannels(true, manage)
  const actions = useSlackActions(manage)
  const openSettings = useUi(s => s.openSettings)
  const [turningOff, setTurningOff] = useState<CeilingRow | null>(null)
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null)
  const tap = useUi(s => s.phone) ? TAP : undefined
  const channels = notify.list?.channels ?? []
  return (
    <DetailSection title="Where Inhouse posts" action={manage && <Button variant="link" size="sm" className="h-auto px-0" onClick={() => openSettings('team-slack')}>Alerts and morning summary</Button>}>
      <div data-slack-posting className={PANEL}>
        {actions.rows.length > 0 && (
          <ul className="m-0 list-none p-0">
            {actions.rows.map(r => (
              <ActionRow key={r.operation} hooks={{ 'data-ability': r.operation }} title={r.title} text={r.enabled ? limitParts(r)[0] : 'Off. Nothing is posted.'} what={`limits for ${r.title}`}
                end={<Switch on={r.enabled} label={r.title} disabled={actions.busy} onChange={() => { if (r.enabled) setTurningOff(r); else void actions.turn(r, true) }} />}
                detail={<Limits row={r} busy={actions.busy} onForm={actions.onForm} onSave={next => actions.limit(r, next)} />} />
            ))}
          </ul>
        )}
        {actions.failed && <Row sub control={<Button variant="outline" className={tap} onClick={actions.retry}>Try again</Button>}>We couldn't read whether Inhouse may post.</Row>}
        {notify.status === 'error' && <Row sub control={<Button variant="outline" className={tap} onClick={notify.retry}>Try again</Button>}>We couldn't read the channels.</Row>}
        {notify.status === 'loading' && <Row sub>Reading the channels.</Row>}
        {notify.status === 'ready' && channels.length === 0 && <Row sub title="No channels yet">Inhouse can only post in channels listed here.</Row>}
        {channels.map(c => (
          <Row key={c.channelId} sub title={`#${c.name}`} control={manage && (
            <Button variant="ghost" className={cn('-mr-2 text-foreground-3', tap)} aria-label={`Remove #${c.name} from posting`} disabled={notify.busy} onClick={() => setRemoving({ id: c.channelId, name: c.name })}>Remove</Button>
          )}>{c.alerts && c.summary ? 'Gets the alerts and the morning summary.' : c.alerts ? 'Gets the alerts.' : c.summary ? 'Gets the morning summary.' : 'Inhouse can post here when someone asks it to.'}</Row>
        ))}
        {manage && notify.status === 'ready' && <AddPosting notify={notify} tap={tap} />}
      </div>
      {turningOff && (
        <Confirm label={`Turn off "${turningOff.title}"?`} title={`Turn off "${turningOff.title}"?`} action="Turn off" onCancel={() => setTurningOff(null)} onConfirm={() => { const r = turningOff; setTurningOff(null); void actions.turn(r, false) }}>
          {turnOffWords(turningOff)}
        </Confirm>
      )}
      {removing && (
        <Confirm label={`Stop posting in #${removing.name}?`} title={`Stop posting in #${removing.name}?`} action="Remove" onCancel={() => setRemoving(null)} onConfirm={() => { const c = removing; setRemoving(null); void notify.remove(c.id) }}>
          Inhouse stops posting there, alerts and the morning summary included. What it already posted stays in Slack.
        </Confirm>
      )}
    </DetailSection>
  )
}

/** Why a channel in the list can't be picked. */
const WHY_NOT: Record<NonNullable<AvailableChannel['disabled']>, string> = { shared_channel: 'Shared with another company', not_member: "The connected account isn't in it" }

function AddPosting({ notify, tap }: { notify: NotifyView; tap?: string | undefined }) {
  const trigger = useRef<HTMLButtonElement>(null)
  if (notify.pickerError) {
    return (
      <Row sub control={<Button variant="outline" className={tap} disabled={notify.pickerLoading} onClick={notify.retry}>Try again</Button>}>
        {notify.pickerError === 'disconnected' ? "Slack isn't connected, or it's paused, so no channel can be added now." : "Slack didn't answer, so no channel can be added now."}
      </Row>
    )
  }
  const left = (notify.available ?? []).filter(a => !notify.list?.channels.some(c => c.channelId === a.channelId))
  const loading = notify.pickerLoading && notify.available === null
  const label = loading ? 'Loading channels' : left.length === 0 ? 'No channels left' : 'Add a channel to post in'
  return (
    <Row sub control={(
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger ref={trigger} asChild>
          <Button variant="outline" className={tap} disabled={notify.busy || loading || left.length === 0}>{!loading && left.length > 0 && <Icon name="add" size={18} />}{label}</Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" collisionPadding={16} onInteractOutside={triggerTogglesMenu(trigger)} className="max-h-list-cap min-w-52 rounded-xl p-1.25">
          {left.map(c => (
            <MenuItem key={c.channelId} disabled={!!c.disabled} aria-disabled={!!c.disabled || undefined} textValue={c.name} className="h-auto min-h-8.5 rounded-md py-1 text-base" onSelect={() => void notify.add(c.channelId)}>
              <span>#{c.name}{c.disabled && <span className="block text-xs">{WHY_NOT[c.disabled]}</span>}</span>
            </MenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    )}>
      Public channels only. Everyone in a channel can read what's posted, guests included.{notify.truncated && ' Showing the first 2,000 channels.'}
    </Row>
  )
}
