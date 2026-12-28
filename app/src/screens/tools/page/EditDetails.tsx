// An Admin's edit of a tool's name and what it's for, in place of the page's title (route 163). The name is what the
// Connectors list and the agent call it; "what it's for" is the line the agent reads to pick the right tool. The connection's
// own id never changes, so a rename only checks the name's characters. Opened by "Draft it", the about field starts
// with the model's draft (route 178), marked as drafted until it's changed; Save changes is what keeps it.
import { useEffect, useRef, useState } from 'react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Button, Icon } from '../../../ui'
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
  // Opened by the pencil: the name takes focus, as the field the pencil was for; by "Draft it", the drafted line does.
  const first = useRef<HTMLInputElement>(null)
  const aboutField = useRef<HTMLInputElement>(null)
  useEffect(() => { (draft !== undefined ? aboutField : first).current?.focus() }, [draft])
  const fromDraft = draft !== undefined && ab === draft
  const nameBad = nameTextProblem(nm.trim())
  const aboutBad = aboutProblem(ab.trim())
  const same = nm.trim() === name && ab.trim() === about
  return (
    <form data-edit-details className="grid max-w-110 min-w-0 flex-1 gap-3.5" aria-label="Edit name and what it's for"
      onSubmit={e => {
        e.preventDefault()
        if (busy || nameBad !== null || aboutBad !== null) return
        if (same) { onCancel(); return }
        setBusy(true); setFailed(null)
        void onSave(nm.trim(), ab.trim()).then(why => { if (why !== null) { setBusy(false); setFailed(why) } })
      }}>
      <div>
        <Label htmlFor="tool-name" className="mb-1.5 block text-sm font-strong">Name</Label>
        <Input ref={first} id="tool-name" autoComplete="off" value={nm} aria-invalid={nameBad !== null} aria-describedby={nameBad ? 'tool-name-problem' : undefined} onChange={e => setNm(e.target.value)} />
        {nameBad && <p id="tool-name-problem" role="alert" className="mt-1.5 text-sm text-destructive-text">{nameBad}</p>}
      </div>
      <div>
        <Label htmlFor="tool-about" className="mb-1.5 block text-sm font-strong">What it's for</Label>
        <Input ref={aboutField} id="tool-about" autoComplete="off" value={ab} aria-invalid={aboutBad !== null} aria-describedby={aboutBad ? 'tool-about-problem' : 'tool-about-hint'} onChange={e => setAb(e.target.value)} />
        {aboutBad
          ? <p id="tool-about-problem" role="alert" className="mt-1.5 text-sm text-destructive-text">{aboutBad}</p>
          : <p id="tool-about-hint" className="mt-1.5 flex items-start gap-1.5 text-sm text-pretty text-muted-foreground">
              {fromDraft && <Icon name="spark" size={13} className="mt-1 flex-none text-brand" />}
              <span>{fromDraft ? `Drafted from ${name}'s actions. ` : ''}Your Inhouse agent reads this to pick the right tool.</span>
            </p>}
      </div>
      {failed !== null && <p role="alert" className="text-sm text-pretty text-destructive-text">{failed}</p>}
      <div className="flex gap-2">
        <Button type="submit" size="lg" disabled={busy || nameBad !== null || aboutBad !== null}><BusyLabel busy={busy} idle="Save changes" doing="Saving" /></Button>
        <Button variant="outline" size="lg" disabled={busy} onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  )
}
