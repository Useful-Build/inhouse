// The websites Inhouse may open: a list with Remove on each row and an Add row under it. It sits inside the choice that uses it
// (WebAccess.tsx), or under it on a phone.
// Pasting a full link shows the names it adds ("Adds kestrelsupply.com and www.kestrelsupply.com": a bare site brings its
// www pair as a second row, and a www site its bare name); a refusal (a local name, an address, a repeat, a
// full list) shows under the field in the same words the server uses at save. Admins edit it (`t:webfetch`, brand scope),
// on a phone too (the page's other team settings are read there); a Member only reads it.
import { useId, useRef, useState } from 'react'
import { agent } from '../../agent'
import { AgentError } from '../../agent/types'
import { Button, IconButton } from '../../ui'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { useUi } from '../../state/store'
import { useControlSize } from './control-size'
import { hostFromInput, hostsOf, withHost, withoutHost, withSite } from './website-list'
import { tell } from './write'

const KEY = 't:webfetch'

export function WebsiteList({ saved, editable }: { saved: string; editable: boolean }) {
  const hosts = hostsOf(saved)
  const [draft, setDraft] = useState('')
  const [refused, setRefused] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // The same lock for a toast's Undo, which runs after this render's `busy` has gone stale.
  const inFlight = useRef(false)
  const showToast = useUi(s => s.showToast)
  const helpId = useId()
  const typed = hostFromInput(draft)
  const added = typed && 'host' in typed ? withSite(saved, typed.host) : null
  // What sits under the field: why it can't be added (live as you type), what the server said, or what gets added.
  const problem = refused ?? (typed && 'error' in typed ? typed.error : added && 'error' in added ? added.error : null)

  /** One write at a time. A stale save is the page's usual "Someone changed this"; any other refusal shows under the field. */
  const save = async (value: string): Promise<boolean> => {
    inFlight.current = true
    setBusy(true)
    try {
      await agent.setSetting(KEY, value)
      return true
    } catch (e) {
      if (e instanceof AgentError && e.code === 'conflict' && e.current) tell(Promise.reject(e))
      else setRefused(e instanceof AgentError ? e.message : 'The list was not saved. Try again.')
      return false
    } finally { inFlight.current = false; setBusy(false) }
  }
  const add = async () => {
    if (!typed || 'error' in typed || !added || 'error' in added || inFlight.current) return
    setRefused(null)
    if (await save(added.value)) setDraft('')
  }
  const remove = async (host: string) => {
    if (inFlight.current) return
    setRefused(null)
    if (await save(withoutHost(saved, host))) showToast(`Removed ${host}`, { icon: 'delete', undo: () => { void undoRemove(host) } })
  }
  /**
   * Undo puts back only the host it removed, onto the list as saved now: a change made since (another add or remove, here
   * or in another tab) stays. Skipped while a save is under way (a note offers Undo again); a host already back says so in a
   * note, and a full list says so under the field.
   */
  const undoRemove = async (host: string) => {
    if (inFlight.current) { showToast('Still saving. Try Undo again in a moment.', { icon: 'info', key: 'websites-undo', undo: () => { void undoRemove(host) } }); return }
    const now = agent.getSnapshot().settings[KEY] ?? ''
    if (hostsOf(now).includes(host)) { showToast(`${host} is already on the list.`, { icon: 'info', key: 'websites-undo' }); return }
    const back = withHost(now, host)
    if ('error' in back) { setRefused(back.error); return }
    setRefused(null)
    await save(back.value)
  }

  const size = useControlSize()

  return (
    <div data-websites className="rounded-xl border border-border bg-muted">
      {hosts.length === 0 && <p role="status" className="m-0 border-b border-border px-3.5 py-3 text-sm text-pretty text-muted-foreground">{editable ? "Nothing listed yet, so it can't open any website. Add the first one below." : 'No websites listed yet. Ask an admin to add websites.'}</p>}
      <ul aria-label="Listed websites" className="m-0 list-none p-0">
        {hosts.map(h => (
          <li key={h} className="flex min-h-10 items-center gap-3 border-b border-border pr-1.5 pl-3.5">
            <span className="min-w-0 flex-1 text-sm break-all">{h}</span>
            {editable && <IconButton icon="close" size={16} box="icon-sm" label={`Remove ${h}`} tip={false} disabled={busy} onClick={() => { void remove(h) }} />}
          </li>
        ))}
      </ul>
      {editable && (
        <form className="flex flex-wrap items-start gap-2 p-2" onSubmit={e => { e.preventDefault(); void add() }}>
          <div className="min-w-0 flex-1 basis-60">
            <Input type="text" inputMode="url" aria-label="Add a website" placeholder="Paste a link or type a website" value={draft} disabled={busy}
              autoComplete="off" spellCheck={false} autoCapitalize="none" aria-invalid={problem ? true : undefined} aria-describedby={helpId}
              size={size.field}
              onChange={e => { setDraft(e.target.value); setRefused(null) }} />
            <p id={helpId} aria-live="polite" className={cn('m-0 px-1.5 text-sm text-pretty not-empty:pt-1.5 not-empty:pb-0.5', problem ? 'text-destructive-text' : 'text-muted-foreground')}>
              {problem ?? (added && 'value' in added ? <>Adds {added.added.map((h, i) => <span key={h}>{i > 0 && ' and '}<strong className="font-strong text-foreground">{h}</strong></span>)}</> : null)}
            </p>
          </div>
          <Button variant="outline" {...size.button} type="submit" disabled={busy || !added || 'error' in added} className={cn(size.button.className, 'max-sm:w-full')}>Add</Button>
        </form>
      )}
    </div>
  )
}
