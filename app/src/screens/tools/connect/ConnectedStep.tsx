// Connected: the check, what the agent can use now and how each kind of tool is set, from the counts the confirm left,
// and a line when this connect trusted the tool with the other tools' data.
// The full levels stay on the tool page (Review each tool); Try it in a task opens a new task about the tool.
import type { RefObject } from 'react'
import { Button } from '../../../ui'
import { Head, IconMark, SoftBox } from './ConnectDialog'
import { usableLine, type ModeCounts } from './flow'

export function ConnectedStep({ heading, name, counts, trusted, personal, onReview, onTry, onDone }: {
  heading?: RefObject<HTMLHeadingElement | null>; name: string; counts: ModeCounts; trusted: boolean; personal: boolean
  onReview: () => void; onTry: () => void; onDone: () => void
}) {
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
  // A row only for a kind of tool the connection has.
  const rows = [
    { key: 'read', n: counts.read, icon: 'visibility', text: plural(counts.read, 'tool reads', 'tools read'), end: 'Allowed' },
    { key: 'ask', n: counts.ask, icon: 'edit', text: plural(counts.ask, 'tool makes changes', 'tools make changes'), end: 'Ask each time' },
    { key: 'write', n: counts.write, icon: 'bolt', text: plural(counts.write, 'tool makes changes', 'tools make changes'), end: 'Always allowed' },
    { key: 'off', n: counts.off, icon: 'block', text: plural(counts.off, 'tool is blocked', 'tools are blocked'), end: 'Blocked' },
  ].filter(r => r.n > 0).map(({ key, icon, text, end }) => ({ key, icon, end, text: <span className="font-strong text-foreground">{text}</span> }))
  return (
    <div data-connected>
      <Head heading={heading} mark={<IconMark icon="check" tone="done" />} title={`${name} is connected`} sub={usableLine(name, counts, personal)} />
      <SoftBox rows={rows} />
      {trusted && <p data-connected-trust className="mt-3.5 text-sm text-pretty text-muted-foreground">{name} is trusted with your other tools' data. Change it on the tool page.</p>}
      <Button variant="link" className="mt-3.5 px-0" onClick={onReview}>Review each tool</Button>
      <div className="mt-5 flex flex-wrap gap-2.5 *:flex-1">
        <Button variant="outline" size="lg" onClick={onTry}>Try it in a task</Button>
        <Button size="lg" onClick={onDone}>Done</Button>
      </div>
    </div>
  )
}
