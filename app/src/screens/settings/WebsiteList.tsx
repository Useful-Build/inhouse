// The websites the Inhouse agent may read: a list with Remove on each row and an Add row under it.
// Pasting a full link shows the names it adds ("Adds kestrelsupply.com and www.kestrelsupply.com": a bare site brings its
// www pair as a second row, and a www site its bare name); a refusal (a local name, an address, a repeat, a
// full list) shows under the field in the same words the server uses at save. Admins edit it (`t:webfetch`, brand scope),
// on a phone too (the page's other team settings are read there); a Member only reads it.
import { useId, useRef, useState } from 'react'
import { agent } from '../../agent'
import { AgentError } from '../../agent/types'
import { keepUnitsTogether } from '../../agent/clock'
import { Button, EmptyState, SectionHeader } from '../../ui'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { useUi } from '../../state/store'
import { hostFromInput, hostsOf, withHost, withoutHost, withSite } from './website-list'
import { tell } from './write'

const KEY = 't:webfetch'
export const WEBSITES_TITLE = 'Allowed websites'
const NOTE = 'Your Inhouse agent only opens pages on these websites. For any other site, it stops so you can ask an admin to add it.'
const OPEN_NOTE = 'Set to any public website, so this list isn’t used.'

export function WebsiteList({ saved, editable, open }: { saved: string; editable: boolean; open: boolean }) {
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
    if (await save(withoutHost(saved, host))) showToast(`Removed ${host}`, { icon: 'delete', ms: 4000, undo: () => { void undoRemove(host) } })
  }
  /**
   * Undo puts back only the host it removed, onto the list as saved now: a change made since (another add or remove, here
   * or in another tab) stays. Skipped while a save is under way (a note offers Undo again); a host already back says so in a
   * note, and a full list says so under the field.
   */
  const undoRemove = async (host: string) => {
    if (inFlight.current) { showToast('Still saving. Try Undo again in a moment.', { icon: 'info', ms: 4000, key: 'websites-undo', undo: () => { void undoRemove(host) } }); return }
    const now = agent.getSnapshot().settings[KEY] ?? ''
    if (hostsOf(now).includes(host)) { showToast(`${host} is already on the list.`, { icon: 'info', ms: 3000, key: 'websites-undo' }); return }
    const back = withHost(now, host)
    if ('error' in back) { setRefused(back.error); return }
    setRefused(null)
    await save(back.value)
  }

  return (
    <section aria-label={WEBSITES_TITLE} data-websites>
      <SectionHeader title={WEBSITES_TITLE} count={open ? undefined : hosts.length} className="mt-6 mb-1" />
      <p className="m-0 mb-2.5 px-0.5 text-sm text-pretty text-muted-foreground">{keepUnitsTogether(open ? OPEN_NOTE : NOTE)}</p>
      {!open && (
        <div className="rounded-2xl border border-border bg-card">
          {hosts.length === 0 && <EmptyState variant="inline">{editable ? 'No websites listed yet. Add a website below to let your Inhouse agent read it.' : 'No websites listed yet. Ask an admin to add websites.'}</EmptyState>}
          <ul className="m-0 list-none p-0">
            {hosts.map((h, i) => (
              <li key={h} className={cn('flex items-center gap-3 px-5.5 py-2.75', i > 0 && 'border-t border-divider')}>
                <span className="min-w-0 flex-1 text-md font-medium break-all">{h}</span>
                {editable && <Button variant="soft" size="lg" aria-label={`Remove ${h}`} disabled={busy} onClick={() => { void remove(h) }}>Remove</Button>}
              </li>
            ))}
          </ul>
          {editable && (
            <form className={cn('flex flex-wrap items-start gap-3 px-5.5 py-3.5', hosts.length > 0 && 'border-t border-divider')} onSubmit={e => { e.preventDefault(); void add() }}>
              <div className="min-w-0 flex-1 basis-60">
                <Input type="text" inputMode="url" aria-label="Add a website" placeholder="Paste a link or type a website, like example.com" value={draft} disabled={busy}
                  autoComplete="off" spellCheck={false} autoCapitalize="none" aria-invalid={problem ? true : undefined} aria-describedby={helpId}
                  className="box-border h-9.5 w-full rounded-lg bg-card px-3.25 text-base text-foreground shadow-none focus-visible:border-foreground/45 focus-visible:shadow-halo focus-visible:ring-0 md:text-base"
                  onChange={e => { setDraft(e.target.value); setRefused(null) }} />
                <p id={helpId} aria-live="polite" className={cn('m-0 mt-1.75 text-sm text-pretty', problem ? 'text-destructive-text' : 'text-muted-foreground')}>
                  {problem ?? (added && 'value' in added ? <>Adds {added.added.map((h, i) => <span key={h}>{i > 0 && ' and '}<strong className="font-strong text-foreground">{h}</strong></span>)}</> : null)}
                </p>
              </div>
              <Button size="lg" type="submit" disabled={busy || !added || 'error' in added} className="max-sm:w-full">Add website</Button>
            </form>
          )}
        </div>
      )}
    </section>
  )
}
