// The approvals row of the Access card on a tool connected by address. An Admin lets members use the changes of any set of these tools
// (`t:mcp_member_approve`, a brand setting holding the set, audited); a Member reads where it stands in plain words. Each
// tool's level still decides how a change goes (Always allow runs it, Ask first shows its card): this only says who may.
import { useSyncExternalStore } from 'react'
import { MEMBERS_APPROVE_SETTING, membersApproveTools } from '../../../../shared/contract/settings-table'
import { agent } from '../../../agent'
import { useUi } from '../../../state/store'
import { tell } from '../../settings/write'
import { AccessRow } from './AccessRow'
import { membersApproveWords } from './view'

export function MembersApprove({ connectionId, name, mayChange }: { connectionId: string; name: string; mayChange: boolean }) {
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

  return <AccessRow hooks={{ 'data-members-approve': on ? 'on' : 'off' }} {...words} on={on} label={`Members can use changes in ${name}`} onChange={mayChange ? flip : undefined} />
}
