// Connected: the check, what the agent can use now and how each kind of tool is set, from the counts the confirm left.
// The full levels stay on the tool page (Review each tool); Try it in a task opens a new task about the tool.
// A connection with no line on what it's for gets one drafted here from its tools (route 178), in a field the Admin can
// change. The draft is the tool's server's words made into a sentence, so it's saved (route 163) only when Done confirms
// it; a draft that fails or is slow leaves the field empty, and Done never waits for it.
import { useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Button, Icon } from '../../../ui'
import { BusyLabel } from '../page/BusyLabel'
import { Head, IconMark, SoftBox } from './ConnectDialog'
import { aboutProblem, usableLine, type ModeCounts } from './flow'
import type { AboutOnConnect } from './about-on-connect'

export function ConnectedStep({ heading, name, counts, personal, about, onReview, onTry, onDone }: {
  heading?: RefObject<HTMLHeadingElement | null>; name: string; counts: ModeCounts; personal: boolean
  /** Null: the connection has its line already, and the step shows no field. */
  about: AboutOnConnect | null
  onReview: () => void; onTry: () => void; onDone: () => void
}) {
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
  // A row only for a kind of tool the connection has.
  const rows = [
    { key: 'read', n: counts.read, icon: 'visibility', text: plural(counts.read, 'tool reads', 'tools read'), end: 'Allowed' },
    { key: 'ask', n: counts.ask, icon: 'edit', text: plural(counts.ask, 'tool asks first', 'tools ask first'), end: 'Ask each time' },
    { key: 'write', n: counts.write, icon: 'bolt', text: plural(counts.write, 'tool makes changes on its own', 'tools make changes on their own'), end: 'Always allowed' },
    { key: 'off', n: counts.off, icon: 'block', text: plural(counts.off, 'tool is blocked', 'tools are blocked'), end: 'Blocked' },
  ].filter(r => r.n > 0).map(({ key, icon, text, end }) => ({ key, icon, end, text: <span className="font-strong text-foreground">{text}</span> }))
  const [line, setLine] = useState('')
  // `drafting` while route 178 is out; `drafted` holds the draft as it came, so the hint says so until the line is changed.
  const [drafting, setDrafting] = useState(about !== null)
  const [drafted, setDrafted] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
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
  const done = () => {
    if (about === null || line.trim() === '') { onDone(); return }
    if (bad !== null || saving) return
    setSaving(true); setFailed(null)
    void about.save(line.trim()).then(why => {
      if (!alive.current) return
      if (why === null) { onDone(); return }
      setSaving(false); setFailed(why)
    })
  }
  const fromDraft = drafted !== null && line === drafted
  return (
    <div data-connected>
      <Head heading={heading} mark={<IconMark icon="check" tone="done" />} title={`${name} is connected`} sub={usableLine(name, counts, personal)} />
      <SoftBox rows={rows} />
      {about !== null && (
        <div data-about-draft={drafting ? 'drafting' : fromDraft ? 'drafted' : 'own'} className="mt-5">
          <Label htmlFor="connected-about" className="mb-1.5 block text-sm font-strong">What it's for</Label>
          <div className="relative">
            {drafting && line === '' && <Icon name="spark" size={14} className="pointer-events-none absolute top-3 left-3 text-foreground-3 animate-spark motion-reduce:animate-none" />}
            <Textarea id="connected-about" rows={2} className={drafting && line === '' ? 'pl-8' : undefined} value={line} disabled={saving}
              placeholder={drafting ? `Drafting from ${name}'s tools…` : undefined} aria-busy={drafting}
              aria-invalid={bad !== null} aria-describedby={bad !== null ? 'connected-about-problem' : 'connected-about-hint'}
              onChange={e => { typed.current = true; setLine(e.target.value); setFailed(null) }} />
          </div>
          {bad !== null
            ? <p id="connected-about-problem" role="alert" className="mt-1.5 text-sm text-destructive-text">{bad}</p>
            : <p id="connected-about-hint" className="mt-1.5 flex items-start gap-1.5 text-sm text-pretty text-muted-foreground">
                {fromDraft && <Icon name="spark" size={13} className="mt-1 flex-none text-brand" />}
                <span>{fromDraft ? `Drafted from ${name}'s tools. ` : ''}Your Inhouse agent reads this to pick the right tool.</span>
              </p>}
          {failed !== null && <p role="alert" className="mt-1.5 text-sm text-pretty text-destructive-text">{failed}</p>}
        </div>
      )}
      <Button variant="link" className="mt-3.5 px-0" onClick={onReview}>Review each tool</Button>
      <div className="mt-5 flex flex-wrap gap-2.5 *:flex-1">
        <Button variant="outline" size="lg" onClick={onTry}>Try it in a task</Button>
        <Button size="lg" disabled={saving || bad !== null} onClick={done}><BusyLabel busy={saving} idle="Done" doing="Saving" /></Button>
      </div>
    </div>
  )
}
