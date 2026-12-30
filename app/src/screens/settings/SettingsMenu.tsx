// Settings' own menu: whose settings each part holds, its pages, and a search that lists the settings it finds.
import { Fragment } from 'react'
import type { KeyboardEvent } from 'react'
import { cn } from '@/lib/utils'
import { userName } from '../../state/derive'
import { useCtx } from '../../state/store'
import { Avatar, NavItem, PageHeader } from '../../ui'
import { SearchBox } from '../../ui/fields'
import type { Page } from './content'
import type { SettingsPage, SettingsSection } from './menu'

/** The most settings one page lists under a search. */
const HITS_MAX = 3

/** The settings each page has for these words, by page id: none for a page that matches by its own name. */
export function searchSettings(menu: readonly SettingsSection[], needle: string, pageOf: (tab: string) => Page): Map<string, string[]> {
  const hits = new Map<string, string[]>()
  for (const { id, label } of menu.flatMap(s => s.pages)) {
    const page = pageOf(id)
    const rows = page.sections.flatMap(s => [...(s.action ? [s.action] : []), ...s.rows])
      // A line of the change history is no setting.
      .filter(r => r.who === undefined && `${r.title} ${r.also ?? ''} ${r.desc} ${r.keywords ?? ''}`.toLowerCase().includes(needle)).map(r => r.title)
    const own = `${label} ${page.title} ${page.lead ?? ''} ${page.keywords ?? ''} ${page.sections.map(s => s.label).join(' ')}`.toLowerCase().includes(needle)
    if (own || rows.length > 0) hits.set(id, [...new Set(rows)].slice(0, HITS_MAX))
  }
  return hits
}

/** Whose settings these are: the person, or the brand by its first letter. */
function Owner({ id, section, brand }: { id: string; section: SettingsSection; brand: string }) {
  const ctx = useCtx()
  const you = section.id === 'you'
  return (
    <div className="flex items-center gap-2.5 px-1.75 pt-3.5 pb-2">
      {you
        ? <Avatar who={ctx.data.meta.currentUser.id} size={26} />
        : <span aria-hidden="true" className="flex size-6.5 flex-none items-center justify-center rounded-md bg-primary text-sm font-semibold text-primary-foreground">{[...brand.trim()][0]?.toUpperCase()}</span>}
      <div id={id} className="min-w-0 leading-tight">
        <span className="ellipsis block text-sm font-strong">{you ? userName(ctx) : brand}</span>{' '}
        <span className="block text-xs whitespace-nowrap text-muted-foreground">{section.label}</span>
      </div>
    </div>
  )
}

export function SettingsMenu({ menu, brand, tab, phone, query, setQuery, found, onPick }: {
  menu: readonly SettingsSection[]; brand: string; tab: string; phone: boolean
  query: string; setQuery: (q: string) => void
  /** What the search found, by page; null while nothing is searched for. */
  found: ReadonlyMap<string, string[]> | null
  /** Opens a page, at one of its settings when a search found it. */
  onPick: (tab: string, setting?: string) => void
}) {
  // From the search box: Down goes into the rows, Enter opens the best match. Not while an input method is composing, whose keys these are.
  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      e.currentTarget.closest('nav')?.querySelector<HTMLElement>('[data-nav-row]')?.focus()
    } else if (e.key === 'Enter' && found) {
      // What is called what they typed comes before what only mentions it.
      const named = (words: string) => words.toLowerCase().includes(query.trim().toLowerCase())
      const pages = menu.flatMap(s => s.pages).filter(p => found.has(p.id))
      const hit = (p: SettingsPage) => found.get(p.id)!.find(named)
      const best = pages.find(p => named(p.label) || hit(p) !== undefined) ?? pages[0]
      if (best) onPick(best.id, named(best.label) ? undefined : hit(best) ?? found.get(best.id)![0])
    }
  }
  const item = ({ id, icon, label }: SettingsPage) => (
    <NavItem key={id} data-nav-row icon={icon} label={label} size={phone ? 'tap' : 'fit'} className={cn(!phone && 'min-h-8.5 text-base')} active={tab === id && !phone} onClick={() => onPick(id)} />
  )
  return (
    <nav aria-label="Settings" className={cn('box-border flex flex-none flex-col', phone ? 'w-full px-(--app-pad-x) pt-3.5 pb-14' : 'min-h-0 w-settings-nav pt-0.75')}>
      {phone ? <PageHeader title="Settings" className="mb-4" /> : <div aria-hidden="true" className="h-9 flex-none px-5.5 text-lg leading-9 font-semibold tracking-section">Settings</div>}
      <div className={cn('flex flex-none', !phone && 'px-3 pt-2.5 pb-1.5')}>
        <SearchBox value={query} onChange={setQuery} placeholder="Search settings" label="Search settings" size={phone ? 'default' : 'sm'} onKeyDown={onSearchKey} />
      </div>
      <div className={cn(!phone && 'min-h-0 flex-1 overflow-y-auto px-3 pb-4')}>
        {found ? (
          <div className="flex flex-col gap-0.5 pt-1.5">
            {menu.flatMap(s => s.pages).filter(p => found.has(p.id)).map(p => (
              <Fragment key={p.id}>
                {item(p)}
                {found.get(p.id)!.map(title => <Hit key={title} title={title} needle={query.trim()} phone={phone} onClick={() => onPick(p.id, title)} />)}
              </Fragment>
            ))}
            {/* The search field's own Clear button takes it back to the full menu. */}
            {found.size === 0 && <p role="status" className="mx-2.5 mt-4 text-sm text-muted-foreground">No settings match "{query.trim()}".</p>}
          </div>
        ) : menu.map((s, i) => (
          <div key={s.id} role="group" aria-labelledby={`settings-of-${s.id}`} className={cn('flex flex-col gap-px', i > 0 && 'mt-2.5 border-t border-border pt-1')}>
            <Owner id={`settings-of-${s.id}`} section={s} brand={brand} />
            {s.pages.map(p => <Fragment key={p.id}>{p.gap && <div aria-hidden="true" className="h-2.25" />}{item(p)}</Fragment>)}
          </div>
        ))}
      </div>
    </nav>
  )
}

/** One setting a search found, under its page: the words that matched stand out. */
function Hit({ title, needle, phone, onClick }: { title: string; needle: string; phone: boolean; onClick: () => void }) {
  const at = title.toLowerCase().indexOf(needle.toLowerCase())
  return (
    <button type="button" data-nav-row data-setting-hit onClick={onClick} className={cn('block w-full cursor-pointer rounded-md pr-2.5 pl-10 text-left text-sm text-foreground-3 transition-colors hover:bg-accent hover:text-foreground', phone ? 'min-h-11 py-2' : 'py-1')}>
      {at < 0 ? title : <>{title.slice(0, at)}<span className="font-semibold text-foreground">{title.slice(at, at + needle.length)}</span>{title.slice(at + needle.length)}</>}
    </button>
  )
}
