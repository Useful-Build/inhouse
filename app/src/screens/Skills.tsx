// Skills: the list, and each skill's own page (#/skills/<name>).
import { agent, demo } from '../agent'
import { keepUnitsTogether } from '../agent/clock'
import { listNames, stageLocked, whenOf } from '../state/derive'
import { display, nowOf } from '../state/display'
import { fmtDay, fmtDayWord, fmtTime } from '../lib/format'
import { skillBySlug, skillSlugs, useCtx, useUi } from '../state/store'
import type { SkillTab } from '../state/store'
import type { BrandSkillVisibility, SkillDef } from '../agent'
import { LOGO_KEYS } from '../../shared/logo-keys'
import { ENGINE_SKILL_LINE } from '../../shared/protocol/skill-page'
import type { ReactNode } from 'react'
import { useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { Button, Icon, IconButton, IconTile, LogoTile, MenuItem, Page, PageHeader, Segmented, Switch } from '../ui'
import { AddButton, Count, NothingHere, PluginCard, PluginSection, SEARCH } from './plugin-card'
import { PluginsHeader } from './view-header'
import { Confirm, SearchBox, TAP } from '../ui/fields'
import { Disclosures } from '../ui/disclosures'
import { LoadError } from '../ui/retry'
import { GiveQuestion } from './settings/GiveQuestion'
import { useSkillRead } from './skill-read'
import { sharingHelp, sharingLabel, sharingOf, shareQuestion } from './skill-sharing'
import { rememberTrigger, triggerTogglesMenu } from '../ui/dialogs'
import { Markdown } from './chat/markdown'
import { ListGate } from '../ui/list-state'
import { gateOf } from './list-gate'

const SHOW: Record<SkillTab, string> = { all: 'All', mine: 'By your team', team: 'Built in' }
const SHOWS = Object.keys(SHOW) as SkillTab[]
/** What a new chat starts with to make a skill: the agent's Skill Creator takes it from there. */
export const CREATE_SKILL_PROMPT = 'Create a skill that '
/** What a brand skill's "Edit in a task" starts with. */
export const editSkillPrompt = (name: string) => `Change the "${name}" skill: `
/** Who made a brand skill, as its page says it ("Made by Sam Mercer"). */
export const madeBy = (s: SkillDef) => `Made by ${s.by.replace(/, in a task$/, '')}`
/** Where a skill's on switch is saved in `AgentState.toggles`. Missing means on. */
const skillKey = (name: string) => `s:${name}`

/** Who uses a brand skill, beside its name, when that isn't the whole team: "Only you" or "Only Priya". */
function SharingTag({ s }: { s: SkillDef }) {
  const sharing = sharingOf(s)
  if (sharing === undefined || sharing === 'team') return null
  return (
    <span data-sharing-tag={sharing} className="inline-flex flex-none items-center gap-1 text-xs whitespace-nowrap text-muted-foreground">
      <Icon name="lock" size={13} />{sharingLabel(s)}
    </span>
  )
}

const HAS_LOGO: ReadonlySet<string> = new Set(LOGO_KEYS)
/** The marks a card shows; the skill's page names every tool. */
const LOGOS_MAX = 5

/** The tools a skill reads, as a stack of their marks. One with no mark of its own is left to the skill's page. */
function SkillTools({ keys, nameOf }: { keys: readonly string[]; nameOf: (k: string) => string }) {
  const shown = keys.filter(k => HAS_LOGO.has(k)).slice(0, LOGOS_MAX)
  if (shown.length === 0) return null
  return (
    <span className="flex flex-none items-center -space-x-1.5">
      <span className="sr-only">Uses {listNames(shown.map(nameOf))}</span>
      {shown.map(k => <LogoTile key={k} k={k} size="stack" round />)}
    </span>
  )
}

export function Skills() {
  const ctx = useCtx()
  const { S, agent: st, data } = ctx
  const gate = gateOf(data, 'skills')
  const tab = useUi(s => s.skillTab)
  const patch = useUi(s => s.patch)
  const newChat = useUi(s => s.newChat)
  const openSkill = useUi(s => s.openSkill)
  const phone = useUi(s => s.phone)

  /** Name plus how many times it came before in the same list: unique, and steady while nothing is added in front. */
  const keyer = () => { const seen = new Map<string, number>(); return (name: string) => { const n = seen.get(name) ?? 0; seen.set(name, n + 1); return `${name}|${n}` } }
  const listKey = keyer()
  const suggestKey = keyer()
  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()
  const hit = (name: string, desc: string) => !needle || `${name} ${desc}`.toLowerCase().includes(needle)
  const slugs = skillSlugs(data, st)
  const every = st.skillsExtra.concat(data.skills)
  const of: Record<SkillTab, SkillDef[]> = { all: every, mine: every.filter(s => s.mine), team: every.filter(s => !s.mine) }
  const sections = (['mine', 'team'] as const).filter(k => tab === 'all' || tab === k)
    .map(k => ({ title: SHOW[k], skills: of[k].filter(s => hit(s.n, s.d)) })).filter(g => g.skills.length > 0)
  const suggestions = tab === 'all' ? data.skillSuggestions.filter(s => hit(s.n, s.d)) : []
  const toolName = (k: string) => data.tools.details[k]?.name ?? data.tools.catalog.find(c => c.k === k)?.name ?? k
  // The agent's Skill Creator makes it with the person in a new task, and saves it for them.
  const create = (variant: 'primary' | 'outline') => (
    <Button size="lg" variant={variant} onClick={() => newChat(CREATE_SKILL_PROMPT)}><Icon name="add" size={18} />Create in a task</Button>
  )
  const card = (s: SkillDef) => {
    const locked = stageLocked(ctx, s.need)
    const off = !!demo && !locked && st.toggles[skillKey(s.n)] === false
    return (
      <PluginCard key={listKey(s.n)} locked={locked} name={s.n} hooks={{ 'data-skill-open': true }} onOpen={() => openSkill(slugs.get(s)!)}
        tile={<IconTile icon={s.icon} iconSize={22} size="xl" tone={locked ? 'locked' : s.need === 2 && S === 2 ? 'brand' : 'outline'} />}
        tag={<>{off && <Badge variant="muted">Off</Badge>}<SharingTag s={s} /></>}
        line={keepUnitsTogether(s.d)} end={<SkillTools keys={s.tools ?? []} nameOf={toolName} />} />
    )
  }

  return (
    <Page>
      <PluginsHeader view="skills" actions={<>
        <SearchBox value={query} onChange={setQuery} placeholder="Search skills" label="Search skills" className={SEARCH} />
        {create('primary')}
      </>} />
      <div className="mt-6 flex">
        <Segmented label="Show skills" value={tab} onChange={v => patch({ skillTab: v })}
          options={SHOWS.map(k => [k, <>{SHOW[k]}{gate.state === 'ready' && <Count n={of[k].length} />}</>])} />
      </div>
      <ListGate {...gate} what="your skills">
        {sections.length === 0 && !(needle && suggestions.length > 0) && (needle
          ? <NothingHere title={`Nothing matches "${query.trim()}"`} text="Try another word, or make the skill you're after.">{create('outline')}</NothingHere>
          : <NothingHere title="No skills here yet" text="Describe the job in a task and Inhouse writes the skill.">{create('outline')}</NothingHere>)}
      </ListGate>
      {sections.map(g => <PluginSection key={g.title} title={g.title} count={g.skills.length}>{g.skills.map(card)}</PluginSection>)}
      {suggestions.length > 0 && (
        <PluginSection title={data.skillSuggestionsTitle ?? 'Suggested for you'} count={suggestions.length}>
          {suggestions.map(s => (
            // A suggestion is made like any other skill: the Skill Creator, in a new task, with its description as the ask.
            <PluginCard key={suggestKey(s.n)} live name={s.n} line={keepUnitsTogether(s.d)} tile={<IconTile icon={s.icon} iconSize={22} size="xl" tone="outline" />}
              end={<AddButton cover label={`Create, ${s.n}`} tip="Create" className={cn(phone && 'min-h-11 min-w-11')} onClick={() => newChat(`${CREATE_SKILL_PROMPT}${s.d.charAt(0).toLowerCase()}${s.d.slice(1)}`)} />} />
          ))}
        </PluginSection>
      )}
    </Page>
  )
}

/** When the saved version was saved, for the sharing question: "today at 10:42 AM" or "on Nov 20 at 10:42 AM". */
const savedWhen = (at: NonNullable<SkillDef['updatedAt']>): string => {
  const d = display()
  const day = fmtDayWord(at, nowOf(), d)
  return `${day === 'today' ? day : `on ${fmtDay(at, d)}`} at ${fmtTime(at, d)}`
}

/** When it last changed: "Changed on Nov 20." Who made it is in the side rail, so it isn't said twice. Empty when the skill has no date. */
export function byline(s: SkillDef): string {
  return s.updatedAt ? `Changed on ${fmtDay(s.updatedAt, display())}.` : ''
}

/** The side rail's key-value rows for a skill's page. */
export function skillFacts(s: SkillDef): [string, string][] {
  // No "Works from": it named a stage, and no build has stages. "Used" shows only when there is one.
  const facts: [string, string][] = []
  const maker = s.by.replace(/, in a task$/, '')
  facts.push(['Made by', s.mine ? maker : s.by])
  // A brand skill: its maker and admins change it in a chat, or admins only once the maker's data is deleted. Inhouse's built-in skills: only Inhouse changes them.
  facts.push(['Who can change it', s.mine ? (maker === 'a former member' ? 'Admins' : `${maker} and admins`) : 'Inhouse'])
  if (s.used) facts.push(['Used', s.used])
  return facts
}

/** A card in the page's side rail, titled when it has a title. */
function RailCard({ title, children, className }: { title?: string; children: ReactNode; className?: string }) {
  return (
    <section aria-label={title} className={cn('w-full rounded-2xl border border-border bg-card px-5 shadow-card', title ? 'py-4.5' : 'py-1.5', className)}>
      {title && <h2 className="text-sm font-semibold">{title}</h2>}
      {children}
    </section>
  )
}

/** The agent's read of a skill's instructions, as one function for the page's whole life (the hook's effect depends on it). */
const loadSkillOf = (name: string) => agent.loadSkill(name)

/** A skill's page: what it's for, a way to try it, its instructions and the facts beside them. */
export function SkillPage() {
  const ctx = useCtx()
  const { agent: st, data } = ctx
  const key = useUi(s => s.skillKey)
  const go = useUi(s => s.go)
  const newChat = useUi(s => s.newChat)
  const ask = useUi(s => s.ask)
  const showToast = useUi(s => s.showToast)
  const phone = useUi(s => s.phone)
  const s = skillBySlug(data, st, key)
  // Deleting a brand skill asks first, in the page's own window (never the browser's confirm()). So does sharing it.
  const [deleting, setDeleting] = useState(false)
  // The sharing question, with the version on screen when it was opened (id and rev): confirming shares that one.
  // It also keeps the saved time and label the question named, so a refresh behind it doesn't reword it. `reviewed` is the
  // version on screen (id and rev); the demo's skills have none, so it is absent there and the question still opens.
  const [sharing, setSharing] = useState<{ saved: string | null; label: string | null; reviewed?: { id: string; rev: number } } | null>(null)
  // A sharing change in flight: the switch waits for it, so a second click never sends a rev the first one replaced.
  const [saving, setSaving] = useState(false)
  // The instructions come separately (the demo's are their own chunk): ask for them once the page knows its skill. A read that
  // failed says so on the page, with Retry (`tries` asks again).
  const want = s && s.body === undefined ? s.n : null
  const { failed, retry } = useSkillRead(want, loadSkillOf)
  // App shows the list in place of a skill it doesn't know (and moves the route there once the skills have loaded).
  if (!s) return null
  const locked = stageLocked(ctx, s.need)
  const toggle = skillKey(s.n)
  // The product has no skill switch: every skill is on.
  const on = !locked && (demo === null || st.toggles[toggle] !== false)
  const example = s.example && !locked ? `Use the "${s.n}" skill: ${s.example}` : null
  const toolsOf = (s.tools ?? []).map(k => ({ k, name: data.tools.details[k]?.name ?? data.tools.catalog.find(c => c.k === k)?.name ?? k }))
  const usedBy = (s.routines ?? []).flatMap(id => data.routines.filter(r => r.id === id && !st.routinesDeleted[r.id] && !(r.inChat && stageLocked(ctx, r.need))))
  const facts = skillFacts(s)
  const references = s.references ?? []
  const builtIn = !s.mine
  // References wait for the instructions: an opened reference never gets pushed down by a placeholder turning into the real text.
  const settled = s.body !== undefined || failed !== null
  const canChange = !!s.mine && s.canChange === true
  // Who uses a brand skill. Its maker or an admin turns sharing on and off. A team skill is changed only after
  // sharing is off (the agent refuses a team skill), and then only by its maker in their own chat.
  const visibility = sharingOf(s)
  const label = sharingLabel(s)
  const help = sharingHelp(s)
  const mayShare = canChange && visibility !== undefined
  // Sharing gives the team the version the person has read: while its instructions are not on screen (a refresh named a newer version and its page is being read) the switch waits to share it (taking sharing back needs no page).
  const unread = demo === null && s.body === undefined && visibility !== 'team'
  // A team skill whose maker has left can't go back to private: the switch says why, and an admin deletes it instead.
  const ownerless = visibility === 'team' && s.makerLeft === true
  const mayEdit = canChange && visibility !== 'team' && (visibility === undefined || s.madeByMe === true)
  // The switch is the demo's; the product has none. Delete is for a brand skill its maker or an admin may change.
  const switchable = demo !== null
  const remove = () => {
    const name = s.n
    setDeleting(false)
    agent.deleteSkill(name).then(
      () => { go('skills'); showToast(`Deleted "${name}". Your Inhouse agent stops using it from the next task.`, { icon: 'delete' }) },
      // The client has told the person why (a notice); the skill stays on its page.
      (err: unknown) => console.warn(`Inhouse: could not delete ${name}.`, err instanceof Error ? err.message : err),
    )
  }
  const share = (to: BrandSkillVisibility, reviewed?: { id: string; rev: number }) => {
    setSharing(null)
    if (saving) return
    setSaving(true)
    agent.setSkillSharing(s.n, to, reviewed).finally(() => setSaving(false)).then(
      () => showToast(to === 'team' ? `"${s.n}" is shared with the whole team.` : `"${s.n}" is back to ${sharingLabel({ ...s, visibility: 'private' })}.`, { icon: to === 'team' ? 'group' : 'lock' }),
      // The client has told the person why (a notice); the page shows the skill as the server has it.
      (err: unknown) => console.warn(`Inhouse: could not change who uses ${s.n}.`, err instanceof Error ? err.message : err),
    )
  }
  // The question opens on the version on screen: a skill with no id or rev (the demo's) has none to name.
  const askShare = () => setSharing({ saved: s.updatedAt ? savedWhen(s.updatedAt) : null, label, ...(s.id !== undefined && s.rev !== undefined ? { reviewed: { id: s.id, rev: s.rev } } : {}) })
  const whoUses = label && (
    <RailCard title="Who uses it">
      <div className="mt-3 flex items-center justify-between gap-3">
        <span data-sharing-label className="text-md font-medium">{label}</span>
        {mayShare && (
          <Switch on={visibility === 'team'} label={`Share ${s.n} with the whole team`} reason={ownerless ? 'Its maker has left, so it stays shared' : undefined} disabled={saving || unread}
            onChange={() => (visibility === 'team' ? share('private') : askShare())} />
        )}
      </div>
      {help && <p className="mt-1.5 text-sm text-pretty text-muted-foreground">{help}</p>}
    </RailCard>
  )
  const switchIt = () => {
    // The toast once the switch is saved; a refusal has the agent's own notice instead.
    agent.setToggle(toggle, !on).then(
      () => showToast(on ? `${s.n} is off. Your Inhouse agent won't use it.` : `${s.n} is on again`, { icon: on ? 'pause' : 'play_arrow' }),
      (e: unknown) => console.warn('Inhouse: the change was not saved.', e),
    )
  }
  // The instructions: a document in its own card for a brand skill, or the body of a built-in's folded "How it works" section.
  const instructions = (card: boolean) => {
    const cardClass = card ? 'rounded-3xl border border-border bg-card px-5 pt-8 pb-9 shadow-card sm:px-10 sm:pt-10 sm:pb-11' : ''
    if (s.body) {
      return (
        <article aria-labelledby="skill-instructions" className={cardClass}>
          <Markdown text={s.body} look="page" />
        </article>
      )
    }
    if (s.body === null) {
      // The engine's own skill: its text isn't ours to print, and we don't write a stand-in for it.
      const line = <p className="text-base text-muted-foreground">{ENGINE_SKILL_LINE}</p>
      return card ? <div className="rounded-3xl border border-border bg-card px-5 py-6 shadow-card sm:px-10">{line}</div> : line
    }
    if (failed) return <LoadError what="the instructions" error={failed === 'unknown' ? undefined : failed} onRetry={retry} />
    return (
      <div role="status" aria-label="Loading the instructions" className={cn('flex min-h-96 flex-col gap-3.5', card && cardClass)}>
        <Skeleton className="h-6 w-2/5 animate-none rounded-sm bg-fill-hover" />
        <Skeleton className="h-3.5 w-full animate-none rounded-sm" />
        <Skeleton className="h-3.5 w-11/12 animate-none rounded-sm" />
        <Skeleton className="h-3.5 w-4/5 animate-none rounded-sm" />
        <Skeleton className="mt-4 h-6 w-1/3 animate-none rounded-sm bg-fill-hover" />
        <Skeleton className="h-3.5 w-full animate-none rounded-sm" />
        <Skeleton className="h-3.5 w-3/4 animate-none rounded-sm" />
      </div>
    )
  }

  return (
    <Page width="detail" className="pt-4.5">
      <Button variant="quiet" onClick={() => go('skills')} className="gap-1">
        <Icon name="arrow_back" size={17} />Skills
      </Button>
      <PageHeader className="mt-4 items-start" title={s.n}
        leading={(
          <span aria-hidden="true" className={cn('flex size-16 flex-none items-center justify-center rounded-2xl border border-border bg-card shadow-card', locked ? 'text-foreground-3' : 'text-brand')}>
            <Icon name={s.icon} size={30} />
          </span>
        )}
        // The switch's Off: the demo's alone (the product has no switch). No stage badge: no build has stages (M2-I, A13).
        tag={demo !== null && !locked && !on ? <Badge variant="muted" size="md">Off</Badge> : undefined}
        description={<>
          <span className="block text-lg leading-prose">{keepUnitsTogether(s.d)}</span>
          {byline(s) && <span className="mt-2.5 block text-sm text-muted-foreground">{byline(s)}</span>}
        </>}
        actions={!locked && <>
          {/* Who may edit a shared skill. */}
          {mayEdit && (
            <Button variant="outline" size="lg" onClick={() => newChat(editSkillPrompt(s.n))}>
              <Icon name="edit" size={17} />Edit in a task
            </Button>
          )}
          <Button size="lg" onClick={() => newChat(`Use the "${s.n}" skill: `)}>
            <Icon name="chat_bubble" size={17} />Try in a task
          </Button>
          {(switchable || canChange) && (
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <IconButton data-skill-more icon="more_horiz" label={`More for ${s.n}`} tip={false} size={18} box="icon-lg" className={cn(phone && TAP)} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" collisionPadding={16} aria-label="Skill actions" aria-labelledby={undefined} className="w-menu-message max-w-screen-gutter border-input"
                // More reopens the menu even while it's still fading out (after Delete skill, then Cancel).
                onInteractOutside={triggerTogglesMenu('[data-skill-more]')}>
                {switchable && (
                  <MenuItem onSelect={switchIt}>
                    <Icon name={on ? 'pause_circle' : 'play_circle'} size={18} />{on ? 'Turn off' : 'Turn on'}
                  </MenuItem>
                )}
                {canChange && (
                  // Cancel gives focus back to the More button, never to this item (gone with the menu).
                  <MenuItem variant="destructive" onSelect={() => { rememberTrigger(document.querySelector<HTMLElement>('[data-skill-more]')); setDeleting(true) }}>
                    <Icon name="delete" size={18} />Delete skill
                  </MenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </>} />

      {example && s.example && (
        <div className="mt-7 rounded-3xl border border-border bg-draft-sheet px-4 py-4 sm:px-14 sm:py-7">
          <button type="button" data-skill-try onClick={() => { void ask(example) }} aria-label={`Ask: ${example}`}
            className="mx-auto flex w-full max-w-180 items-center gap-2.5 rounded-2xl bg-card py-2.5 pr-2.5 pl-3 text-left shadow-float transition-colors hover:bg-accent">
            <span className="inline-flex h-7.5 max-w-1/2 flex-none items-center gap-1.5 rounded-lg bg-brand-tint px-2.5 text-sm font-strong text-brand-text">
              <Icon name={s.icon} size={16} /><span className="ellipsis">{s.n}</span>
            </span>
            <span className="ellipsis min-w-0 flex-1 text-md text-foreground-2">{s.example}</span>
            <span aria-hidden="true" className="flex size-8.5 flex-none items-center justify-center rounded-lg bg-primary text-primary-foreground">
              <Icon name="arrow_upward" size={18} />
            </span>
          </button>
        </div>
      )}

      <div className="@container mt-7">
        {/* On a phone, who uses it comes first: it says whose chats these instructions reach before the long read. */}
        {phone && whoUses && <div className="mb-6">{whoUses}</div>}
        {/* One layout from the first paint: the instructions' place (a folded card for a built-in, the label and a placeholder card for a brand skill) and the side rail are always here, so nothing moves sideways when the instructions arrive. */}
        {!builtIn && <div id="skill-instructions" className="px-1 pb-3 text-base font-medium text-foreground-3">Instructions</div>}
        <div className="flex flex-col gap-6 @4xl:flex-row @4xl:items-start">
          <div className="min-w-0 flex-1">
            {builtIn ? (
              <div key={s.n} className="rounded-3xl border border-border bg-card shadow-card">
                <Disclosures label="How it works" items={[{
                  id: 'instructions', title: 'How it works', titleId: 'skill-instructions', content: () => instructions(false),
                }]} />
              </div>
            ) : instructions(true)}
            {references.length > 0 && settled && (
              <section aria-labelledby="skill-references" className="mt-8">
                <h2 id="skill-references" className="px-1 pb-3 text-base font-medium text-foreground-3">References<span className="font-normal">{'\u00a0·\u00a0'}{references.length}</span></h2>
                <div className="rounded-3xl border border-border bg-card shadow-card">
                  <Disclosures label="References" items={references.map(r => ({
                    id: r.path, title: r.title, hint: r.path, content: () => <Markdown text={r.body} look="page" />,
                  }))} />
                </div>
              </section>
            )}
          </div>
          {/* Stacked under the instructions, the rail's cards sit two to a row (one on a phone). */}
          <aside aria-label="About this skill" className="grid gap-4 @xl:grid-cols-2 @4xl:flex @4xl:w-detail-rail @4xl:flex-none @4xl:flex-col">
            {!phone && whoUses}
            <RailCard>
              <dl>
                {facts.map(([k, v], i) => (
                  <div key={k} className={cn('flex justify-between gap-3 py-3.25 text-sm', i > 0 && 'border-t border-divider')}>
                    <dt className="text-muted-foreground">{k}</dt>
                    <dd className="text-right font-medium">{v}</dd>
                  </div>
                ))}
              </dl>
            </RailCard>
            {toolsOf.length > 0 && (
              <RailCard title="Tools it reads">
                <ul className="mt-3 flex flex-col gap-2.5 text-base">
                  {toolsOf.map(t => <li key={t.k} className="flex items-center gap-2.5"><LogoTile k={t.k} size="sm" round />{t.name}</li>)}
                </ul>
              </RailCard>
            )}
            {usedBy.length > 0 && (
              <RailCard title="Used by">
                <ul className="mt-2 -mx-2 flex flex-col">
                  {usedBy.map(r => (
                    <li key={r.id}>
                      <button type="button" onClick={() => go('routines')} className="flex w-full items-center gap-2.5 rounded-xl p-2 text-left transition-colors hover:bg-accent">
                        <IconTile icon="event_repeat" iconSize={18} />
                        <span className="min-w-0 flex-1">
                          <span className="block text-base font-medium">{r.name}</span>
                          <span className="block text-xs text-muted-foreground">{['Routine', whenOf(r)].filter(Boolean).join(' · ')}</span>
                        </span>
                        <Icon name="chevron_right" size={18} className="text-muted-foreground" />
                      </button>
                    </li>
                  ))}
                </ul>
              </RailCard>
            )}
          </aside>
        </div>
      </div>
      {deleting && (
        <Confirm label="Delete skill" title={`Delete "${s.n}"?`} action="Delete skill" onCancel={() => setDeleting(false)} onConfirm={remove}>
          {visibility === 'private' ? 'Your Inhouse agent stops using it, from the next task.' : 'Your Inhouse agent stops using it for everyone on the team, from the next task.'} This can't be undone.
        </Confirm>
      )}
      {/* Sharing gives the whole team these instructions, so it asks first and names the saved version (the rev it sends). */}
      {sharing && (() => {
        const q = shareQuestion(sharing.saved, sharing.label)
        return (
          <GiveQuestion title={q.title} action={q.action} onCancel={() => setSharing(null)} onConfirm={() => share('team', sharing.reviewed)}>{q.text}</GiveQuestion>
        )
      })()}
    </Page>
  )
}
