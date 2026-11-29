// Step 4: connected (Stage 1 M4-U1, mockup 7). The connection check has passed: with the login the tool lists, without it it's refused.
import { display } from '../../../state/display'
import { fmtTime } from '../../../lib/format'
import { Button } from '../../../ui'
import { LONG_LABEL } from '../long-label'

export function ConnectedStep({ name, reads, writes, atMs, by, onOpen, onBack, onAnother }: {
  name: string; reads: number; writes: number; atMs: number | null; by: string | null; onOpen: () => void; onBack: () => void; onAnother: () => void
}) {
  const line = reads > 0
    ? `Your Inhouse agent can read ${name} now.${writes > 0 ? ` Its ${writes} ${writes === 1 ? 'write' : 'writes'} will ask an admin each time.` : ''}`
    : `Your Inhouse agent can't read anything in ${name} yet.${writes > 0 ? ` Its ${writes} ${writes === 1 ? 'write' : 'writes'} will ask an admin each time.` : ''}`
  return (
    <div data-connected>
      <p className="mt-1 text-sm text-pretty text-foreground-3">{line}</p>
      <dl className="m-0 mt-3.5">
        <div className="flex gap-4 border-t border-b border-divider py-2.5 text-sm"><dt className="w-28 flex-none text-muted-foreground">Reads</dt><dd className="m-0">{reads} {reads === 1 ? 'tool' : 'tools'}</dd></div>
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
