// What the agent does in Shopify, one row for each: its reads (always on, no switch) and the changes it may make, each with
// its state and limits. An Admin switches a change on or off here, as on Settings > Actions and limits, and opens its
// limits from the row; a Member reads the same rows with a state badge and nothing to press.
import { useCallback, useState, useSyncExternalStore } from 'react'
import { agent } from '../../../agent'
import type { AgentErrorCode, CeilingRow, ToolList } from '../../../agent/types'
import { AgentError } from '../../../agent/types'
import { CONFLICT } from '../../../../shared/contract/error-codes'
import { useUi } from '../../../state/store'
import { useLiveRead } from '../../../state/store-hooks'
import { Badge } from '@/components/ui/badge'
import { Button, Icon, Switch } from '../../../ui'
import { Confirm } from '../../../ui/fields'
import { LoadError } from '../../../ui/retry'
import { changeRefusal, limitParts, turnOffWords, valuesOf } from '../../settings/ceiling-words'
import { AbilityList } from './AbilityList'
import type { AbilityItem } from './AbilityList'

type ListState = { status: 'loading' } | { status: 'error'; error: AgentErrorCode } | { status: 'ready'; list: ToolList }

/** `readTag`: the tool's own state as its reads show it ("On", "Paused"); a read has no switch of its own. */
export function ShopifyAbilities({ readTag }: { readTag: string }) {
  const openSettings = useUi(s => s.openSettings)
  const showToast = useUi(s => s.showToast)
  const [state, setState] = useState<ListState>({ status: 'loading' })
  const [turningOff, setTurningOff] = useState<CeilingRow | null>(null)
  const [busy, setBusy] = useState(false)
  // Read again when the viewer's role changes (the demo's "View as"), so a Member never keeps an Admin's switches.
  const role = useSyncExternalStore(agent.subscribe, () => agent.me()?.role ?? null)

  // A read behind a list already shown (a change elsewhere, a catch-up before the network is back) that fails leaves the
  // list as it is: only a page with nothing to show says it couldn't load.
  const read = useCallback(() => agent.shopifyTools().then(list => setState({ status: 'ready', list }), (e: unknown) => {
    console.warn("Inhouse: could not read the tool's abilities.", e)
    setState(s => (s.status === 'ready' ? s : { status: 'error', error: e instanceof AgentError ? e.code : 'unknown' }))
  }), [])
  // Another role's list is never kept behind a failed read: a new role starts from nothing shown.
  const [readAs, setReadAs] = useState(role)
  if (readAs !== role) { setReadAs(role); setState({ status: 'loading' }) }
  // Read again when a limit or the connection changes elsewhere; never under a switch that is still saving.
  useLiveRead(['permissions', 'tools'], read, { key: role, hold: turningOff !== null || busy })

  /** The row as the server has it now. */
  const put = (row: CeilingRow) => setState(s => (s.status === 'ready' ? { status: 'ready', list: { ...s.list, writes: s.list.writes.map(w => (w.operation === row.operation ? row : w)) } } : s))

  /** Switches one change at the rev read; a stale one shows the row as it is now. */
  async function save(row: CeilingRow, enabled: boolean): Promise<void> {
    setBusy(true)
    try {
      put(await agent.setCeiling(row.operation, { ...valuesOf(row), enabled, ifRev: row.rev }))
      showToast(`${row.title} is ${enabled ? 'on' : 'off'}.`, { icon: 'check', ms: 4000 })
    } catch (e) {
      const current = e instanceof AgentError && e.code === CONFLICT && e.current ? (e.current as unknown as CeilingRow) : null
      if (current) put(current)
      else if (e instanceof AgentError && e.code === CONFLICT) read()
      showToast(changeRefusal(e), { icon: 'info', ms: 5000 })
    } finally { setBusy(false) }
  }

  if (state.status === 'loading') return <p role="status" className="mt-1 text-sm text-muted-foreground">Reading what your Inhouse agent can do.</p>
  if (state.status === 'error') return <LoadError what="Shopify's tools" error={state.error} onRetry={() => { setState({ status: 'loading' }); read() }} />
  const { list } = state
  const on = readTag === 'On'
  // Shopify paused or not connected: no change runs, whatever its own switch says, so a change shows that instead of its ceiling.
  const held = on ? null : readTag === 'Paused' ? 'Paused' : 'Off'
  const items: AbilityItem[] = [
    ...list.reads.map((r): AbilityItem => ({ key: r.key, icon: 'visibility', title: r.title, text: r.text, tone: on ? 'on' : 'muted', badge: { label: readTag, check: on } })),
    ...list.writes.map((w): AbilityItem => ({
      key: w.operation, icon: 'edit', title: w.title, text: limitParts(w).join(' · '), tone: w.enabled && held === null ? 'on' : 'muted',
      ...(list.can.edit
        ? {
            badge: null,
            trailing: (
              <div className="flex flex-none items-center gap-2">
                <Button variant="ghost" size="sm" aria-label={`Edit limits: ${w.title}`} onClick={() => openSettings('team-ceiling')}><Icon name="edit" size={16} />Edit limits</Button>
                {held !== null
                  ? <Badge variant="outline" size="lg" data-ability-held>{held}</Badge>
                  : <Switch on={w.enabled} label={w.title} onChange={busy ? undefined : () => { if (w.enabled) setTurningOff(w); else void save(w, true) }} />}
              </div>
            ),
          }
        : { badge: { label: held ?? (w.enabled ? 'On' : 'Off'), check: w.enabled && held === null } }),
    })),
  ]
  return (
    <>
      <AbilityList items={items} clamp={false} />
      {turningOff && (
        <Confirm label={`Turn off “${turningOff.title}”?`} title={`Turn off “${turningOff.title}”?`} action="Turn off" onCancel={() => setTurningOff(null)}
          onConfirm={() => { const r = turningOff; setTurningOff(null); void save(r, false) }}>
          {turnOffWords(turningOff)}
        </Confirm>
      )}
    </>
  )
}
