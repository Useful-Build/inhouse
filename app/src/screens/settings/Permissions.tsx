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
import { Avatar, Button, EmptyState, SectionHeader } from '../../ui'
import { Confirm } from '../../ui/fields'
import { LoadError } from '../../ui/retry'
import { cn } from '@/lib/utils'
import { useControlSize } from './control-size'
import { CARD, ROW_TEXT, ROW_TITLE, descNode } from './SettingRow'
import { isOwn, permissionDesc, removeRefusal } from './permission-words'
import { CardLogo } from '../chat/card-logo'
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
      showToast('Removed. Inhouse asks before doing this again.', { icon: 'check' })
    }, (e: unknown) => {
      setRefusal(removeRefusal(e))
      void read()
    }).finally(() => setBusy(null))
  }

  if (!brandPerson) return null
  if (list.status === 'loading') return <p role="status" className="text-sm text-muted-foreground">Loading auto-approvals.</p>
  if (list.status === 'error') return <LoadError what="auto-approvals" error={list.error} onRetry={() => { setList({ status: 'loading' }); void read() }} />
  const own = list.items.filter(p => isOwn(p, me?.memberId))
  const team = list.items.filter(p => !isOwn(p, me?.memberId))
  const group = (title: string, items: readonly Permission[]) => items.length > 0 && (
    <section aria-label={title}>
      {/* A member sees only their own, so there is nothing to tell apart. */}
      {me?.role === 'admin' && <SectionHeader title={title} className="mb-2.75 px-0.5" />}
      <ul className={cn(CARD, 'm-0 list-none p-0')}>
        {items.map(p => (
          <li key={p.id} data-permission={p.id} className="flex min-h-16 items-center gap-x-7 border-t border-divider px-5 py-3.75 first:border-t-0">
            <div className="flex min-w-0 grow basis-0 items-center gap-3.5">
              {p.holder.kind === 'member' && p.holder.memberId !== me?.memberId ? <Avatar who={p.holder.memberId} size={34} /> : <CardLogo accountId={p.tool.accountId} size="md" />}
              <div className="min-w-0 flex-1">
                <div className={ROW_TITLE}>{p.title}</div>
                <div className={ROW_TEXT}>{descNode(permissionDesc(p, me?.memberId, nameOf))}</div>
              </div>
            </div>
            {p.can.remove && (
              <Button variant="ghost" {...button} aria-label={`Remove: ${p.title}`} disabled={busy !== null} onClick={() => setAsking(p)}>Remove</Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
  return (
    <div className="flex flex-col gap-9">
      {refusal && <p role="alert" className="m-0 text-sm text-destructive-text">{refusal}</p>}
      {list.items.length === 0 && <EmptyState>Nothing yet. Inhouse asks you before every change.</EmptyState>}
      {group('Yours', own)}
      {group('Your team', team)}
      {asking && (
        <Confirm label="Ask first from now on?" title="Ask first from now on?" action="Ask first" tone="primary" onCancel={() => setAsking(null)} onConfirm={() => { const p = asking; setAsking(null); remove(p) }}>
          {`“${asking.title}” goes back to waiting for an approval each time.`}
        </Confirm>
      )}
    </div>
  )
}
