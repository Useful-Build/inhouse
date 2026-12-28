// The one page every connector has: a tool connected by address (McpToolPage.tsx) and one we build in (BuiltInPage.tsx) both
// fill it, so they read the same. A header with what can be done, one notice at a time, then Overview (questions to try,
// what the agent may do, the connection's facts) and Permissions. A part nobody fills is left out. It draws and never
// reads or saves: what a button does is the source's.
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { useUi } from '../../../state/store'
import { Button, Icon, IconButton, PluginPage, PageHeader, PageTabs, TabPanel } from '../../../ui'
import { DetailColumns, DetailFacts, DetailSection, PANEL, RailIcon, RailList, RailRow, TryAsking } from '../../../ui/detail'
import type { DetailFact } from '../../../ui/detail'
import { PluginBack } from '../../view-header'
import { LevelLegend } from './ActionRows'
import { BusyLabel } from './BusyLabel'
import { LEVEL_TONE } from './levels'
import type { CanLine } from './levels'
import type { UsedBy } from './skills-using'
import type { Notice, ToolTab } from './view'

export const Back = () => <PluginBack to="apps" />

/** A small action under a fact's value. `label`: its name when the words alone don't say what it changes. */
export function FactLink({ label, disabled, onClick, children }: { label?: string; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return <Button variant="link" size="sm" className="h-auto p-0 text-sm font-normal text-brand underline-offset-3 hover:text-brand-text" aria-label={label} disabled={disabled} onClick={onClick}>{children}</Button>
}

export interface PageNotice extends Notice {
  /** Test hooks: a working connector's notice, or one still being set up. */
  hooks: Record<`data-${string}`, string | true>
  onAct?: () => void
  /** The button's words while what it started is on its way. */
  doing?: string | undefined
  disabled?: boolean
  /** One more line under it. */
  hint?: ReactNode
}

function NoticeBar({ notice: n }: { notice: PageNotice }) {
  const calm = n.icon === 'pause_circle'
  return (
    <section {...n.hooks} aria-label="What needs doing" className={cn('mt-6.5 flex flex-wrap items-center gap-3.5 rounded-2xl py-3.5 pr-3.5 pl-4.5', calm ? 'bg-fill' : 'bg-warning-tint')}>
      <div className="flex min-w-0 grow basis-80 items-center gap-3.5">
        <Icon name={n.icon} size={20} className={cn('flex-none', calm ? 'text-foreground-3' : 'text-warning-text')} />
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-medium text-pretty">{n.title}</h2>
          <p className="text-sm text-pretty text-foreground-3">{n.text}{n.who !== null && <> <span data-notice-who>{n.who}</span></>}{n.hint !== undefined && <> {n.hint}</>}</p>
        </div>
      </div>
      {n.action !== null && n.onAct !== undefined && (
        <Button variant="outline" className="flex-none" {...(n.ask === 'resume' ? { 'data-pause-toggle': true } : {})} disabled={n.disabled === true || n.doing !== undefined} onClick={n.onAct}>
          <BusyLabel busy={n.doing !== undefined} idle={n.action} doing={n.doing ?? ''} />
        </Button>
      )}
    </section>
  )
}

function CanCard({ lines }: { lines: readonly CanLine[] }) {
  return (
    <ul data-can className={cn(PANEL, 'm-0 list-none px-5 py-1')}>
      {lines.map(l => (
        <li key={l.key} data-can-line={l.key} className="flex items-start gap-3.5 border-t border-border py-4 first:border-t-0">
          <Icon name={l.icon} size={20} className={cn('mt-px flex-none', l.key === 'none' ? 'text-muted-foreground' : LEVEL_TONE[l.key])} />
          <div className="min-w-0 flex-1">
            <h3 className="text-md font-medium">{l.title}</h3>
            <div className="mt-px text-base text-pretty text-muted-foreground">{l.text}</div>
          </div>
          {l.count !== null && <span className="flex-none text-base text-muted-foreground tabular-nums">{l.count}</span>}
        </li>
      ))}
    </ul>
  )
}

export interface ConnectorPageProps {
  /** The page's own test hook. */
  hooks?: Record<`data-${string}`, string>
  name: string
  mark: ReactNode
  /** The line on what it's for, or the way to write one. */
  about: ReactNode
  /** An admin's pencil. */
  onEdit?: (() => void) | undefined
  actions: ReactNode
  notice: PageNotice | null
  /** Something the page couldn't read, with its Retry. */
  problem?: ReactNode
  tab: ToolTab
  onTab: (t: ToolTab) => void
  questions: readonly string[]
  onAsk: (question: string) => void
  /** What the agent may do here: its lines, or what shows while they're read (or couldn't be). */
  can: readonly CanLine[]
  waiting?: ReactNode
  facts: readonly DetailFact[]
  /** A line under the facts: where the data stays. */
  note?: ReactNode
  /** The skills that name this tool. */
  skills: UsedBy
  /** An admin's Remove, at the end of the connection. */
  remove?: { busy: boolean; disabled: boolean; onClick: () => void } | undefined
  /** The Permissions tab: how many actions (once read, and only while Inhouse can use them), the tab, whether this person sets levels, who does when not, and what Ask first means here when it isn't the usual. */
  permissions?: { count: number | undefined; body: ReactNode; edits: boolean; ask: string | null; asksFirst?: string } | undefined
}

export function ConnectorPage(p: ConnectorPageProps) {
  const go = useUi(s => s.go)
  const openSkill = useUi(s => s.openSkill)
  const root = useRef<HTMLDivElement>(null)
  // A link on Overview that opens Permissions goes away with Overview: focus lands on the tab it opened, not on nothing.
  const from = useRef(p.tab)
  useEffect(() => {
    if (from.current === p.tab) return
    from.current = p.tab
    if (document.activeElement === null || document.activeElement === document.body) root.current?.querySelector<HTMLElement>('[role="tab"][data-state="active"]')?.focus()
  }, [p.tab])

  // The page rises in when it opens; a tab picked after that only fades in. It's set inside the panel, never on it: Radix
  // takes a changed animation on a panel that is closing for its exit, and keeps it on screen above the next one until it ends.
  const [shown, setShown] = useState({ tab: p.tab, picked: false })
  if (shown.tab !== p.tab) setShown({ tab: p.tab, picked: true })
  const motion = shown.picked ? 'animate-plugin-fade' : 'animate-plugin-rise'

  const rail = (
    <>
      <DetailSection title="Connection" gap="facts">
        <DetailFacts facts={p.facts} />
        {p.note !== undefined && <p data-connection-note className="mt-2.5 text-sm leading-prose text-pretty text-muted-foreground">{p.note}</p>}
      </DetailSection>
      {p.skills.shown.length > 0 && (
        <DetailSection title="Skills that use it" gap="rows">
          <RailList>
            {p.skills.shown.map(s => <li key={s.key}><RailRow mark={<RailIcon name={s.icon} />} onClick={() => openSkill(s.key)}>{s.name}</RailRow></li>)}
            {p.skills.more > 0 && <li><RailRow label={`${p.skills.more} more skills`} onClick={() => go('skills')}>{p.skills.more} more</RailRow></li>}
          </RailList>
        </DetailSection>
      )}
      {p.remove !== undefined && (
        <div className="border-t border-border pt-3">
          {/* Rare and for good: set apart at the end, and only the question's button is the filled red one. */}
          <RailRow danger hooks={{ 'data-remove-tool': true }} mark={!p.remove.busy && <Icon name="delete" size={18} />} disabled={p.remove.disabled} onClick={p.remove.onClick}>
            <BusyLabel busy={p.remove.busy} idle={`Remove ${p.name}`} doing="Removing" />
          </RailRow>
        </div>
      )}
    </>
  )
  const openPermissions = p.permissions !== undefined && p.permissions.edits ? () => p.onTab('permissions') : undefined
  const main = p.questions.length > 0 || p.can.length > 0 || p.waiting !== undefined
  const overview = !main
    ? <div className="mt-6.5 flex max-w-120 animate-plugin-rise flex-col gap-7">{rail}</div>
    : (
      <DetailColumns className="mt-6.5" railLabel="About this connector" rail={rail}>
        <TryAsking questions={p.questions} onAsk={p.onAsk} />
        {(p.can.length > 0 || p.waiting !== undefined) && (
          <DetailSection title="What Inhouse can do here" action={openPermissions !== undefined && p.can.length > 0 && (
            <Button variant="ghost" aria-label="Change what Inhouse can do here" className="-my-1 -mr-1.5 gap-1.75 pr-1.5! pl-2.5! font-normal text-muted-foreground" onClick={openPermissions}>Change<Icon name="chevron_right" size={18} /></Button>
          )}>
            {p.waiting ?? <CanCard lines={p.can} />}
          </DetailSection>
        )}
      </DetailColumns>
    )

  return (
    <PluginPage ref={root} {...p.hooks}>
      <Back />
      <PageHeader size="plugin" className="mt-8" title={p.name} description={p.about} leading={p.mark}
        tag={p.onEdit !== undefined && <IconButton icon="edit" label="Edit name and what it's for" tip="Edit" size={18} className="text-muted-foreground hover:bg-fill hover:text-foreground" onClick={p.onEdit} />}
        actions={p.actions} />
      {/* Before the notice: its Retry is for what the page itself is missing. */}
      {p.problem}
      {p.notice !== null && <NoticeBar notice={p.notice} />}
      {p.permissions === undefined ? overview : (
        <PageTabs value={p.tab} onChange={p.onTab} label={p.name} className="mt-7"
          tabs={[['overview', 'Overview'], ['permissions', 'Permissions', p.permissions.count]]}>
          <TabPanel value="overview"><div className={motion}>{overview}</div></TabPanel>
          <TabPanel value="permissions">
            <DetailColumns main="gap-8.5" className={cn('mt-6.5', motion)} railLabel="Permission levels" rail={<LevelLegend ask={p.permissions.ask} asksFirst={p.permissions.asksFirst} />}>{p.permissions.body}</DetailColumns>
          </TabPanel>
        </PageTabs>
      )}
    </PluginPage>
  )
}
