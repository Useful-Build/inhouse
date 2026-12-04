// Stage 2 S-40: the approvals row on a tool connected by address. An Admin (or the Inhouse team) marks the one tool whose
// changes members may approve themselves (`t:mcp_member_approve`, a brand setting, audited); a Member reads where it
// stands in plain words. Each change still shows its exact card, every time: this only says who may answer it.
import { useSyncExternalStore } from 'react'
import { cn } from '@/lib/utils'
import { MEMBERS_APPROVE_SETTING, membersApproveTool } from '../../../../shared/contract/settings-table'
import { agent } from '../../../agent'
import { useUi } from '../../../state/store'
import { SectionHeader, Switch } from '../../../ui'
import { tell } from '../../settings/write'
import { membersApproveWords } from './view'

export function MembersApprove({ connectionId, name, mayChange, className }: { connectionId: string; name: string; mayChange: boolean; className?: string }) {
  const showToast = useUi(s => s.showToast)
  const state = useSyncExternalStore(agent.subscribe, agent.getSnapshot)
  const data = useSyncExternalStore(agent.subscribe, agent.read)
  const marked = membersApproveTool(state.settings[MEMBERS_APPROVE_SETTING])
  const on = marked === connectionId
  // Another connected tool holds the mark now; a removed one (no longer listed) holds nothing.
  const other = marked !== null && !on ? data.tools.details[marked] : undefined
  const words = membersApproveWords(name, on, mayChange, other?.connection ? other.name : null)

  const flip = () => {
    const next = !on
    tell(agent.setSetting(MEMBERS_APPROVE_SETTING, next ? connectionId : null).then(() => {
      showToast(next ? `Members can approve their own changes in ${name}.` : `An admin approves each change in ${name} again.`)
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
          {mayChange && <Switch on={on} label={`Members can approve changes in ${name}`} onChange={flip} />}
        </div>
      </div>
    </>
  )
}
