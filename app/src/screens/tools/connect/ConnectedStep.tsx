// Connected: the check, what the agent can use now and how each kind of tool is set, from the counts the confirm left.
// The full levels stay on the tool page (Review each tool); Try it in a task opens a new task about the tool.
import type { RefObject } from 'react'
import { Button } from '../../../ui'
import { Head, IconMark, SoftBox } from './ConnectDialog'
import { usableLine, type ModeCounts } from './flow'

export function ConnectedStep({ heading, name, counts, personal, onReview, onTry, onDone }: {
  heading?: RefObject<HTMLHeadingElement | null>; name: string; counts: ModeCounts; personal: boolean
  onReview: () => void; onTry: () => void; onDone: () => void
}) {
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
  const rows = [
    { key: 'read', icon: 'visibility', text: <span className="font-strong text-foreground">{counts.read} read</span>, end: 'Allowed' },
    { key: 'ask', icon: 'edit', text: <span className="font-strong text-foreground">{plural(counts.ask, 'makes changes', 'make changes')}</span>, end: 'Ask each time' },
    ...(counts.write > 0 ? [{ key: 'write', icon: 'bolt', text: <span className="font-strong text-foreground">{plural(counts.write, 'makes changes', 'make changes')}</span>, end: 'Always allowed' }] : []),
    ...(counts.off > 0 ? [{ key: 'off', icon: 'block', text: <span className="font-strong text-foreground">{counts.off} blocked</span>, end: 'Blocked' }] : []),
  ]
  return (
    <div data-connected>
      <Head heading={heading} mark={<IconMark icon="check" tone="done" />} title={`${name} is connected`} sub={usableLine(name, counts, personal)} />
      <SoftBox rows={rows} />
      <Button variant="link" className="mt-3.5 px-0" onClick={onReview}>Review each tool</Button>
      <div className="mt-5 flex flex-wrap gap-2.5 *:flex-1">
        <Button variant="outline" size="lg" onClick={onTry}>Try it in a task</Button>
        <Button size="lg" onClick={onDone}>Done</Button>
      </div>
    </div>
  )
}
