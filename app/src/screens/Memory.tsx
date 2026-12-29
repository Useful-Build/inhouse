// Memory: what the agent remembers for the team (#/memory) and for the person alone (#/memory/you). A memory is written and
// changed in a task; this page approves, rejects and forgets.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { agent } from '../agent'
import type { MemoryLine } from '../agent/types'
import { nowOf } from '../state/display'
import { useCtx, useUi } from '../state/store'
import type { MemoryOf } from '../state/store'
import { Button, CardGrid, Icon, IconButton, PluginPage, Segmented, Switch } from '../ui'
import { Confirm } from '../ui/fields'
import { ListGate } from '../ui/list-state'
import { ShowMore, useReveal } from '../ui/show-more'
import { LoadError } from '../ui/retry'
import { gateOf } from './list-gate'
import { memoryBy, newestFirst, previousWords, proposedBy, waitingWords, wordDiff } from './memory/words'
import { Count } from './plugin-card'
import { waitingList } from './settings/waiting-list'
import type { ShownMemory, WaitingState } from './settings/waiting-list'
import { tell } from './settings/write'
import { PluginsHeader } from './view-header'

const META = 'm-0 text-sm text-muted-foreground'
const WORDS = 'm-0 text-md leading-prose text-pretty whitespace-pre-wrap wrap-anywhere'
const STRUCK = 'text-muted-foreground line-through decoration-1'
/** The hairline is a ring, so a panel's own padding starts at its edge. */
const PANEL = 'rounded-3xl bg-card ring-1 ring-border'
/** Quiet until its row is pointed at or holds the keyboard; always there on a touch screen. */
const ACTS = 'absolute top-1/2 right-1.5 flex -translate-y-1/2 opacity-0 transition-opacity group-hover/line:opacity-100 group-has-focus-visible/line:opacity-100 pointer-coarse:static pointer-coarse:translate-y-0 pointer-coarse:opacity-100'

/** Forgets a line, and says so once it is saved; a refusal has the agent's own notice instead. */
function forget(key: string) {
  const { showToast, clearToast } = useUi.getState()
  const refused = (e: unknown) => console.warn('Inhouse: the change was not saved.', e)
  agent.forgetMemory(key, true).then(() => showToast("Forgotten. Inhouse won't use this any more.", { undo: () => { agent.forgetMemory(key, false).catch(refused); clearToast() } }), refused)
}

function Line({ l, own, mayChange, mayForget, approves, fresh, seen }: { l: MemoryLine; /** The reader's own memory. */ own: boolean; mayChange: boolean; mayForget: boolean; approves: boolean; /** Just approved here: it lights up once. */ fresh: boolean; seen: () => void }) {
  const now = nowOf()
  const newChat = useUi(s => s.newChat)
  const previous = approves && l.previous ? previousWords(l.previous, now) : null
  const row = useRef<HTMLLIElement>(null)
  // A list longer than the window: the words an admin just approved come into view.
  useEffect(() => { if (fresh) row.current?.scrollIntoView?.({ block: 'nearest' }) }, [fresh])
  return (
    <li ref={row} data-memory-line data-reveal tabIndex={-1} onAnimationEnd={e => { if (fresh && e.target === e.currentTarget) seen() }} className={cn('group/line relative -mx-3 flex scroll-my-10 items-baseline gap-x-4.5 gap-y-1 rounded-plugin-control px-3 py-2.25 transition-colors hover:bg-tile has-focus-visible:bg-tile dark:hover:bg-fill dark:has-focus-visible:bg-fill max-sm:flex-wrap', fresh && 'memory-flash')}>
      <div className="min-w-0 flex-1 text-md leading-normal text-pretty wrap-anywhere max-sm:basis-full">
        <p className="m-0">{l.text}</p>
        {previous && <p className={cn(META, 'mt-0.5')}>{previous.was} <span className="whitespace-nowrap">{previous.approved}</span></p>}
      </div>
      <span className="max-w-45 flex-none text-right text-sm text-muted-foreground transition-opacity group-hover/line:opacity-0 group-has-focus-visible/line:opacity-0 max-sm:grow max-sm:text-left pointer-coarse:opacity-100">{memoryBy(l, now, own)}</span>
      <span className={ACTS}>
        {mayChange && <IconButton icon="edit" size={18} label={`Change in a task: ${l.text}`} tip="Change in a task" onClick={() => newChat(`Change what you remember from "${l.text}" to `)} />}
        {mayForget && <IconButton icon="delete" size={18} label={`Forget: ${l.text}`} tip="Forget" onClick={() => forget(l.key)} />}
      </span>
    </li>
  )
}

