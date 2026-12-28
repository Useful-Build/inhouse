// The header of a sidebar item that holds more than one page: Plugins (Connectors, Skills, Memory). Its switch sits above
// the open page's own title. Each page keeps its own address, so a link or a notice still opens the one it names.
import { useEffect, useRef } from 'react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { intent } from '@/lib/intent'
import { Button, Icon, PageHeader, Segmented } from '../ui'
import { preloadPage } from '../shell/page-chunks'
import { useUi } from '../state/store'
import type { Page } from '../state/store'
import { useOpenedFrom } from './plugin-trail'

/** The pages behind Plugins, in order, each with the line under its title. One more page is one more line here. */
const PLUGINS = [
  { page: 'apps', label: 'Connectors', about: 'The tools your Inhouse agent reads and works in' },
  { page: 'skills', label: 'Skills', about: 'Jobs your Inhouse agent knows how to do your way' },
  { page: 'memory', label: 'Memory', about: 'What your Inhouse agent keeps in mind in every task' },
] as const satisfies readonly { page: Page; label: string; about: string }[]
type PluginsPage = (typeof PLUGINS)[number]['page']

// The page a switch was just used to open: its own switch takes the focus the old page's one had, so the arrow keys
// keep working. Any other way in leaves focus to the app (RouteFocus, App.tsx).
let switchedTo: Page | null = null

/** `actions`: the page's search and its button, beside the title. */
export function PluginsHeader({ view, actions }: { view: PluginsPage; actions?: ReactNode }) {
  const go = useUi(s => s.go)
  const phone = useUi(s => s.phone)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (switchedTo === view) box.current?.querySelector<HTMLElement>('[role=radio][aria-checked=true]')?.focus({ preventScroll: true })
    switchedTo = null
  }, [view])
  const open = PLUGINS.find(p => p.page === view)!
  const ahead = () => { for (const { page } of PLUGINS) if (page !== view) preloadPage(page) }
  return (
    <>
      <div ref={box} className="flex min-h-9" {...intent(ahead)}>
        <Segmented variant="pills" label="Show plugins" value={view} options={PLUGINS.map((p): [PluginsPage, string] => [p.page, p.label])}
          onChange={p => { switchedTo = p; go(p) }} className={cn(phone && '*:min-h-11')} />
      </div>
      <PageHeader size="plugin" className="mt-11" title={open.label} description={open.about} actions={actions} />
    </>
  )
}

/** The way back from a connector's or a skill's own page, to the one it was opened from or to its list: it sits where the lists have their switch. */
export function PluginBack({ to }: { to: 'apps' | 'skills' }) {
  const go = useUi(s => s.go)
  const from = useOpenedFrom()
  return (
    <div className="flex h-9 items-center">
      <Button variant="ghost" onClick={from === null ? () => go(to) : from.open} className="-ml-2.5 max-w-full min-w-0 gap-1.75 pr-3! pl-2! text-base font-normal text-muted-foreground hover:bg-fill">
        <Icon name="arrow_back" size={18} /><span className="truncate">{from?.name ?? PLUGINS.find(p => p.page === to)!.label}</span>
      </Button>
    </div>
  )
}
