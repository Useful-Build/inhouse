// Connected: the check, what the agent can use now and how each kind of tool is set, from the counts the confirm left.
// The full levels stay on the tool page (Review each tool); Try it in a task opens a new task about the tool.
// A tool made to receive store data offers trust here, ticked: whichever button the Admin leaves by saves it first (the
// controller's `trust`), and closing the dialog leaves the tool untrusted.
import type { RefObject } from 'react'
import { Checkbox } from '@/components/ui/checkbox'
import { Button } from '../../../ui'
import { trustOfferWords } from '../page/view'
import { Head, IconMark, SoftBox } from './ConnectDialog'
import { usableLine, type ModeCounts } from './flow'

/**
 * The trust offer's state: ticked or not, a save on its way, why the last one didn't save, and `landed` when a save that
 * seemed to fail is found saved on reading the tool again.
 */
export type TrustOffer = { on: boolean; onChange: (on: boolean) => void; saving: boolean; error: string | null; landed: boolean }

export function ConnectedStep({ heading, name, counts, personal, trust, onReview, onTry, onDone }: {
  heading?: RefObject<HTMLHeadingElement | null>; name: string; counts: ModeCounts; personal: boolean
  /** Offered only for a tool made to receive store data, right after its first connect, while it isn't trusted. */
  trust: TrustOffer | null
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
  return (
    <div data-connected>
      <Head heading={heading} mark={<IconMark icon="check" tone="done" />} title={`${name} is connected`} sub={usableLine(name, counts, personal)} />
      <SoftBox rows={rows} />
      {trust !== null && <TrustRow name={name} trust={trust} />}
      <Button variant="link" className="mt-3.5 px-0" disabled={trust?.saving} onClick={onReview}>Review each tool</Button>
      <div className="mt-5 flex flex-wrap gap-2.5 *:flex-1">
        <Button variant="outline" size="lg" disabled={trust?.saving} onClick={onTry}>Try it in a task</Button>
        <Button size="lg" disabled={trust?.saving} onClick={onDone}>Done</Button>
      </div>
    </div>
  )
}

function TrustRow({ name, trust }: { name: string; trust: TrustOffer }) {
  const words = trustOfferWords(name)
  return (
    <>
      <label data-connect-trust={trust.on ? 'on' : 'off'} className="mt-4 flex cursor-pointer items-start gap-3 rounded-xl border border-border px-3.5 py-3">
        <Checkbox checked={trust.on} disabled={trust.saving || trust.landed} onCheckedChange={v => trust.onChange(v === true)} className="mt-0.5" />
        <span className="min-w-0 flex-1">
          <span className="block text-base font-strong text-foreground">{words.label}</span>
          <span className="mt-0.5 block text-sm text-pretty text-muted-foreground">{words.text}</span>
        </span>
      </label>
      {trust.landed && <p role="status" data-connect-trust-saved className="mt-2 text-sm text-pretty text-muted-foreground">{name} is trusted with your other tools' data.</p>}
      {trust.error !== null && <p role="alert" data-connect-trust-error className="mt-2 text-sm text-pretty text-destructive-text">{trust.error}</p>}
    </>
  )
}