/** The words that wait. A change marks its old and new ones, or shows both texts whole when that wouldn't read well. */
function ProposedWords({ l }: { l: MemoryLine }) {
  if (l.retiring === true) return <p className={WORDS}><del className={STRUCK}>{l.text}</del></p>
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
        : p.kind === 'old' ? <del className={STRUCK}>{p.text}</del>
          : <ins className="mx-px rounded-sm bg-brand-tint box-decoration-clone px-1.25 py-px font-medium text-brand-text no-underline">{p.text}</ins>}</span>)}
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
        <Button variant="ghost" className="text-foreground-3 hover:bg-fill" aria-label={`${w.reject}: ${w.about}`} disabled={busy} onClick={() => setAsked(l)}>{w.reject}</Button>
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
      <div className="mb-2.5 flex h-7 items-center px-0.5"><h2 id="memory-waiting" className="text-md font-medium">Waiting for you{' '}<Count n={state.facts.length} /></h2></div>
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
  const [fresh, setFresh] = useState<string | null>(null)
  const [waiting] = useState(() => waitingList({
    waitingMemory: () => agent.waitingMemory(),
    reviewMemory: (key, rev, approved) => agent.reviewMemory(key, rev, approved),
    refreshMemory: () => agent.refreshMemory(),
    toast: (text, opts) => showToast(text, opts),
    counts: setFresh,
  }))
  const state = useSyncExternalStore(waiting.subscribe, waiting.get)
  const decides = team && approves
  useEffect(() => { if (decides) void waiting.open() }, [decides, waiting])
  // Something saved or decided elsewhere (the agent in a task, another admin) while the page is open: the waiting list again.
  useEffect(() => (decides ? agent.onChanged(['memory'], () => void waiting.changed()) : undefined), [decides, waiting])

  const gate = gateOf(data, 'memory')
  const kept = (list: MemoryLine[]) => newestFirst(list.filter(l => !st.forgot[l.key]))
  const teams = kept(data.memory.team.flatMap(g => g.lines))
  const own = kept(data.memory.personal)
  const lines = team ? teams : own
  // A rule is placed by when it was proposed, so one approved just now can be past the first page.
  const paged = useReveal(lines, { resetKey: of, through: lines.findIndex(l => l.key === fresh) })
  const segment = (icon: string, label: string, n: number): ReactNode => (
    <span className="inline-flex items-center gap-1.5"><Icon name={icon} size={16} />{label}{gate.state === 'ready' && <span className="font-normal text-muted-foreground tabular-nums">{n}</span>}</span>
  )

  return (
    <PluginPage>
      <PluginsHeader view="memory" actions={saves && <Button size="lg" onClick={() => newChat(team ? 'Remember for the team that ' : 'Remember that I ')}><Icon name="add" size={18} />Add in a task</Button>} />
      <div className="mt-7 flex min-h-9">
        <Segmented<MemoryOf> label="Whose memory" value={of} onChange={v => patch({ memoryOf: v })} options={[
          ['team', segment('group', 'Team', teams.length)],
          ['you', segment('person', 'Only you', own.length)],
        ]} />
      </div>
      <div key={of} className="animate-in duration-240 fade-in-0 motion-reduce:animate-none">
        {decides && <Waiting state={state} decide={waiting.decide} retry={() => { void waiting.read() }} />}
        <div className="mt-7 flex flex-wrap items-start gap-7">
          <section aria-label={team ? 'Team memory' : 'Your memory'} className="min-w-0 grow-999 basis-130">
            <ListGate {...gate} what="what your Inhouse agent remembers">
              <div ref={paged.box} className={cn(PANEL, 'px-7.5 pt-4 pb-4.5 max-sm:px-5')}>
                {lines.length === 0 && <p role="status" className="m-0 py-10 text-center text-base text-pretty text-muted-foreground">{team ? 'Nothing saved yet. Tell Inhouse something in a task.' : learns ? 'Nothing saved yet. Tell Inhouse something in a task, or let it learn as you work.' : 'Nothing saved yet.'}</p>}
                {lines.length > 0 && (
                  <ul className="m-0 list-none p-0">
                    {paged.shown.map(l => <Line key={l.key} l={l} own={!team} mayChange={saves} mayForget={!team || approves} approves={approves} fresh={fresh === l.key} seen={() => setFresh(null)} />)}
                  </ul>
                )}
                <ShowMore of={paged} />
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
      </div>
    </PluginPage>
  )
}
