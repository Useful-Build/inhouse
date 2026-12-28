// Skills: the list, and each skill's own page (#/skills/<name>).
import { agent, demo } from '../agent'
import { keepUnitsTogether } from '../agent/clock'
import { stageLocked } from '../state/derive'
import { display, nowOf } from '../state/display'
import { fmtDay, fmtDayWord, fmtTime } from '../lib/format'
import { skillBySlug, skillSlugs, useCtx, useUi } from '../state/store'
import type { SkillTab } from '../state/store'
import type { BrandSkillVisibility, SkillDef } from '../agent'
import { ENGINE_SKILL_LINE } from '../../shared/protocol/skill-page'
import { useState } from 'react'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { Button, CardGrid, EmptyState, Icon, IconTile, LogoTile, Page, PageHeader, SectionHeader, Switch } from '../ui'
import { Select } from '../ui/select-field'
import { PluginsHeader } from './view-header'
import { Confirm, SearchBox } from '../ui/fields'
import { DetailColumns, DetailFacts, DetailSection, TryAsking } from '../ui/detail'
import { Disclosures } from '../ui/disclosures'
import { LoadError } from '../ui/retry'
import { GiveQuestion } from './settings/GiveQuestion'
import { useSkillRead } from './skill-read'
import { mayUse, sharingHelp, sharingLabel, sharingOf, shareQuestion } from './skill-sharing'
import { rememberTrigger } from '../ui/dialogs'
import { Markdown } from './chat/markdown'
import { ListGate } from '../ui/list-state'
import { gateOf } from './list-gate'
import { toolName } from '../shell/tool-route'

