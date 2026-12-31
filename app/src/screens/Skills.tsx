// Skills: the list, and each skill's own page (#/skills/<name>).
import { agent, demo } from '../agent'
import { keepUnitsTogether } from '../agent/clock'
import { firstName, listNames, stageLocked } from '../state/derive'
import { display, nowOf } from '../state/display'
import { fmtDay, fmtDayWord, fmtTime } from '../lib/format'
import { skillBySlug, skillSlugs, useCtx, useUi } from '../state/store'
import { IMAGE_REFUSED, imageMaking } from '../state/image-making'
import type { ImageMaking } from '../state/image-making'
import type { BrandSkillVisibility, SkillDef } from '../agent'
import { LOGO_KEYS } from '../../shared/logo-keys'
import { SKILL_CATEGORIES, SKILL_CATEGORY_TITLE } from '../../shared/skill-category'
import { ENGINE_SKILL_LINE } from '../../shared/protocol/skill-page'
import { useState } from 'react'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { Button, Icon, IconTile, LogoTile, PluginPage, PageHeader, Switch } from '../ui'
import { AddButton, CardMenu, NothingHere, OnlyTag, PluginCard, PluginSection, SEARCH } from './plugin-card'
import type { CardAction } from './plugin-card'
import { ImagesSetting } from './images-setting'
import { useSkillDelete } from './skill-delete'
import { underTitle } from './skill-doc'
import { skillLine, skillTitle } from './skill-words'
import { PluginBack, PluginsHeader } from './view-header'
import { Confirm, SearchBox } from '../ui/fields'
import { DetailColumns, DetailFacts, DetailSection, PANEL, RailIcon, RailList, RailRow, TryAsking } from '../ui/detail'
import { LoadError } from '../ui/retry'
import { useSkillRead } from './skill-read'
import { mayDelete, mayEdit, mayUse, sharingHelp, sharingLabel, sharingOf, shareQuestion } from './skill-sharing'
import { rememberTrigger } from '../ui/dialogs'
import { Markdown } from './chat/markdown'
import { ListGate } from '../ui/list-state'
import { gateOf } from './list-gate'
import { toolName } from '../shell/tool-route'

/**
 * The list's sections: what the team made, then the built-in skills by what they're for. A built-in one with no category (an
 * older server's answer) is with Inhouse's own, so none is left out. An empty section isn't shown.
 */
export function skillSections(skills: readonly SkillDef[]): { title: string; skills: SkillDef[] }[] {
  return [
    { title: 'Made by your team', skills: skills.filter(s => s.mine) },
    ...SKILL_CATEGORIES.map(c => ({ title: SKILL_CATEGORY_TITLE[c], skills: skills.filter(s => !s.mine && (s.category ?? 'inhouse') === c) })),
  ].filter(g => g.skills.length > 0)
}
/** What a new chat starts with to make a skill: the agent's Skill Creator takes it from there. */
export const CREATE_SKILL_PROMPT = 'Create a skill that '
/** What a brand skill's "Edit in a task" starts with. */
export const editSkillPrompt = (name: string) => `Change the "${name}" skill: `
const skillPrompt = (name: string) => `Use the "${name}" skill: `
/** Who made a brand skill, as its page says it ("Made by Sam Mercer"). */
export const madeBy = (s: SkillDef) => `Made by ${s.by.replace(/, in a task$/, '')}`

const HAS_LOGO: ReadonlySet<string> = new Set(LOGO_KEYS)
/** The marks a card shows; the skill's page names every tool. */
const LOGOS_MAX = 5

/** The tools a skill reads, as a stack of their marks. One with no mark of its own is left to the skill's page. */
function SkillTools({ keys, nameOf }: { keys: readonly string[]; nameOf: (k: string) => string }) {
  return (
    <span className="flex items-center -space-x-1.5">
      <span className="sr-only">Uses {listNames(keys.map(nameOf))}</span>
      {keys.map(k => <LogoTile key={k} k={k} size="reads" round className="ring-2 ring-tile" />)}
    </span>
  )
}

const TILE = 'rounded-plugin-tile border-0 shadow-plugin-ring dark:bg-fill'

