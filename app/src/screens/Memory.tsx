// Memory: what the agent remembers for the team (#/memory) and for the person alone (#/memory/you). A memory is written and
// changed in a task; this page approves, rejects and forgets.
import { useEffect, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { agent } from '../agent'
import type { MemoryLine } from '../agent/types'
import { fmtMarkerTime } from '../lib/format'
import { display, nowOf } from '../state/display'
import { useCtx, useUi } from '../state/store'
import type { MemoryOf } from '../state/store'
import { Button, CardGrid, Icon, IconButton, Page, SectionHeader, Segmented, Switch } from '../ui'
import { Confirm } from '../ui/fields'
import { ListGate } from '../ui/list-state'
import { LoadError } from '../ui/retry'
import { gateOf } from './list-gate'
import { memoryBy, newestFirst, proposedBy, waitingWords, wordDiff } from './memory/words'
import { waitingList } from './settings/waiting-list'
import type { ShownMemory, WaitingState } from './settings/waiting-list'
import { tell } from './settings/write'
import { PluginsHeader } from './view-header'

const META = 'm-0 text-sm text-muted-foreground'
const WORDS = 'm-0 text-md leading-prose text-pretty whitespace-pre-wrap wrap-anywhere'
const PANEL = 'rounded-3xl border border-border bg-card'
/** Quiet until its row is pointed at or holds the keyboard; always there on a touch screen. */
const ACTS = 'absolute top-1/2 right-2 flex -translate-y-1/2 opacity-0 transition-opacity group-hover/line:opacity-100 group-has-focus-visible/line:opacity-100 pointer-coarse:static pointer-coarse:translate-y-0 pointer-coarse:opacity-100'

/** Forgets a line, and says so once it is saved; a refusal has the agent's own notice instead. */
function forget(key: string) {
  const { showToast, clearToast } = useUi.getState()
  const refused = (e: unknown) => console.warn('Inhouse: the change was not saved.', e)
  agent.forgetMemory(key, true).then(() => showToast("Forgotten. Your Inhouse agent won't use this any more.", { undo: () => { agent.forgetMemory(key, false).catch(refused); clearToast() } }), refused)
}

function Line({ l, mayChange, mayForget, approves }: { l: MemoryLine; mayChange: boolean; mayForget: boolean; approves: boolean }) {
  const now = nowOf()
  const newChat = useUi(s => s.newChat)
  const previous = approves ? l.previous : undefined
  return (
    <li data-memory-line className="group/line relative flex items-baseline gap-x-4.5 gap-y-1 rounded-xl px-3 py-2.25 hover:bg-accent has-focus-visible:bg-accent max-sm:flex-wrap">
      <div className="min-w-0 flex-1 text-md text-pretty wrap-anywhere max-sm:basis-full">
        <p className="m-0">{l.text}</p>
        {previous && <p className={cn(META, 'mt-0.5')}>{`Before: ${previous.text} · Approved by ${previous.approvedBy}, ${fmtMarkerTime(previous.at, now, display())}`}</p>}
      </div>
      <span className="max-w-45 flex-none text-right text-sm text-muted-foreground transition-opacity group-hover/line:opacity-0 group-has-focus-visible/line:opacity-0 max-sm:grow max-sm:text-left pointer-coarse:opacity-100">{memoryBy(l, now)}</span>
      <span className={ACTS}>
        {mayChange && <IconButton icon="edit" size={18} label={`Change in a task: ${l.text}`} tip="Change in a task" onClick={() => newChat(`Change what you remember from "${l.text}" to `)} />}
        {mayForget && <IconButton icon="delete" size={18} label={`Forget: ${l.text}`} tip="Forget" onClick={() => forget(l.key)} />}
      </span>
    </li>
  )
}

/** The words that wait. A change marks its old and new ones, or shows both texts whole when that wouldn't read well. */
function ProposedWords({ l }: { l: MemoryLine }) {
  if (l.retiring === true) return <p className={cn(WORDS, 'text-foreground-3')}><del>{l.text}</del></p>
  if (l.proposed === undefined) return <p className={WORDS}>{l.text}</p>
  const parts = wordDiff(l.text, l.proposed)
  if (parts === null) return (
    <dl className="m-0 grid gap-2">
      <div><dt className={META}>Before</dt><dd className={cn(WORDS, 'text-foreground-3')}>{l.text}</dd></div>
      <div><dt className={META}>After</dt><dd className={WORDS}>{l.proposed}</dd></div>
    </dl>
  )
  return <>
    {/* A screen reader may not say which words are struck, so it hears both texts instead. */}
    <p className="sr-only">{`Before: ${l.text} After: ${l.proposed}`}</p>
    <p aria-hidden="true" className={WORDS}>
      {parts.map((p, i) => <span key={i}>{i > 0 && ' '}{p.kind === 'same' ? p.text
        : p.kind === 'old' ? <del className="text-foreground-3">{p.text}</del>
          : <ins className="rounded-md bg-brand-tint box-decoration-clone px-1 font-medium text-brand-text no-underline">{p.text}</ins>}</span>)}
    </p>
  </>
}

/** One thing that waits. Its buttons send the revision it was drawn at. */
function WaitingCard({ l, busy, decide }: { l: ShownMemory; busy: boolean; decide: (key: string, rev: number, approved: boolean) => void }) {
  // Held as it was asked, so a question opened on one proposal never decides a newer one.
  const [asked, setAsked] = useState<ShownMemory | null>(null)
  const w = waitingWords(l)
  return (
    <article data-waiting={l.key} className={cn(PANEL, 'flex flex-col justify-between gap-4 p-4.5')}>
      <div>
        <p className={cn(META, 'mb-1.5')}>{w.kind}</p>
        <ProposedWords l={l} />
        <p className={cn(META, 'mt-1.5')}>{proposedBy(l, nowOf())}</p>
        {l.changed && <p className="m-0 mt-0.5 text-sm text-warning-text">Changed since you opened this</p>}
        {l.note !== undefined && <p className="m-0 mt-0.5 text-sm text-warning-text">{l.note}</p>}
      </div>
      <div className="flex gap-2">
        <Button aria-label={`${w.approve}: ${w.about}`} disabled={busy} onClick={() => decide(l.key, l.rev, true)}>{w.approve}</Button>
        <Button variant="ghost" aria-label={`${w.reject}: ${w.about}`} disabled={busy} onClick={() => setAsked(l)}>{w.reject}</Button>
      </div>
      {asked && (
        <Confirm label={waitingWords(asked).ask.title} title={waitingWords(asked).ask.title} action={waitingWords(asked).reject} onCancel={() => setAsked(null)} onConfirm={() => { decide(asked.key, asked.rev, false); setAsked(null) }}>
          {waitingWords(asked).ask.text}
        </Confirm>
      )}
    </article>
  )
}

/** What waits for an admin's OK. Nothing waiting, not read yet or refused: no section. */
function Waiting({ state, decide, retry }: { state: WaitingState; decide: (key: string, rev: number, approved: boolean) => void; retry: () => void }) {
  if (state.status === 'failed') return <LoadError what="what's waiting for you" onRetry={retry} busy={state.reading} />
  if (state.facts.length === 0) return null
  return (
    <section aria-labelledby="memory-waiting" className="mt-6.5">
      <SectionHeader id="memory-waiting" title="Waiting for you" count={state.facts.length} className="mb-2.5" />
      <CardGrid className="gap-3">
        {state.facts.map(l => <WaitingCard key={l.key} l={l} busy={state.deciding.has(l.key)} decide={decide} />)}
      </CardGrid>
    </section>
  )
}

function About({ title, icon, control, children }: { title: string; icon?: string; control?: ReactNode; children: ReactNode }) {
  return (
    <section>
      <div className="flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-1.5 text-md font-medium">{icon && <Icon name={icon} size={16} />}{title}</h2>
        {control}
      </div>
      <p className={cn(META, 'mt-1 leading-prose text-pretty')}>{children}</p>
    </section>
  )
}

export function Memory() {
  const { agent: st, data } = useCtx()
  const of = useUi(s => s.memoryOf)
  const { patch, newChat, showToast } = useUi.getState()
  const me = useSyncExternalStore(agent.subscribe, agent.me)
  const team = of === 'team'
  const approves = me?.can.approveMemory === true
  const learns = st.toggles['m:learn'] ?? true
  // With learning off the agent refuses to save or change anything about the person, so nothing here offers it.
  const saves = team || learns

  // What the agent saved since the app started isn't in the first read.
  useEffect(() => { agent.refreshMemory().catch(() => undefined) }, [of])
  const [waiting] = useState(() => waitingList({
    waitingMemory: () => agent.waitingMemory(),
    reviewMemory: (key, rev, approved) => agent.reviewMemory(key, rev, approved),
    refreshMemory: () => agent.refreshMemory(),
    toast: (text, opts) => showToast(text, opts),
  }))
  const state = useSyncExternalStore(waiting.subscribe, waiting.get)
  const decides = team && approves
  useEffect(() => { if (decides) void waiting.open() }, [decides, waiting])
  // Something saved or decided elsewhere (the agent in a task, another admin) while the page is open: the waiting list again.
  useEffect(() => (decides ? agent.onChanged(['memory'], () => void waiting.changed()) : undefined), [decides, waiting])

  const gate = gateOf(data, 'memory')
  const kept = (lines: MemoryLine[]) => newestFirst(lines.filter(l => !st.forgot[l.key]))
  const teamGroups = data.memory.team.map(g => ({ ...g, lines: kept(g.lines) })).filter(g => g.lines.length > 0)
  const own = kept(data.memory.personal)
  const groups = team ? teamGroups : own.length > 0 ? [{ group: '', lines: own }] : []
  const segment = (icon: string, label: string, n: number): ReactNode => (
    <span className="inline-flex items-center gap-1.5"><Icon name={icon} size={16} />{label}{gate.state === 'ready' && <span className="font-normal text-muted-foreground tabular-nums">{n}</span>}</span>
  )

  return (
    <Page>
      <PluginsHeader view="memory" />
      <div className="mt-5.5 flex flex-wrap items-center justify-between gap-2.5">
        <Segmented<MemoryOf> label="Whose memory" value={of} onChange={v => patch({ memoryOf: v })} options={[
          ['team', segment('group', 'Team', teamGroups.reduce((n, g) => n + g.lines.length, 0))],
          ['you', segment('person', 'Only you', own.length)],
        ]} />
        {saves && <Button size="lg" onClick={() => newChat(team ? 'Remember for the team that ' : 'Remember that I ')}><Icon name="add" size={18} />Add in a task</Button>}
      </div>
      {decides && <Waiting state={state} decide={waiting.decide} retry={() => { void waiting.read() }} />}
      <div className="mt-6.5 flex flex-wrap items-start gap-7">
        <section aria-label={team ? 'Team memory' : 'Your memory'} className="min-w-0 grow-999 basis-100">
          <ListGate {...gate} what="what your Inhouse agent remembers">
            <div className={cn(PANEL, 'px-4.5 py-4')}>
              {groups.length === 0 && <p role="status" className="my-10 text-center text-base text-pretty text-foreground-3">{team ? 'Nothing saved yet. Tell Inhouse something in a task.' : learns ? 'Nothing saved yet. Tell Inhouse something in a task, or let it learn as you work.' : 'Nothing saved yet.'}</p>}
              {groups.map((g, i) => (
                <div key={g.group}>
                  {groups.length > 1 && <h2 className={cn('px-3 pb-1 text-sm font-medium text-foreground-3', i > 0 && 'pt-5')}>{g.group}</h2>}
                  <ul className="m-0 list-none p-0">
                    {g.lines.map(l => <Line key={l.key} l={l} mayChange={saves} mayForget={!team || approves} approves={approves} />)}
                  </ul>
                </div>
              ))}
            </div>
          </ListGate>
        </section>
        <aside aria-label="About this memory" className="flex grow basis-64 flex-col gap-7 pt-1.5">
          {team
            ? <About title="Shared with everyone">These apply to the whole team's tasks. A new one, or a change, counts once an admin approves it.</About>
            : <>
              <About title="Learn from my tasks" control={<Switch on={learns} label="Learn from my tasks" onChange={() => tell(agent.setToggle('m:learn', !learns))} />}>
                {learns ? 'Inhouse saves your preferences as you work together.' : 'Off. Inhouse saves nothing new about you. What it already knows still counts.'}
              </About>
              <About title="Only you can see this" icon="lock">Teammates and admins can't read your personal memory.</About>
            </>}
          <About title="How it works">Each memory is a sentence or two in plain words, up to 500 characters. You add and change them in a task.</About>
        </aside>
      </div>
    </Page>
  )
}
