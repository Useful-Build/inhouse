// The trust row of the Access card on a tool connected by address: may the agent send what it read in the brand's other tools to this one?
// The egress guard refuses that for a tool that isn't trusted, and its refusal points here. An Admin flips it through
// route 164 at the revision the page read (asked first when turning it on, since data then leaves for this tool); a Member
// reads where it stands.
import { useEffect, useRef, useState } from 'react'
import { agent } from '../../../agent'
import { AgentError } from '../../../agent/types'
import { useUi } from '../../../state/store'
import { Confirm } from '../../../ui/fields'
import { AccessRow } from './AccessRow'
import { trustWords } from './view'

export function TrustData({ connectionId, name, trusted, rev, onSaved }: {
  connectionId: string; name: string; trusted: boolean
  /** The revision an Admin's page read (route 162); null for a Member, or before it's read: no switch then. */
  rev: number | null
  /** Reads the connection again, so the row shows the hub's word after a save or a refusal. */
  onSaved: () => void
}) {
  const showToast = useUi(s => s.showToast)
  const [asking, setAsking] = useState(false)
  const [saving, setSaving] = useState(false)
  const words = trustWords(name, trusted)
  // Mounted per connection (`key`): an answer that lands after the page left this one says and does nothing.
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  async function save(next: boolean, ifRev: number): Promise<void> {
    setAsking(false)
    setSaving(true)
    try {
      await agent.connections.setTrusted(connectionId, { trusted: next, ifRev })
      // The Connectors list holds each tool's trust too: read it again so a return there shows the new word.
      void agent.retry('tools')
      if (alive.current) showToast(next ? `${name} is trusted with your other tools' data.` : `${name} won't get your other tools' data now.`)
    } catch (e) {
      if (alive.current) {
        showToast(e instanceof AgentError && e.code === 'conflict'
          ? 'Someone changed this connector meanwhile. The page shows how it is now.'
          : `That change to ${name} didn't save. Try again.`, { icon: 'info', tier: 'error' })
      }
    } finally {
      if (alive.current) {
        setSaving(false)
        onSaved()
      }
    }
  }
  const flip = () => {
    if (rev === null || saving) return
    if (trusted) void save(false, rev)
    else setAsking(true)
  }

  return (
    <>
      <AccessRow hooks={{ 'data-tool-trust': trusted ? 'trusted' : 'untrusted' }} {...words} on={trusted} label={`Trust ${name} with your other tools' data`} onChange={rev !== null ? flip : undefined} />
      {asking && rev !== null && (
        <Confirm label={`Trust ${name}`} title={`Trust ${name}?`} action="Trust it" onCancel={() => setAsking(false)} onConfirm={() => { void save(true, rev) }}>
          Your Inhouse agent may then send what it reads in your other tools, such as customers' emails and order numbers,
          to {name}, and its scripts can read from {name}. Turn this on only if your team trusts {name} with that data.
        </Confirm>
      )}
    </>
  )
}