/** A skill's card. What can be done from it is what its page offers this person: use it, edit it in a task, delete it. */
function SkillCard({ s, nameOf, onOpen }: { s: SkillDef; nameOf: (k: string) => string; onOpen: () => void }) {
  const ctx = useCtx()
  const newChat = useUi(u => u.newChat)
  const { ask, busy, question } = useSkillDelete(s.n, { shared: sharingOf(s) === 'team' })
  const locked = stageLocked(ctx, s.need)
  const sharing = sharingOf(s)
  const logos = (s.tools ?? []).filter(k => HAS_LOGO.has(k)).slice(0, LOGOS_MAX)
  const items: CardAction[] = locked ? [] : [
    ...(mayEdit(s) ? [{ icon: 'edit', label: 'Edit in a task', go: () => newChat(editSkillPrompt(s.n)) }] : []),
    ...(mayDelete(s) ? [{ icon: 'delete', label: 'Delete skill', go: ask, asks: true, destructive: true }] : []),
  ]
  const use = !locked && mayUse(s)
  return (
    <>
      <PluginCard locked={locked} name={skillTitle(s)} hooks={{ 'data-skill-open': true }} onOpen={onOpen}
        tile={<IconTile icon={s.icon} iconSize={22} size="xl" tone={locked ? 'locked' : s.need === 2 && ctx.S === 2 ? 'brand' : 'outline'} className={cn(locked || (s.need === 2 && ctx.S === 2) ? 'rounded-plugin-tile' : TILE)} />}
        tag={!s.mine ? <span data-built-in className="flex-none text-xs whitespace-nowrap text-muted-foreground">Built in</span> : sharing !== undefined && sharing !== 'team' && <OnlyTag data-sharing-tag={sharing}>{sharingLabel(s)}</OnlyTag>}
        line={keepUnitsTogether(skillLine(s))} lines={2}
        status={logos.length > 0 && <SkillTools keys={logos} nameOf={nameOf} />}
        actions={(use || items.length > 0) && <>
          {use && <Button variant="outline" aria-label={`Use ${skillTitle(s)}`} onClick={() => newChat(skillPrompt(s.n))}>Use</Button>}
          {items.length > 0 && <CardMenu name={skillTitle(s)} items={items} busy={busy} />}
        </>} />
      {question}
    </>
  )
}

export function Skills() {
  const ctx = useCtx()
  const { agent: st, data } = ctx
  const gate = gateOf(data, 'skills')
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
  // The description the agent reads counts too: it names the file types (docx, xlsx) the plain line leaves out.
  const sections = skillSections(st.skillsExtra.concat(data.skills).filter(s => hit(`${skillTitle(s)} ${s.n}`, `${skillLine(s)} ${s.d}`)))
  const suggestions = data.skillSuggestions.filter(s => hit(s.n, s.d))
  const toolName = (k: string) => data.tools.details[k]?.name ?? data.tools.catalog.find(c => c.k === k)?.name ?? k
  // The agent's Skill Creator makes it with the person in a new task, and saves it for them.
  const create = (variant: 'primary' | 'outline', start = '') => (
    <Button size="lg" variant={variant} className="gap-1.75" onClick={() => newChat(`${CREATE_SKILL_PROMPT}${start}`)}>{variant === 'primary' && <Icon name="add" size={18} />}Create in a task</Button>
  )

  return (
    <PluginPage>
      <PluginsHeader view="skills" actions={<>
        <SearchBox size="plugin" value={query} onChange={setQuery} placeholder="Search skills" label="Search skills" className={SEARCH} />
        {create('primary')}
      </>} />
      <ListGate {...gate} what="your skills">
        {sections.length === 0 && !(needle && suggestions.length > 0) && (
          <NothingHere title={needle ? `Nothing matches "${query.trim()}"` : 'No skills here yet'} text="Describe the job in a task and Inhouse writes the skill.">{create('outline', query.trim())}</NothingHere>
        )}
      </ListGate>
      {sections.map(g => (
        <PluginSection key={g.title} title={g.title} count={g.skills.length}>
          {g.skills.map(s => <SkillCard key={listKey(s.n)} s={s} nameOf={toolName} onOpen={() => openSkill(slugs.get(s)!)} />)}
        </PluginSection>
      ))}
      {suggestions.length > 0 && (
        <PluginSection title={data.skillSuggestionsTitle ?? 'Ideas for you'} count={suggestions.length}>
          {suggestions.map(s => (
            // An idea is made like any other skill: the Skill Creator, in a new task, with its description as the ask.
            <PluginCard key={suggestKey(s.n)} live name={s.n} line={keepUnitsTogether(s.d)} lines={2} tile={<IconTile icon={s.icon} iconSize={22} size="xl" tone="outline" className={TILE} />}
              end={<AddButton cover label={`Create, ${s.n}`} tip="Create" className={cn(phone && 'min-h-11 min-w-11')} onClick={() => newChat(`${CREATE_SKILL_PROMPT}${s.d.charAt(0).toLowerCase()}${s.d.slice(1)}`)} />} />
          ))}
        </PluginSection>
      )}
    </PluginPage>
  )
}

