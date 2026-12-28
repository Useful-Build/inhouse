// An Admin's edit of a connector's name and what it's for (route 163), in a dialog over its page. The name is what the
// Connectors list and the agent call it; "what it's for" is the line the agent reads to pick the right connector. The
// connection's own id never changes, so a rename only checks the name's characters. Opened by "Draft it", the about field
// starts with the model's draft (route 178), marked as drafted until it's changed; Save changes is what keeps it.
import { useState } from 'react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Button, Icon, Window } from '../../../ui'
import { useEscape } from '../../../ui/fields'
import { aboutProblem, nameTextProblem } from '../connect/flow'
import { BusyLabel } from './BusyLabel'

export function EditDetails({ name, about, draft, onSave, onCancel }: {
  name: string; about: string
  /** A drafted about line to start the field with (the saved one is `about`, which Save compares with). */
  draft?: string
  /** Saves both; resolves with a sentence to show when it didn't save, else null. */
  onSave: (name: string, about: string) => Promise<string | null>
  onCancel: () => void
}) {
  const [nm, setNm] = useState(name)
  const [ab, setAb] = useState(draft ?? about)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const fromDraft = draft !== undefined && ab === draft
  const nameBad = nameTextProblem(nm.trim())
  const aboutBad = aboutProblem(ab.trim())
  const same = nm.trim() === name && ab.trim() === about
  // Escape cancels, unless the save is on its way.
  const cancel = () => { if (!busy) onCancel() }
  useEscape(cancel)
  return (
    // Opened by "Draft it", the drafted line has the focus; else the name.
    <Window onClose={cancel} label={`Edit ${name}`} size="connect" layer="confirm" initialFocus={draft !== undefined ? '#tool-about' : '#tool-name'}>
      <form data-edit-details className="min-h-0 overflow-y-auto p-6"
        onSubmit={e => {
          e.preventDefault()
          if (busy || nameBad !== null || aboutBad !== null) return
          if (same) { onCancel(); return }
          setBusy(true); setFailed(null)
          void onSave(nm.trim(), ab.trim()).then(why => { if (why !== null) { setBusy(false); setFailed(why) } })
        }}>
        <h2 className="text-pretty wrap-anywhere">Edit {name}</h2>
        <div className="mt-5">
          <Label htmlFor="tool-name" className="mb-1.5 block text-sm">Name</Label>
          <Input id="tool-name" autoComplete="off" value={nm} aria-invalid={nameBad !== null} aria-describedby={nameBad ? 'tool-name-problem' : undefined} onChange={e => setNm(e.target.value)} />
          {nameBad && <p id="tool-name-problem" role="alert" className="mt-1.75 text-sm text-destructive-text">{nameBad}</p>}
        </div>
        <div className="mt-4">
          <Label htmlFor="tool-about" className="mb-1.5 block text-sm">What it's for</Label>
          <Input id="tool-about" autoComplete="off" value={ab} aria-invalid={aboutBad !== null} aria-describedby={aboutBad ? 'tool-about-problem' : 'tool-about-hint'} onChange={e => setAb(e.target.value)} />
          {aboutBad
            ? <p id="tool-about-problem" role="alert" className="mt-1.75 text-sm text-destructive-text">{aboutBad}</p>
            : <p id="tool-about-hint" className="mt-1.75 flex items-start gap-1.5 text-sm text-pretty text-muted-foreground">
                {fromDraft && <Icon name="spark" size={13} className="mt-1 flex-none text-brand" />}
                <span>{fromDraft ? `Drafted from ${name}'s actions. ` : ''}Inhouse reads this to pick the right connector.</span>
              </p>}
        </div>
        {failed !== null && <p role="alert" className="mt-3 text-sm text-pretty text-destructive-text">{failed}</p>}
        <div className="mt-6 flex flex-wrap justify-end gap-2">
          <Button variant="ghost" size="lg" className="text-foreground" disabled={busy} onClick={onCancel}>Cancel</Button>
          <Button type="submit" size="lg" disabled={busy || nameBad !== null || aboutBad !== null}><BusyLabel busy={busy} idle="Save changes" doing="Saving" /></Button>
        </div>
      </form>
    </Window>
  )
}
