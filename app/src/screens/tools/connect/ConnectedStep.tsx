// Connected: the connector's mark, that Inhouse can use it, and the way on (its page, or Done). What it may do stands on
// that page.
// A connection with no line on what it's for gets one drafted here from its actions (route 178), in a field the Admin can
// change. The draft is the connector's server's words made into a sentence, so it's saved (route 163) only when the Admin
// leaves by a button (Open or Done), first; a draft that fails or is slow leaves the field empty, and no button waits for it.
// A connector made to receive store data offers trust here, ticked: whichever button the Admin leaves by saves it first
// (the controller's `trust`), and closing the dialog leaves it untrusted.
import { useEffect, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Icon } from '../../../ui'
import { BusyLabel } from '../page/BusyLabel'
import { trustOfferWords } from '../page/view'
import { Head, MainButton } from './ConnectDialog'
import { aboutProblem, connectedLine, type ModeCounts } from './flow'
import type { AboutOnConnect } from './about-on-connect'

/**
 * The trust offer's state: ticked or not, a save on its way, why the last one didn't save, and `landed` when a save that
 * seemed to fail is found saved on reading the tool again.
 */
export type TrustOffer = { on: boolean; onChange: (on: boolean) => void; saving: boolean; error: string | null; landed: boolean }

export function ConnectedStep({ heading, mark, name, counts, about, trust, onOpen, onDone, onClose }: {
  heading?: RefObject<HTMLHeadingElement | null>; mark: ReactNode; name: string; counts: ModeCounts
  /** Null: the connection has its line already, and the step shows no field. */
  about: AboutOnConnect | null
  /** Offered only for a connector made to receive store data, right after its first connect, while it isn't trusted. */
  trust: TrustOffer | null
  onOpen: () => void; onDone: () => void
  /** Close, which saves nothing. */
  onClose: () => void
}) {
  const [line, setLine] = useState('')
  // `drafting` while route 178 is out; `drafted` holds the draft as it came, so the hint says so until the line is changed.
  const [drafting, setDrafting] = useState(about !== null)
  const [drafted, setDrafted] = useState<string | null>(null)
  // The button whose way out is saving the line.
  const [saving, setSaving] = useState<'open' | 'done' | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const typed = useRef(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  // Asked once, when the step opens (the parent's object may be a new one each time it draws).
  const asked = useRef(false)
  useEffect(() => {
    if (about === null || asked.current) return
    asked.current = true
    about.draft().then(
      d => {
        // Words the Admin typed meanwhile are theirs: the draft never replaces them.
        if (!alive.current || typed.current) return
        setLine(d); setDrafted(d)
      },
      // No draft is the field as it always was: empty, with its hint. Nothing to say.
      () => {},
    ).finally(() => { if (alive.current) setDrafting(false) })
  }, [about])
  const bad = about !== null ? aboutProblem(line.trim()) : null
  // Whichever button the Admin leaves by saves the line first, so the words they see are never dropped.
  const leave = (by: 'open' | 'done', then: () => void) => {
    if (about === null || line.trim() === '') { then(); return }
    if (bad !== null || saving !== null) return
    setSaving(by); setFailed(null)
    void about.save(line.trim()).then(why => {
      if (!alive.current) return
      // Saved: the step is free again, so a trust save that fails after it leaves the buttons usable.
      setSaving(null)
      if (why === null) then()
      else setFailed(why)
    })
  }
  const fromDraft = drafted !== null && line === drafted
  const held = saving !== null || bad !== null || trust?.saving === true
  return (
    <div data-connected>
      <Head heading={heading} mark={mark} title={`${name} is connected`} sub={connectedLine(name, counts)} onClose={onClose} />
      {about !== null && (
        <div data-about-draft={drafting ? 'drafting' : fromDraft ? 'drafted' : 'own'} className="mt-5.5">
          <Label htmlFor="connected-about" className="mb-1.5 block text-sm">What it's for</Label>
          <div className="relative">
            {drafting && line === '' && <Icon name="spark" size={14} className="pointer-events-none absolute top-3.5 left-3 text-foreground-3 animate-spark motion-reduce:animate-none" />}
            <Textarea id="connected-about" rows={2} className={drafting && line === '' ? 'pl-8' : 'pl-3.25'} value={line} disabled={saving !== null}
              placeholder={drafting ? `Drafting from ${name}'s actions…` : undefined} aria-busy={drafting}
              aria-invalid={bad !== null} aria-describedby={bad !== null ? 'connected-about-problem' : 'connected-about-hint'}
              onChange={e => { typed.current = true; setLine(e.target.value); setFailed(null) }} />
          </div>
          {bad !== null
            ? <p id="connected-about-problem" role="alert" className="mt-1.5 text-sm text-destructive-text">{bad}</p>
            : <p id="connected-about-hint" className="mt-1.5 flex items-start gap-1.5 text-sm text-pretty text-muted-foreground">
                {fromDraft && <Icon name="spark" size={13} className="mt-1 flex-none text-brand" />}
                <span>{fromDraft ? `Drafted from ${name}'s actions. ` : ''}Inhouse reads this to pick the right connector.</span>
              </p>}
          {failed !== null && <p role="alert" className="mt-1.5 text-sm text-pretty text-destructive-text">{failed}</p>}
        </div>
      )}
      {trust !== null && <TrustRow name={name} trust={trust} />}
      <div className="mt-6.5 flex flex-wrap gap-2 *:flex-1">
        <MainButton disabled={held} onClick={() => leave('open', onOpen)}><BusyLabel busy={saving === 'open'} idle={`Open ${name}`} doing="Saving" /></MainButton>
        <MainButton variant="outline" disabled={held} onClick={() => leave('done', onDone)}><BusyLabel busy={saving === 'done'} idle="Done" doing="Saving" /></MainButton>
      </div>
    </div>
  )
}

function TrustRow({ name, trust }: { name: string; trust: TrustOffer }) {
  const words = trustOfferWords(name)
  return (
    <>
      <label data-connect-trust={trust.on ? 'on' : 'off'} className="mt-4 flex cursor-pointer items-start gap-3 rounded-2xl px-4 py-3 ring-1 ring-border">
        <Checkbox checked={trust.on} disabled={trust.saving || trust.landed} onCheckedChange={v => trust.onChange(v === true)} className="mt-0.5" />
        <span className="min-w-0 flex-1">
          <span className="block text-base font-strong text-foreground">{words.label}</span>
          <span className="mt-0.5 block text-sm text-pretty text-muted-foreground">{words.text}</span>
        </span>
      </label>
      {trust.landed && <p role="status" data-connect-trust-saved className="mt-2 text-sm text-pretty text-muted-foreground">{name} can get your other tools' data.</p>}
      {trust.error !== null && <p role="alert" data-connect-trust-error className="mt-2 text-sm text-pretty text-destructive-text">{trust.error}</p>}
    </>
  )
}