/** When the saved version was saved, for the sharing question: "today at 10:42 AM" or "on Nov 20 at 10:42 AM". */
const savedWhen = (at: NonNullable<SkillDef['updatedAt']>): string => {
  const d = display()
  const day = fmtDayWord(at, nowOf(), d)
  return `${day === 'today' ? day : `on ${fmtDay(at, d)}`} at ${fmtTime(at, d)}`
}

/**
 * When it last changed, as "About" says it: "Today" or "Nov 20". A built-in skill's date is a day with no time (sent as
 * midnight UTC), so it is read in UTC: the brand's zone would show the day before anywhere west of it.
 */
const changedDay = (at: NonNullable<SkillDef['updatedAt']>, dayOnly: boolean): string => {
  const here = display()
  const d = dayOnly ? { ...here, timeZone: 'UTC' } : here
  return fmtDay(at, d, true) === fmtDay(nowOf(), here, true) ? 'Today' : fmtDay(at, d)
}

const IMAGE_MAKING_LABEL: Record<ImageMaking, string> = { on: 'On', off: 'Off', 'no-provider': 'On, but not set up for this workspace yet', ...IMAGE_REFUSED }

/** The "About" rows of a skill's page. */
export function skillFacts(s: SkillDef): [string, string][] {
  const maker = s.by.replace(/, in a task$/, '')
  const facts: [string, string][] = [['Made by', s.mine ? maker : s.by]]
  // A brand skill: its maker and admins change it in a task, or admins only once the maker's data is deleted. Inhouse's built-in skills: only Inhouse changes them.
  facts.push(['Who can change it', !s.mine ? 'Inhouse' : maker === 'a former member' ? 'Admins' : `${s.madeByMe === true ? 'You' : firstName(maker)} and admins`])
  if (s.updatedAt) facts.push(['Changed', changedDay(s.updatedAt, !s.mine && s.version !== undefined)])
  if (s.used) facts.push(['Used', s.used])
  return facts
}

/** The agent's read of a skill's instructions, as one function for the page's whole life (the hook's effect depends on it). */
const loadSkillOf = (name: string) => agent.loadSkill(name)

