// The trust row on a tool connected by address: may the agent send what it read in the brand's other tools to this one?
// The egress guard refuses that for a tool that isn't trusted, and its refusal points here. An Admin flips it through
// route 164 at the revision the page read (asked first when turning it on, since data then leaves for this tool); a Member
// reads where it stands.
import { useEffect, useRef, useState } from 'react'
import { cn } from '@/lib/utils'
import { agent } from '../../../agent'
import { AgentError } from '../../../agent/types'
import { useUi } from '../../../state/store'
import { SectionHeader, Switch } from '../../../ui'
import { Confirm } from '../../../ui/fields'
import { trustWords } from './view'

export function TrustData({ connectionId, name, trusted, rev, onSaved, className }: {
  connectionId: string; name: string; trusted: boolean
  /** The revision an Admin's page read (route 162); null for a Member, or before it's read: no switch then. */
  rev: number | null
  /** Reads the connection again, so the row shows the hub's word after a save or a refusal. */
  onSaved: () => void
  className?: string
}) {
  const showToast = useUi(s => s.showToast)
  const [asking, setAsking] = useState(false)
  const [saving, setSaving] = useState(false)
  const words = trustWords(name, trusted)
  const mayChange = rev !== null
  // Mounted per connection (`key`): an answer that lands after the page left this one says and does nothing.
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  async function save(next: boolean, ifRev: number): Promise<void> {
    setAsking(false)
    setSaving(true)
    try {
      await agent.connections.setTrusted(connectionId, { trusted: next, ifRev })
      // The Tools list holds each tool's trust too: read it again so a return there shows the new word.
      void agent.retry('tools')
      if (alive.current) showToast(next ? `${name} is trusted with your other tools' data.` : `${name} won't get your other tools' data now.`)
    } catch (e) {
      if (alive.current) {
        showToast(e instanceof AgentError && e.code === 'conflict'
          ? 'Someone changed this tool meanwhile. The page shows how it is now.'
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
    if (rev === null) return
    if (trusted) void save(false, rev)
    else setAsking(true)
  }

  return (
    <>
      <SectionHeader title="Data from your other tools" className={className} />
      <div data-tool-trust={trusted ? 'trusted' : 'untrusted'} className="rounded-2xl border border-border bg-card px-5.5">
        <div className={cn('flex gap-x-6 gap-y-3 py-4', mayChange ? 'flex-wrap items-center' : 'items-start')}>
          <div className={cn('min-w-0 grow', mayChange ? 'basis-65' : 'basis-0')}>
            <div className="text-md font-strong">{words.title}</div>
            <div className="mt-0.5 text-sm text-pretty text-muted-foreground">{words.text}</div>
          </div>
          {mayChange && <Switch on={trusted} label={`Trust ${name} with your other tools' data`} onChange={saving ? undefined : flip} />}
        </div>
      </div>
      {asking && rev !== null && (
        <Confirm label={`Trust ${name}`} title={`Trust ${name}?`} action="Trust it" onCancel={() => setAsking(false)} onConfirm={() => { void save(true, rev) }}>
          Your Inhouse agent may then send what it reads in your other tools, such as customers' emails and order numbers,
          to {name}, and its scripts can read from {name}. Turn this on only if your team trusts {name} with that data.
        </Confirm>
      )}
    </>
  )
}
