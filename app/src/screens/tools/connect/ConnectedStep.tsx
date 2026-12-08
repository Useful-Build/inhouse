// Step 4: connected. The connection check has passed: with the login the tool lists, without it it's refused.
import { display } from '../../../state/display'
import { fmtTime } from '../../../lib/format'
import { Button } from '../../../ui'
import { LONG_LABEL } from '../long-label'
import { connectedLine, type ModeCounts } from './flow'

export function ConnectedStep({ name, counts, atMs, by, onOpen, onBack, onAnother }: {
  name: string; counts: ModeCounts; atMs: number | null; by: string | null; onOpen: () => void; onBack: () => void; onAnother: () => void
}) {
  return (
    <div data-connected>
      <p className="mt-1 text-sm text-pretty text-foreground-3">{connectedLine(name, counts)}</p>
      <dl className="m-0 mt-3.5">
        <div className="flex gap-4 border-t border-b border-divider py-2.5 text-sm"><dt className="w-28 flex-none text-muted-foreground">Reads</dt><dd className="m-0">{counts.read} {counts.read === 1 ? 'tool' : 'tools'}</dd></div>
        {atMs !== null && (
          <div className="flex gap-4 border-b border-divider py-2.5 text-sm"><dt className="w-28 flex-none text-muted-foreground">Connected</dt><dd className="m-0">{`Today at ${fmtTime(atMs, display())}${by ? ` by ${by}` : ''}`}</dd></div>
        )}
      </dl>
      <div className="mt-3.5 flex flex-wrap gap-2.5">
        <Button size="lg" className={LONG_LABEL} onClick={onOpen}>Open {name}</Button>
        <Button variant="outline" size="lg" onClick={onBack}>Back to Tools</Button>
        <Button variant="ghost" size="lg" onClick={onAnother}>Connect another tool</Button>
      </div>
    </div>
  )
}
