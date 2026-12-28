// The header of a sidebar item that holds more than one page: Plugins (Tools, Skills, Memory). Its switch moves between them. Each keeps its own address, so a link or a notice still opens the one it names.
import { useEffect, useRef } from 'react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { intent } from '@/lib/intent'
import { PageHeader, Segmented } from '../ui'
import { preloadPage } from '../shell/page-chunks'
import { useUi } from '../state/store'
import type { Page } from '../state/store'

// The page a switch was just used to open: its own switch takes the focus the old page's one had, so the arrow keys
// keep working. Any other way in leaves focus to the app (RouteFocus, App.tsx).
let switchedTo: Page | null = null

function ViewHeader<P extends Page>({ title, view, views, label, description, className }: {
  title: string; view: P; views: [P, ReactNode][]; label: string; description?: string; className?: string
}) {
  const go = useUi(s => s.go)
  const phone = useUi(s => s.phone)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (switchedTo === view) box.current?.querySelector<HTMLElement>('[role=radio][aria-checked=true]')?.focus({ preventScroll: true })
    switchedTo = null
  }, [view])
  const ahead = () => { for (const [p] of views) if (p !== view) preloadPage(p) }
  return (
    <div className={className}>
      {/* The description sits under the row, not in it, so the switch holds its place however long the line is. */}
      <PageHeader title={title} actions={(
        <div ref={box} {...intent(ahead)}>
          <Segmented label={label} value={view} options={views} onChange={p => { switchedTo = p; go(p) }} className={cn(phone && '*:min-h-11')} />
        </div>
      )} />
      {description && <p className="mt-2 text-md text-pretty text-foreground-3">{description}</p>}
    </div>
  )
}

type View = 'apps' | 'skills' | 'memory'
const PLUGINS: [View, string][] = [['apps', 'Tools'], ['skills', 'Skills'], ['memory', 'Memory']]
const ABOUT = {
  apps: 'Every tool you use is included, and we connect them one at a time.',
  skills: 'Instructions that teach your Inhouse agent a job. Make your own in a task, or use the built-in ones from Inhouse.',
  memory: 'What your Inhouse agent keeps in mind in every task.',
}

export function PluginsHeader({ view }: { view: View }) {
  return <ViewHeader title="Plugins" label="Show plugins" view={view} views={PLUGINS} description={ABOUT[view]} />
}
