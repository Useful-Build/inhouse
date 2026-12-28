// Settings > Auto-approvals: what the Inhouse agent may do without asking, each with Remove.
// A member sees their own permissions; an admin sees everyone's, each named by whose it is. Remove shows only where the
// permission's own `can.remove` says so (display only: the server checks again) and asks first. The demo lists its
// sample permissions and those its Always allow makes (mock-actions.ts).
import { useCallback, useState } from 'react'
import { agent } from '../../agent'
import type { AgentErrorCode, Permission } from '../../agent/types'
import { AgentError } from '../../agent/types'
import { useCtx, useUi } from '../../state/store'
import { useLiveRead } from '../../state/store-hooks'
import { Button, EmptyState, SectionHeader } from '../../ui'
import { Confirm } from '../../ui/fields'
import { LoadError } from '../../ui/retry'
import { cn } from '@/lib/utils'
import { useControlSize } from './control-size'
import { permissionDesc, removeRefusal } from './permission-words'
import { useBrandPerson } from '../../shell/asks-count'

type ListState = { status: 'loading' } | { status: 'error'; error: AgentErrorCode } | { status: 'ready'; items: Permission[] }

export function Permissions() {
  const { data } = useCtx()
  const showToast = useUi(s => s.showToast)
  const [list, setList] = useState<ListState>({ status: 'loading' })
  const [asking, setAsking] = useState<Permission | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [refusal, setRefusal] = useState<string | null>(null)
  const me = agent.me()
  const nameOf = (id: string) => data.people.members.find(m => m.id === id)?.name
  // Only a brand person has permissions (route 110): nothing is read until `me()` is in.
  const brandPerson = useBrandPerson()

  // A read behind a list already shown (a change elsewhere, a catch-up before the network is back) that fails leaves the
  // list as it is: only a page with nothing to show says it couldn't load.
  const read = useCallback(() => agent.permissions().then(items => setList({ status: 'ready', items }), (e: unknown) => {
    console.warn('Inhouse: could not read the auto-approvals.', e)
    setList(s => (s.status === 'ready' ? s : { status: 'error', error: e instanceof AgentError ? e.code : 'unknown' }))
  }), [])
  // Read again when a permission is given, removed or revoked anywhere (an answer on a card, another tab, a limit an Admin
  // changed); never under a removal that is still on its way.
  useLiveRead(['permissions'], read, { on: brandPerson, hold: busy !== null })

  const { button } = useControlSize()

  const remove = (p: Permission) => {
    setBusy(p.id)
    setRefusal(null)
    void agent.removePermission(p.id, p.rev).then(items => {
      setList({ status: 'ready', items })
      showToast('Auto-approval removed. Your Inhouse agent will ask before doing this again.', { icon: 'check' })
    }, (e: unknown) => {
      setRefusal(removeRefusal(e))
      void read()
    }).finally(() => setBusy(null))
  }

  if (!brandPerson) return null
  if (list.status === 'loading') return <p role="status" className="mt-6 text-sm text-muted-foreground">Loading auto-approvals.</p>
  if (list.status === 'error') return <LoadError what="auto-approvals" error={list.error} onRetry={() => { setList({ status: 'loading' }); void read() }} />
  return (
    <section aria-labelledby="always-allowed">
      <SectionHeader id="always-allowed" title="Allowed without asking" className="mt-8 mb-2.5" />
      {refusal && <p role="alert" className="m-0 mb-2.5 text-sm text-destructive-text">{refusal}</p>}
      {list.items.length === 0
        ? <EmptyState>No auto-approvals yet. When you choose Always allow on an action, it appears here.</EmptyState>
        : (
          <ul className="m-0 list-none rounded-2xl border border-border bg-card px-5 py-0">
            {list.items.map((p, i) => (
              <li key={p.id} data-permission={p.id} className={cn('flex flex-wrap items-center gap-x-8 gap-y-3 py-3.5', i > 0 && 'border-t border-divider')}>
                <div className="min-w-0 grow basis-65">
                  <div className="text-base font-medium wrap-anywhere">{p.title}</div>
                  <div className="mt-1 text-sm text-pretty text-muted-foreground">{permissionDesc(p, me?.memberId, nameOf)}</div>
                </div>
                {p.can.remove && (
                  <Button variant="outline" size={button} aria-label={`Remove: ${p.title}`} disabled={busy !== null} onClick={() => setAsking(p)}>Remove</Button>
                )}
              </li>
            ))}
          </ul>
        )}
      {asking && (
        <Confirm label="Remove this auto-approval?" title="Remove this auto-approval?" action="Remove" onCancel={() => setAsking(null)} onConfirm={() => { const p = asking; setAsking(null); remove(p) }}>
          {`${asking.title}. Your Inhouse agent will ask for approval before doing this again.`}
        </Confirm>
      )}
    </section>
  )
}
