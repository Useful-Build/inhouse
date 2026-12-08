// The approvals row on a tool connected by address. An Admin lets members use the changes of any set of these tools
// (`t:mcp_member_approve`, a brand setting holding the set, audited); a Member reads where it stands in plain words. Each
// tool's level still decides how a change goes (Always allow runs it, Needs approval shows its card): this only says who may.
import { useSyncExternalStore } from 'react'
import { cn } from '@/lib/utils'
import { MEMBERS_APPROVE_SETTING, membersApproveTools } from '../../../../shared/contract/settings-table'
import { agent } from '../../../agent'
import { useUi } from '../../../state/store'
import { SectionHeader, Switch } from '../../../ui'
import { tell } from '../../settings/write'
import { membersApproveWords } from './view'

export function MembersApprove({ connectionId, name, mayChange, className }: { connectionId: string; name: string; mayChange: boolean; className?: string }) {
  const showToast = useUi(s => s.showToast)
  const state = useSyncExternalStore(agent.subscribe, agent.getSnapshot)
  const marked = membersApproveTools(state.settings[MEMBERS_APPROVE_SETTING])
  const on = marked.includes(connectionId)
  const words = membersApproveWords(name, on, mayChange)

  // The other tools in the set stay as they are; an empty set is saved as none.
  const flip = () => {
    const next = !on
    const set = next ? [...marked, connectionId] : marked.filter(id => id !== connectionId)
    tell(agent.setSetting(MEMBERS_APPROVE_SETTING, set.length > 0 ? set.join('\n') : null).then(() => {
      showToast(next ? `Members can use changes in ${name}.` : `An admin approves each member's change in ${name} again.`)
    }))
  }

  return (
    <>
      <SectionHeader title="Approvals" className={className} />
      <div data-members-approve={on ? 'on' : 'off'} className="rounded-2xl border border-border bg-card px-5.5">
        <div className={cn('flex gap-x-6 gap-y-3 py-4', mayChange ? 'flex-wrap items-center' : 'items-start')}>
          <div className={cn('min-w-0 grow', mayChange ? 'basis-65' : 'basis-0')}>
            <div className="text-md font-strong">{words.title}</div>
            <div className="mt-0.5 text-sm text-pretty text-muted-foreground">{words.text}</div>
          </div>
          {mayChange && <Switch on={on} label={`Members can use changes in ${name}`} onChange={flip} />}
        </div>
      </div>
    </>
  )
}