const SECTION_HEAD = 'mb-1.5'
const SHOW: Record<SkillTab, string> = { all: 'All skills', team: 'Built-in', mine: 'By your team' }
const SHOWS = Object.keys(SHOW) as SkillTab[]
/** What a new chat starts with to make a skill: the agent's Skill Creator takes it from there. */
export const CREATE_SKILL_PROMPT = 'Create a skill that '
/** What a brand skill's "Edit in a task" starts with. */
export const editSkillPrompt = (name: string) => `Change the "${name}" skill: `
/** Who made a brand skill, as its row and page say it ("Made by Sam Mercer"). */
export const madeBy = (s: SkillDef) => `Made by ${s.by.replace(/, in a task$/, '')}`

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
  const tab = useUi(s => s.skillTab)
  const patch = useUi(s => s.patch)
  const newChat = useUi(s => s.newChat)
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
      <PluginsHeader view="skills" />
      <div className="mt-5.5 flex flex-wrap gap-2.5">
        <SearchBox value={query} onChange={setQuery} placeholder="Search skills" label="Search skills" className="basis-55" />
        <Select label="Show skills" value={SHOW[tab]} options={SHOWS.map(k => SHOW[k])} onChange={v => patch({ skillTab: SHOWS.find(k => SHOW[k] === v)! })} minWidth={140} />
        {/* The agent's Skill Creator makes it with the person in a new chat, and saves it for the whole team. */}
        <Button size="lg" onClick={() => newChat(CREATE_SKILL_PROMPT)}><Icon name="add" size={18} />Create a skill</Button>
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
          return (
            <div key={key} className="relative flex items-start gap-3.5 rounded-xl p-3 hover:bg-card">
              <IconTile icon={s.icon} iconSize={22} size="xl" tone={locked ? 'locked' : s.need === 2 && S === 2 ? 'brand' : 'ink'} />
              <div className="min-w-0 flex-1">
                <div className={`flex items-center gap-2 text-md font-strong ${locked ? 'text-foreground-3' : ''}`}>
                  {/* The name opens the skill's page; its tap area covers the whole row. */}
                  <button type="button" data-skill-open onClick={() => openSkill(slugs.get(s)!)} className="min-w-0 text-left after:absolute after:inset-0 after:rounded-xl">{s.n}</button>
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
      {suggestions.length > 0 && <>
      <Separator className="mt-4.5 mb-4 bg-border" />
      <SectionHeader title={data.skillSuggestionsTitle ?? 'Suggested for you'} className={SECTION_HEAD} />
      <CardGrid size="lg" variant="rows">
        {suggestions.map(s => {
          // A suggestion is made like any other skill: the Skill Creator, in a new chat, with its description as the ask.
          const create = () => newChat(`${CREATE_SKILL_PROMPT}${s.d.charAt(0).toLowerCase()}${s.d.slice(1)}`)
          return (
            <div key={suggestKey(s.n)} className="flex items-start gap-3.5 rounded-xl p-3">
              <IconTile icon={s.icon} iconSize={22} size="xl" tone="outline" />
              <div className="min-w-0 flex-1">
                <div className="text-md font-strong">{s.n}</div>
                <div className="text-sm text-pretty text-muted-foreground">{keepUnitsTogether(s.d)}</div>
              </div>
              <Button variant="outline" onClick={create} className="flex-none self-center">Create</Button>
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

/** When it last changed, as "About" says it: "Today" or "Nov 20". */
const changedDay = (at: NonNullable<SkillDef['updatedAt']>): string => {
  const d = display()
  return fmtDayWord(at, nowOf(), d) === 'today' ? 'Today' : fmtDay(at, d)
}

/** The "About" rows of a skill's page. */
export function skillFacts(s: SkillDef): [string, string][] {
  const maker = s.by.replace(/, in a task$/, '')
  const facts: [string, string][] = [['Made by', s.mine ? maker : s.by]]
  // A brand skill: its maker and admins change it in a task, or admins only once the maker's data is deleted. Inhouse's built-in skills: only Inhouse changes them.
  facts.push(['Who can change it', !s.mine ? 'Inhouse' : maker === 'a former member' ? 'Admins' : `${s.madeByMe === true ? 'You' : maker} and admins`])
  if (s.updatedAt) facts.push(['Changed', changedDay(s.updatedAt)])
  if (s.used) facts.push(['Used', s.used])
  return facts
}

/** The agent's read of a skill's instructions, as one function for the page's whole life (the hook's effect depends on it). */
const loadSkillOf = (name: string) => agent.loadSkill(name)

const ROW = 'flex min-h-9 w-full items-center gap-2.5 text-left text-base text-foreground-2'
const ROW_BUTTON = cn(ROW, '-mx-2 w-auto self-stretch rounded-xl px-2 transition-colors hover:bg-fill hover:text-foreground')

/** A skill's page: what it's for, questions to try, its instructions and the facts beside them. */
export function SkillPage() {
  const ctx = useCtx()
  const { agent: st, data } = ctx
  const key = useUi(s => s.skillKey)
  const go = useUi(s => s.go)
  const openTool = useUi(s => s.openTool)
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
  const usable = mayUse(s)
  // An older server sends one `example` and no list.
  const questions = locked || !usable ? [] : s.examples ?? (s.example ? [s.example] : [])
  const toolsOf = (s.tools ?? []).map(k => ({ k, name: data.tools.details[k]?.name ?? data.tools.catalog.find(c => c.k === k)?.name ?? k }))
  const usedBy = (s.routines ?? []).flatMap(id => data.routines.filter(r => r.id === id && !st.routinesDeleted[r.id] && !(r.inChat && stageLocked(ctx, r.need))))
  const references = s.references ?? []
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
          <Markdown text={s.body} look="page" />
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

  const rail = <>
    {!phone && sharingSection}
    <DetailSection title="About">
      <DetailFacts facts={skillFacts(s).map(([label, value]) => ({ label, value }))} />
    </DetailSection>
    {toolsOf.length > 0 && (
      <DetailSection title="Connectors it uses">
        <ul className="flex flex-col">
          {toolsOf.map(t => {
            const row = <><LogoTile k={t.k} size="sm" />{t.name}</>
            return (
              <li key={t.k} className="flex flex-col">
                {toolName(data.tools, t.k) === undefined
                  ? <span className={ROW}>{row}</span>
                  : <button type="button" onClick={() => openTool(t.k)} className={ROW_BUTTON}>{row}</button>}
              </li>
            )
          })}
        </ul>
      </DetailSection>
    )}
    {usedBy.length > 0 && (
      <DetailSection title="Runs in">
        <ul className="flex flex-col">
          {usedBy.map(r => (
            <li key={r.id} className="flex flex-col">
              <button type="button" onClick={() => go('routines')} className={ROW_BUTTON}>
                <Icon name="event_repeat" size={18} className="text-muted-foreground" />{r.name}
              </button>
            </li>
          ))}
        </ul>
      </DetailSection>
    )}
  </>

  return (
    <Page className="pt-4.5">
      <Button variant="quiet" onClick={() => go('skills')} className="gap-1">
        <Icon name="arrow_back" size={17} />Skills
      </Button>
      <PageHeader className="mt-4 items-start" title={s.n}
        leading={(
          <span aria-hidden="true" className={cn('flex size-16 flex-none items-center justify-center rounded-2xl border border-border bg-card shadow-card', locked && 'text-foreground-3')}>
            <Icon name={s.icon} size={30} />
          </span>
        )}
        description={keepUnitsTogether(s.d)}
        actions={!locked && <>
          {canChange && (
            <Button variant="ghost" size="lg" data-skill-delete aria-label="Delete skill"
              // Cancel gives focus back here, also where a click doesn't focus a button.
              onClick={e => { rememberTrigger(e.currentTarget); setDeleting(true) }}>
              Delete
            </Button>
          )}
          {/* Who may edit a shared skill. */}
          {mayEdit && (
            <Button variant="outline" size="lg" aria-label="Edit in a task" onClick={() => newChat(editSkillPrompt(s.n))}>
              <Icon name="edit" size={17} />Edit
            </Button>
          )}
          {usable && (
            <Button size="lg" aria-label="Use in a task" onClick={() => newChat(`Use the "${s.n}" skill: `)}>
              <Icon name="chat_bubble" size={17} />Use
            </Button>
          )}
        </>} />

      {/* One layout from the first paint: the instructions' card and the side rail are always here, so nothing moves sideways when the instructions arrive. */}
      <DetailColumns className="mt-7" rail={rail} railLabel="About this skill">
        {/* On a phone, sharing comes first: it says whose tasks these instructions reach before the long read. */}
        {phone && sharingSection}
        <TryAsking questions={questions} onAsk={q => { void ask(`Use the "${s.n}" skill: ${q}`) }} />
        <div className="rounded-3xl border border-border bg-card px-5 pt-7 pb-9 shadow-card sm:px-9">
          <h2 id="skill-instructions" className="mb-5 text-2xl font-medium">Instructions</h2>
          {instructions()}
        </div>
        {references.length > 0 && settled && (
          <section aria-labelledby="skill-references">
            <h2 id="skill-references" className="px-1 pb-3 text-base font-medium text-foreground-3">References<span className="font-normal">{'\u00a0·\u00a0'}{references.length}</span></h2>
            <div className="rounded-3xl border border-border bg-card shadow-card">
              <Disclosures label="References" items={references.map(r => ({
                id: r.path, title: r.title, hint: r.path, content: () => <Markdown text={r.body} look="page" />,
              }))} />
            </div>
          </section>
        )}
      </DetailColumns>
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