/** A skill's page: what it's for, questions to try, its instructions (and its reference pages, one at a time) and the facts beside them. */
export function SkillPage() {
  const ctx = useCtx()
  const { agent: st, data } = ctx
  const key = useUi(s => s.skillKey)
  const go = useUi(s => s.go)
  const openTool = useUi(s => s.openTool)
  const newChat = useUi(s => s.newChat)
  const ask = useUi(s => s.ask)
  const showToast = useUi(s => s.showToast)
  const patch = useUi(s => s.patch)
  const phone = useUi(s => s.phone)
  const s = skillBySlug(data, st, key)
  const deletion = useSkillDelete(s?.n ?? '', { shared: s !== undefined && sharingOf(s) === 'team', onDeleted: () => go('skills') })
  // The sharing question, with the version on screen when it was opened (id and rev): confirming shares that one.
  // It also keeps the saved time the question named, so a refresh behind it doesn't reword it. `reviewed` is the
  // version on screen (id and rev); the demo's skills have none, so it is absent there and the question still opens.
  const [sharing, setSharing] = useState<{ saved: string | null; reviewed?: { id: string; rev: number } } | null>(null)
  // The reference page picked in place of the instructions, with the skill it was picked on: another skill's page starts at its own.
  const [picked, setPicked] = useState<{ skill: string; path: string } | null>(null)
  // A sharing change in flight: the switch waits for it, so a second click never sends a rev the first one replaced.
  const [saving, setSaving] = useState(false)
  // The instructions come separately (the demo's are their own chunk): ask for them once the page knows its skill. A read that
  // failed says so on the page, with Retry (`tries` asks again).
  const want = s && s.body === undefined ? s.n : null
  const { failed, retry } = useSkillRead(want, loadSkillOf)
  // App shows the list in place of a skill it doesn't know (and moves the route there once the skills have loaded).
  if (!s) return null
  const locked = stageLocked(ctx, s.need)
  const usable = mayUse(s)
  // An older server sends one `example` and no list.
  const questions = locked || !usable ? [] : s.examples ?? (s.example ? [s.example] : [])
  const toolsOf = (s.tools ?? []).map(k => ({ k, name: data.tools.details[k]?.name ?? data.tools.catalog.find(c => c.k === k)?.name ?? k }))
  const usedBy = (s.routines ?? []).flatMap(id => data.routines.filter(r => r.id === id && !st.routinesDeleted[r.id] && !(r.inChat && stageLocked(ctx, r.need))))
  const askExample = (q: string) => {
    const words = `Use the "${s.n}" skill: ${q}`
    if (!s.needsFile?.includes(q)) { void ask(words); return }
    // Sent now it would go without the file it's about: the words wait in a new task, with focus on Attach.
    newChat(words)
    patch({ attachFirst: true })
  }
  const making = !s.mine && s.n === 'images' ? imageMaking(ctx) : null
  const references = s.references ?? []
  // The pages wait for the instructions: a page opened while they load would leave nobody to say how that ended.
  const settled = s.body !== undefined || failed !== null
  const reference = picked?.skill === key ? references.find(r => r.path === picked.path) : undefined
  const canChange = mayDelete(s)
  // Who uses a brand skill. Its maker or an admin turns sharing on and off. A team skill is changed only after
  // sharing is off (the agent refuses a team skill), and then only by its maker in their own chat.
  const visibility = sharingOf(s)
  const help = sharingHelp(s)
  const mayShare = canChange && visibility !== undefined
  // Sharing gives the team the version the person has read: while its instructions are not on screen (a refresh named a newer version and its page is being read) the switch waits to share it (taking sharing back needs no page).
  const unread = demo === null && s.body === undefined && visibility !== 'team'
  // A team skill whose maker has left can't go back to private: the switch says why, and an admin deletes it instead.
  const ownerless = visibility === 'team' && s.makerLeft === true
  const share = (to: BrandSkillVisibility, reviewed?: { id: string; rev: number }) => {
    setSharing(null)
    if (saving) return
    setSaving(true)
    agent.setSkillSharing(s.n, to, reviewed).finally(() => setSaving(false)).then(
      () => showToast(to === 'team' ? 'Shared with the whole team.' : `"${s.n}" is no longer shared.`, { icon: to === 'team' ? 'group' : 'lock' }),
      // The client has told the person why (a notice); the page shows the skill as the server has it.
      (err: unknown) => console.warn(`Inhouse: could not change who uses ${s.n}.`, err instanceof Error ? err.message : err),
    )
  }
  // The question opens on the version on screen: a skill with no id or rev (the demo's) has none to name.
  const askShare = () => setSharing({ saved: s.updatedAt ? savedWhen(s.updatedAt) : null, ...(s.id !== undefined && s.rev !== undefined ? { reviewed: { id: s.id, rev: s.rev } } : {}) })
  const sharingSection = visibility !== undefined && (
    <section aria-label="Share with the team">
      <div className="flex min-h-6 items-center justify-between gap-3">
        <h2 className="text-md font-medium">Share with the team</h2>
        {mayShare ? (
          <Switch on={visibility === 'team'} label={`Share ${s.n} with the whole team`} reason={ownerless ? 'Its maker has left, so it stays shared' : undefined} disabled={saving || unread}
            onChange={() => (visibility === 'team' ? share('private') : askShare())} />
        ) : <span data-sharing-state className="text-sm text-muted-foreground">{visibility === 'team' ? 'On' : 'Off'}</span>}
      </div>
      <p data-sharing-help className="mt-1 text-sm text-pretty text-muted-foreground">{help}</p>
    </section>
  )
  // The instructions under their title: the text, the engine's line, a failed read or the placeholder.
  const instructions = () => {
    if (s.body) {
      return (
        <article aria-labelledby="skill-instructions">
          <Markdown text={underTitle(s.body)} look="page" />
        </article>
      )
    }
    // The engine's own skill: its text isn't ours to print, and we don't write a stand-in for it.
    if (s.body === null) return <p className="text-base text-muted-foreground">{ENGINE_SKILL_LINE}</p>
    if (failed) return <LoadError what="the instructions" error={failed === 'unknown' ? undefined : failed} onRetry={retry} />
    return (
      <div role="status" aria-label="Loading the instructions" className="flex min-h-96 flex-col gap-3.5">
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

  const pages = references.length > 0 && settled && (
    <DetailSection title="Pages" gap="rows">
      <RailList className="gap-0.5">
        <li><RailRow mark={<RailIcon name="description" />} current={reference === undefined} hooks={{ 'data-skill-file': 'instructions' }} onClick={() => setPicked(null)}>Instructions</RailRow></li>
        {references.map(r => (
          <li key={r.path}><RailRow mark={<RailIcon name="description" />} current={reference === r} hooks={{ 'data-skill-file': r.path }} onClick={() => setPicked({ skill: key, path: r.path })}>{r.title}</RailRow></li>
        ))}
      </RailList>
    </DetailSection>
  )
  const rail = <>
    {pages}
    {!phone && sharingSection}
    <DetailSection title="About" gap="facts">
      <DetailFacts facts={[
        ...skillFacts(s).map(([label, value]) => ({ label, value })),
        ...(making === null ? [] : [{ label: 'Make images', value: IMAGE_MAKING_LABEL[making], action: <ImagesSetting making={making} /> }]),
      ]} />
    </DetailSection>
    {toolsOf.length > 0 && (
      <DetailSection title="Connectors it uses" gap="rows">
        <RailList>
          {toolsOf.map(t => (
            <li key={t.k}>
              <RailRow mark={<LogoTile k={t.k} size="sm" className="size-6.5 rounded-md" />} onClick={toolName(data.tools, t.k) === undefined ? undefined : () => openTool(t.k)}>{t.name}</RailRow>
            </li>
          ))}
        </RailList>
      </DetailSection>
    )}
    {usedBy.length > 0 && (
      <DetailSection title="Runs in" gap="rows">
        <RailList>
          {usedBy.map(r => <li key={r.id}><RailRow mark={<RailIcon name="event_repeat" />} onClick={() => go('routines')}>{r.name}</RailRow></li>)}
        </RailList>
      </DetailSection>
    )}
  </>

  return (
    <PluginPage>
      <PluginBack to="skills" />
      <PageHeader size="plugin" className="mt-8" title={skillTitle(s)}
        leading={(
          <span aria-hidden="true" className={cn('flex size-16 flex-none items-center justify-center rounded-plugin-card bg-card shadow-plugin-ring', locked && 'text-foreground-3')}>
            <Icon name={s.icon} size={30} />
          </span>
        )}
        description={keepUnitsTogether(skillLine(s))}
        actions={!locked && <>
          {canChange && (
            <Button variant="ghost" size="lg" data-skill-delete aria-label="Delete skill"
              // Cancel gives focus back here, also where a click doesn't focus a button.
              onClick={e => { rememberTrigger(e.currentTarget); deletion.ask() }}>
              Delete
            </Button>
          )}
          {/* Who may edit a shared skill. */}
          {mayEdit(s) && (
            <Button variant="outline" size="lg" aria-label="Edit in a task" onClick={() => newChat(editSkillPrompt(s.n))}>
              <Icon name="edit" size={18} />Edit
            </Button>
          )}
          {usable && (
            <Button size="lg" aria-label="Use in a task" onClick={() => newChat(`Use the "${s.n}" skill: `)}>
              <Icon name="chat_bubble" size={18} />Use
            </Button>
          )}
        </>} />

      {/* One layout from the first paint: the instructions' card and the side rail are always here, so nothing moves sideways when the instructions arrive. */}
      <DetailColumns className="mt-7.5 animate-plugin-rise" rail={rail} railLabel="About this skill">
        {/* On a phone, sharing comes first: it says whose tasks these instructions reach before the long read. */}
        {phone && sharingSection}
        <TryAsking questions={questions} onAsk={askExample} />
        <div className={cn(PANEL, 'px-5 pt-7.5 pb-9.5 sm:px-9')}>
          <div key={reference?.path ?? 'instructions'} className={picked === null ? undefined : 'animate-plugin-fade'}>
            <h2 id="skill-instructions" className="mb-5.5 text-window-title leading-7 font-medium tracking-doc-title wrap-anywhere">{reference?.title ?? 'Instructions'}</h2>
            {reference === undefined ? instructions() : (
              <article aria-labelledby="skill-instructions"><Markdown text={underTitle(reference.body, reference.title)} look="page" /></article>
            )}
          </div>
        </div>
      </DetailColumns>
      {deletion.question}
      {/* Sharing gives the whole team these instructions, so it asks first and names the saved version (the rev it sends). */}
      {sharing && (() => {
        const q = shareQuestion(s.n, sharing.saved)
        return (
          <Confirm label={q.title} title={q.title} action={q.action} tone="primary" onCancel={() => setSharing(null)} onConfirm={() => share('team', sharing.reviewed)}>{q.text}</Confirm>
        )
      })()}
    </PluginPage>
  )
}
