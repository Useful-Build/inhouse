// Day one: the setup steps on the left (connect the store, its first check, the team), with the button on the step to do;
// on the right an example of a morning (three cards and the checks the store gets), then a few questions that need no
// tools.
import { adminNames, askAdmins } from '@/lib/admins'
import { PROBLEM_KEYS, PROBLEM_KINDS } from '../../../../shared/contract/today-kinds'
import { TOPICS } from '../../../../shared/picks'
import { useCtx, useUi } from '../../../state/store'
import { STORE, stepsLeft, stepsLeftText, type SetupStep } from '../../../state/today'
import { chipText } from '../../../state/today-scene'
import { cn } from '@/lib/utils'
import { FinishSetup } from '../NoCards'
import { Bar, BandTag, Eyebrow, Ghost, Slab, Tag } from './parts'

/** "Try asking": the no-tools questions, the board's three. */
const TRIES = [TOPICS.about.question, TOPICS.setup.question, TOPICS.brand.question]

export function First({ steps, connects, storeName, nextLabel, setupHidden, onHideSetup, onShowSetup, onAsk }: {
  steps: SetupStep[]; connects: boolean; storeName: string; nextLabel: string; setupHidden: boolean; onHideSetup: () => void; onShowSetup: () => void
  onAsk: (question: string) => void
}) {
  const ctx = useCtx()
  const { openTool, openSettings } = useUi.getState()
  // Hidden checklist: the way back, then the questions.
  if (setupHidden) {
    return (
      <div className="flex flex-col items-center">
        <FinishSetup left={stepsLeft(steps)} onShow={onShowSetup} />
        <TryAsking onAsk={onAsk} />
      </div>
    )
  }
  // The step to do now: the first not done that a person can do (the check runs on its own).
  const current = steps.find(s => s.state !== 'done' && s.key !== 'check')?.key
  return (
    <>
      <div className="grid grid-cols-1 items-stretch gap-5 @3xl:grid-cols-2">
        <Slab label="Setup" data-setup className="px-6 pt-5.5 pb-2.5">
          <div className="flex items-center gap-3">
            <Eyebrow>GET READY</Eyebrow>
            <span className="text-note text-muted-foreground tabular-nums">{stepsLeftText(stepsLeft(steps))}</span>
            <button type="button" data-hide-setup onClick={onHideSetup}
              className="-my-1.5 -mr-1.5 flex h-7 items-center rounded-md px-1.5 text-note text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">Hide setup</button>
          </div>
          <ol className="m-0 mt-2.5 list-none p-0">
            {steps.map((s, i) => {
              const done = s.state === 'done'
              const isCur = s.key === current
              const button = !done && s.key === 'store' && s.state === 'todo' && connects ? { label: `Connect ${storeName}`, primary: true, go: () => openTool(STORE) }
                : !done && s.key === 'team' ? { label: 'Invite people', primary: false, go: () => openSettings('team-members') } : null
              return (
                <li key={s.key} data-setup-step={s.key} data-state={s.state} className={cn('flex items-start gap-3.5 py-3.5', i > 0 && 'border-t border-border')}>
                  <span aria-hidden="true" className={cn('grid size-7 flex-none place-items-center rounded-full text-sm font-semibold tabular-nums',
                    done ? 'bg-brand-tint text-brand-text' : isCur ? 'bg-primary text-primary-foreground' : 'border border-input text-foreground-3')}>
                    {done ? '✓' : i + 1}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={cn('flex items-center gap-2 text-md font-medium', done ? 'text-muted-foreground' : 'text-foreground')}>
                      {s.title}
                      {done && <span className="sr-only">(done)</span>}
                      {s.optional && <span className="inline-flex h-5 items-center rounded-full border border-input px-1.75 text-2xs font-semibold text-muted-foreground">Optional</span>}
                    </span>
                    <span className="mt-0.75 block text-sm text-muted-foreground">{s.text}</span>
                    {s.key === 'store' && s.state === 'todo' && !connects && <span data-setup-note className="mt-0.75 block text-sm text-foreground-2">{askAdmins(adminNames(ctx.data.people.members), `connect ${storeName}`)}</span>}
                    {button && (
                      <button type="button" onClick={button.go}
                        className={cn('mt-2.5 h-8.5 rounded-full px-3.5 font-semibold transition',
                          button.primary ? 'bg-primary text-primary-foreground hover:opacity-90' : 'border border-input bg-transparent text-foreground hover:bg-accent')}>
                        {button.label}
                      </button>
                    )}
                  </span>
                  <span className="flex-none pt-1.25 text-note text-muted-foreground">{done ? 'Done' : s.note}</span>
                </li>
              )
            })}
          </ol>
        </Slab>
        <Slab label="What a morning looks like" className="overflow-hidden px-6 pt-5.5 pb-5">
          <div className="flex items-center gap-3">
            <Eyebrow className="uppercase">{nextLabel}</Eyebrow>
            <Tag tone="neutral" caps={false}>Example</Tag>
          </div>
          <h2 className="m-0 mt-3 text-scene-figure leading-tight font-semibold tracking-stat">Each morning I read your store and put what needs you here.</h2>
          <div aria-hidden="true" className="scene-example relative mt-4 h-44.5">
            <Ghost className="scene-example-left absolute top-2.5 left-1/2 -ml-23.75 h-35 w-47.5 p-3.5 opacity-55">
              <div className="h-4.5 w-13 rounded-bar bg-warning-tint" /><Bar className="mt-3 h-3 w-4/5" /><Bar className="mt-1.75 h-2.25 w-14/25" /><Bar className="mt-7.5 h-4 w-23/50" />
            </Ghost>
            <Ghost className="scene-example-right absolute top-2.5 left-1/2 -ml-23.75 h-35 w-47.5 p-3.5 opacity-55">
              <div className="h-4.5 w-13 rounded-bar bg-fill" /><Bar className="mt-3 h-3 w-37/50" /><Bar className="mt-1.75 h-2.25 w-3/5" /><Bar className="mt-7.5 h-4 w-2/5" />
            </Ghost>
            <Ghost className="absolute top-0 left-1/2 -ml-28.75 h-41.5 w-57.5 p-4">
              <BandTag tone="destructive">NOW</BandTag>
              <div className="mt-2.5 text-md leading-card font-semibold">Paid orders still not shipped</div>
              <div className="mt-1 text-xs text-muted-foreground">8 orders waiting over 3 days</div>
              <div className="mt-3.5 text-scene-figure font-semibold tabular-nums">$1,235.94</div>
            </Ghost>
          </div>
          <ul aria-label="What the morning check looks for" className="m-0 mt-1 flex list-none flex-wrap gap-1.5 p-0">
            {PROBLEM_KEYS.map(k => <li key={k} className="inline-flex h-6.5 items-center rounded-full bg-muted px-2.5 text-note text-foreground-3">{PROBLEM_KINDS[k].name}</li>)}
          </ul>
        </Slab>
      </div>
      <TryAsking onAsk={onAsk} />
    </>
  )
}

/** "Try asking": the questions that need no tools, each put in the composer for the person to send. */
function TryAsking({ onAsk }: { onAsk: (question: string) => void }) {
  return (
    <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
      <span className="mr-1 text-sm text-muted-foreground">Try asking</span>
      {TRIES.map(q => (
        <button key={q} type="button" data-try={q} onClick={() => onAsk(q)} aria-label={q}
          className="h-8.5 rounded-full border border-input bg-card px-3.5 text-sm text-foreground-2 transition-colors hover:bg-accent">{chipText(q)}</button>
      ))}
    </div>
  )
}
