// Skills: the list, and each skill's own page (#/skills/<name>).
import { agent, demo } from '../agent'
import { keepUnitsTogether } from '../agent/clock'
import { stageLocked, whenOf } from '../state/derive'
import { display, nowOf } from '../state/display'
import { fmtDay, fmtDayWord, fmtTime } from '../lib/format'
import { skillBySlug, skillSlugs, useCtx, useUi } from '../state/store'
import type { SkillTab } from '../state/store'
import type { BrandSkillVisibility, SkillDef } from '../agent'
import { BRAND_SKILL_NO_OWNER_TEXT } from '../../shared/contract/error-codes'
import { ENGINE_SKILL_LINE } from '../../shared/protocol/skill-page'
import type { ReactNode } from 'react'
import { useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { Button, CardGrid, EmptyState, Icon, IconButton, IconTile, LogoTile, MenuItem, Page, PageHeader, SectionHeader, Segmented, Switch } from '../ui'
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
import { useCan } from '../state/can'

const SECTION_HEAD = 'mb-1.5'
const TABS: [SkillTab, string][] = [['all', 'All'], ['team', 'By Inhouse team'], ['mine', 'By your team']]
/** What a new chat starts with to make a skill: the agent's Skill Creator takes it from there. */
export const CREATE_SKILL_PROMPT = 'Create a skill that '
/** What a brand skill's "Edit in a chat" starts with. */
export const editSkillPrompt = (name: string) => `Change the "${name}" skill: `
/** Who made a brand skill, as its row and page say it ("Made by Sam Mercer"). */
export const madeBy = (s: SkillDef) => `Made by ${s.by.replace(/, in a chat$/, '')}`
/** Where a skill's on switch is saved in `AgentState.toggles`. Missing means on. */
const skillKey = (name: string) => `s:${name}`

/** Who uses a brand skill, as a small tag on its row: "Whole team", "Only you" or "Only Priya". */
function SharingTag({ s }: { s: SkillDef }) {
  const label = sharingLabel(s)
  if (!label) return null
  return (
    <span data-sharing-tag={sharingOf(s)} className="inline-flex h-5.5 flex-none items-center gap-1 rounded-md bg-fill px-2 text-xs font-medium whitespace-nowrap text-foreground-2">
      <Icon name={sharingOf(s) === 'team' ? 'group' : 'lock'} size={14} />{label}
    </span>
  )
}

export function Skills() {
  const ctx = useCtx()
  const { S, agent: st, data } = ctx
  const gate = gateOf(data, 'skills')
  // U-12: only a brand's people chat or send the Inhouse team a request.
  const canChat = useCan('chat')
  const canRequest = useCan('teamRequest')
  const tab = useUi(s => s.skillTab)
  const patch = useUi(s => s.patch)
  const newChat = useUi(s => s.newChat)
  const openTeam = useUi(s => s.openTeam)
  const showToast = useUi(s => s.showToast)
  const phone = useUi(s => s.phone)
  const openSkill = useUi(s => s.openSkill)

  /** Name plus how many times it came before in the same list: unique, and steady while nothing is added in front. */
  const keyer = () => { const seen = new Map<string, number>(); return (name: string) => { const n = seen.get(name) ?? 0; seen.set(name, n + 1); return `${name}|${n}` } }
  const listKey = keyer()
  const suggestKey = keyer()
  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()
  const hit = (name: string, desc: string) => !needle || `${name} ${desc}`.toLowerCase().includes(needle)
  const slugs = skillSlugs(data, st)
  const list = st.skillsExtra.concat(data.skills).filter(s => (tab === 'all' || (tab === 'mine' ? s.mine : !s.mine)) && hit(s.n, s.d))
  const suggestions = data.skillSuggestions.filter(s => hit(s.n, s.d))

  return (
    <Page>
      <PageHeader title="Skills" description="Instructions that teach your Inhouse agent a job. Make your own in a chat, or use the ones your Inhouse team writes."
        actions={<Segmented label="Show skills" value={tab} options={TABS} onChange={v => patch({ skillTab: v })} className={cn(phone && '*:min-h-11')} />} />
      <div className="mt-5.5 flex gap-2.5">
        <SearchBox value={query} onChange={setQuery} placeholder="Search skills" label="Search skills" />
        {/* The agent's Skill Creator makes it with the person in a new chat, and saves it for the whole team. */}
        {canChat && <Button size="lg" onClick={() => newChat(CREATE_SKILL_PROMPT)}><Icon name="add" size={18} />Create a skill</Button>}
      </div>
      <Separator className="mt-6.5 mb-4 bg-border" />
      <SectionHeader title="Your skills" count={gate.state === 'ready' ? list.length : undefined} className={SECTION_HEAD} />
      <ListGate {...gate} what="your skills">
        {list.length === 0 && <EmptyState variant="inline">{needle ? `No skills match "${query.trim()}".` : 'No skills in this list.'}</EmptyState>}
      </ListGate>
      <CardGrid size="lg" variant="rows">
        {list.map(s => {
          const locked = stageLocked(ctx, s.need)
          const key = listKey(s.n)
          const off = !!demo && !locked && st.toggles[skillKey(s.n)] === false
          return (
            <div key={key} className="relative flex items-start gap-3.5 rounded-xl p-3 hover:bg-card">
              <IconTile icon={s.icon} iconSize={22} size="xl" tone={locked ? 'locked' : s.need === 2 && S === 2 ? 'brand' : 'ink'} />
              <div className="min-w-0 flex-1">
                <div className={`flex items-center gap-2 text-md font-strong ${locked ? 'text-foreground-3' : ''}`}>
                  {/* The name opens the skill's page; its tap area covers the whole row. */}
                  <button type="button" data-skill-open onClick={() => openSkill(slugs.get(s)!)} className="min-w-0 text-left after:absolute after:inset-0 after:rounded-xl">{s.n}</button>
                  {off && <Badge variant="muted">Off</Badge>}
                </div>
                <div className="text-sm text-pretty text-muted-foreground">{keepUnitsTogether(s.d)}</div>
                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                  <SharingTag s={s} />
                  <span>{[s.mine ? madeBy(s) : s.by, s.used].filter(Boolean).join(' · ')}</span>
                </div>
              </div>
            </div>
          )
        })}
      </CardGrid>
      {/* A skill the team can't make in a chat (a new tool, a bigger job) is a request to the Inhouse team. */}
      {canRequest && (
        <p className="mt-3 px-3 text-sm text-muted-foreground">
          Need one your team can't make in a chat?{' '}
          <Button variant="link" className="h-auto p-0 align-baseline text-sm" onClick={() => openTeam('job')}>Request a skill</Button>
        </p>
      )}
      {suggestions.length > 0 && <>
      <Separator className="mt-4.5 mb-4 bg-border" />
      <SectionHeader title={data.skillSuggestionsTitle ?? 'Suggested for you'} className={SECTION_HEAD} />
      <CardGrid size="lg" variant="rows">
        {suggestions.map(s => {
          const req = !!st.requestedSkills[s.n]
          // U-17: the toast only once the request is filed; a refusal says so through the agent's own notice.
          const add = () => {
            agent.requestSkill(s.n).then(() => showToast(`Your Inhouse team will add "${s.n}" and test it first`), (e: unknown) => console.warn('Inhouse: the skill request was not filed.', e))
          }
          return (
            <div key={suggestKey(s.n)} className="flex items-start gap-3.5 rounded-xl p-3">
              <IconTile icon={s.icon} iconSize={22} size="xl" tone="outline" />
              <div className="min-w-0 flex-1">
                <div className="text-md font-strong">{s.n}</div>
                <div className="text-sm text-pretty text-muted-foreground">{keepUnitsTogether(s.d)}</div>
              </div>
              {canRequest && <Button variant={req ? 'requested' : 'outline'} disabled={req} onClick={add} className="flex-none self-center">
                {req && <Icon name="check" size={17} />}{req ? 'Requested' : 'Request'}
              </Button>}
            </div>
          )
        })}
      </CardGrid>
      </>}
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
  // No "Works from": it named a stage, and no build has stages (M2-I; the demo since decision A13). "Used" shows only when there is one.
  const facts: [string, string][] = []
  const maker = s.by.replace(/, in a chat$/, '')
  facts.push(['Made by', s.mine ? maker : s.by])
  // A brand skill: its maker and admins change it in a chat, or admins only once the maker's data is deleted. The Inhouse team's: only the Inhouse team.
  facts.push(['Who can change it', s.mine ? (maker === 'a former member' ? 'Admins' : `${maker} and admins`) : 'Inhouse team'])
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
  const canChat = useCan('chat')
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
  const canChange = !!s.mine && s.canChange === true
  // Stage 2 A1: who uses a brand skill. Its maker or an admin turns sharing on and off. A team skill is changed only after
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
      () => { go('skills'); showToast(`Deleted "${name}". Your Inhouse agent stops using it from the next chat.`, { icon: 'delete' }) },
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
          <Switch on={visibility === 'team'} label={`Share ${s.n} with the whole team`} reason={ownerless ? BRAND_SKILL_NO_OWNER_TEXT : undefined} disabled={saving || unread}
            onChange={() => (visibility === 'team' ? share('private') : askShare())} />
        )}
      </div>
      {help && <p className="mt-1.5 text-sm text-pretty text-muted-foreground">{help}</p>}
    </RailCard>
  )
  const switchIt = () => {
    agent.setToggle(toggle, !on)
    showToast(on ? `${s.n} is off. Your Inhouse agent won't use it.` : `${s.n} is on again`, { icon: on ? 'pause' : 'play_arrow', ms: 4000 })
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
          {/* Stage 2 A1's rule (who may edit a shared skill) and U-12's (only a brand's people chat). */}
          {mayEdit && canChat && (
            <Button variant="outline" size="lg" onClick={() => newChat(editSkillPrompt(s.n))}>
              <Icon name="edit" size={17} />Edit in a chat
            </Button>
          )}
          {canChat && (
            <Button size="lg" onClick={() => newChat(`Use the "${s.n}" skill: `)}>
              <Icon name="chat_bubble" size={17} />Try in a chat
            </Button>
          )}
          {(switchable || canChange) && (
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <IconButton data-skill-more icon="more_horiz" label={`More for ${s.n}`} size={18} box="icon-lg" className={cn(phone && TAP)} />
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

      {example && s.example && canChat && (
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
        {/* One layout from the first paint (U-07): the label, the instructions' card (a placeholder until they are read) and the side rail are always here, so nothing moves when the instructions arrive. */}
        <div id="skill-instructions" className="px-1 pb-3 text-base font-medium text-foreground-3">Instructions</div>
        <div className="flex flex-col gap-6 @4xl:flex-row @4xl:items-start">
          <div className="min-w-0 flex-1">
            {s.body ? (
              <article aria-labelledby="skill-instructions" className="rounded-3xl border border-border bg-card px-5 pt-8 pb-9 shadow-card sm:px-10 sm:pt-10 sm:pb-11">
                <Markdown text={s.body} look="page" />
              </article>
            ) : s.body === null ? (
              // The engine's own skill: its text isn't ours to print, and we don't write a stand-in for it.
              <div className="rounded-3xl border border-border bg-card px-5 py-6 shadow-card sm:px-10">
                <p className="text-base text-muted-foreground">{ENGINE_SKILL_LINE}</p>
              </div>
            ) : failed ? (
              <LoadError what="the instructions" error={failed === 'unknown' ? undefined : failed} onRetry={retry} />
            ) : (
              <div role="status" aria-label="Loading the instructions" className="flex min-h-96 flex-col gap-3.5 rounded-3xl border border-border bg-card px-5 pt-8 pb-9 shadow-card sm:px-10 sm:pt-10 sm:pb-11">
                <Skeleton className="h-6 w-2/5 animate-none rounded-sm bg-fill-hover" />
                <Skeleton className="h-3.5 w-full animate-none rounded-sm" />
                <Skeleton className="h-3.5 w-11/12 animate-none rounded-sm" />
                <Skeleton className="h-3.5 w-4/5 animate-none rounded-sm" />
                <Skeleton className="mt-4 h-6 w-1/3 animate-none rounded-sm bg-fill-hover" />
                <Skeleton className="h-3.5 w-full animate-none rounded-sm" />
                <Skeleton className="h-3.5 w-3/4 animate-none rounded-sm" />
              </div>
            )}
            {references.length > 0 && (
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
          {visibility === 'private' ? 'Your Inhouse agent stops using it, from the next chat.' : 'Your Inhouse agent stops using it for everyone on the team, from the next chat.'} This can't be undone.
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
