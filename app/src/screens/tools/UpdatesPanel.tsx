// Check for updates on the Connectors list: its button, and the panel that says how the check is going, then what it found.
import { useEffect, useRef } from 'react'
import { cn } from '@/lib/utils'
import { Spinner } from '@/components/ui/spinner'
import type { Instant, ToolsData } from '../../agent/types'
import { fmtDay, fmtDayWord, fmtTime } from '../../lib/format'
import { display, nowOf } from '../../state/display'
import { useUi } from '../../state/store'
import { Button, Icon, IconButton } from '../../ui'
import { TAP } from '../../ui/fields'
import { ToolMark } from './page/ToolMark'
import { BusyLabel } from './page/BusyLabel'
import { iconOf } from './page/icon-src'
import { whenOf } from './page/view'
import { lineOf, summaryOf } from './update-words'
import { checkAgain, checkForUpdates, closeUpdates, isChecking } from './updates'
import type { UpdateRun } from './updates'

/** Under a minute old is "just now". */
const FRESH_MS = 60_000
const agoOf = (at: Instant): string => {
  const now = nowOf()
  if (now - at.ms < FRESH_MS) return 'just now'
  const d = display()
  return whenOf(fmtDayWord(at, now, d) === 'today' ? 'today' : fmtDay(at, d), fmtTime(at, d))
}
const CHECK_BUTTON = 'data-check-updates'

export function CheckForUpdates({ run }: { run: UpdateRun | null }) {
  const busy = isChecking(run)
  // Never `disabled` while it runs: it would drop the focus of whoever pressed it. A second press does nothing.
  return (
    <Button variant="ghost" className="h-8.5 gap-1.75 text-base font-normal text-foreground hover:bg-fill" {...{ [CHECK_BUTTON]: true }} aria-disabled={busy || undefined} onClick={() => { void checkForUpdates() }}>
      {busy ? <Spinner aria-hidden="true" className="size-4.5" /> : <Icon name="refresh" size={18} />}{busy ? 'Checking' : 'Check for updates'}
    </Button>
  )
}

export function UpdatesPanel({ run, details }: { run: UpdateRun | null; details: ToolsData['details'] }) {
  const go = useUi(s => s.go)
  const showToast = useUi(s => s.showToast)
  const phone = useUi(s => s.phone)
  const panel = useRef<HTMLElement>(null)
  // Set by Try again: its row may be gone once it answers, and the focus with it.
  const refocus = useRef(false)
  useEffect(() => {
    if (!refocus.current || run === null || run.busy.size > 0) return
    refocus.current = false
    if (document.activeElement === null || document.activeElement === document.body) panel.current?.focus({ preventScroll: true })
  }, [run])
  const words = run === null ? null : summaryOf(run, run.finishedAt === null ? '' : agoOf(run.finishedAt))
  const again = async (id: string, name: string) => {
    refocus.current = true
    const o = await checkAgain(id)
    if (o?.kind === 'checked' && lineOf(o) === null) showToast(o.changes === undefined ? `${name} answered.` : `${name} answered. No changes.`)
  }
  const done = run === null ? 0 : run.ids.filter(id => run.outcomes[id] !== undefined).length
  // Each tool's line as it lands: the slowest never holds the others up.
  const rows = run === null ? [] : run.ids.flatMap(id => {
    const line = run.outcomes[id] && lineOf(run.outcomes[id])
    const d = details[id]
    return line && d ? [{ id, line, d }] : []
  })
  return (
    <>
      {/* Always here, so its changes are heard: that a check began, then how it ended. Each step isn't said. */}
      <p role="status" className="sr-only">{run === null || words === null ? '' : run.finishedAt === null ? 'Checking your connectors' : `${words.title}. ${words.text}`}</p>
      {run !== null && words !== null && (
        <section ref={panel} tabIndex={-1} aria-label="Check for updates" data-updates={run.finishedAt === null ? 'checking' : 'done'}
          className="mt-3.5 animate-in overflow-hidden rounded-3xl border border-border bg-card duration-240 fade-in-0 focus-visible:outline-none motion-reduce:animate-none">
          <div className="flex items-center gap-3.5 py-3.5 pr-3 pl-5">
            <div className="min-w-0 flex-1">
              <h2 className="text-base font-medium">{words.title}</h2>
              {words.text && <p className="text-sm text-pretty text-muted-foreground">{words.text}</p>}
            </div>
            {run.finishedAt !== null && (
              <IconButton icon="close" label="Close results" tip={false} size={18} className={cn('flex-none rounded-plugin-small text-muted-foreground hover:bg-fill hover:text-foreground', phone && TAP)}
                onClick={() => { closeUpdates(); document.querySelector<HTMLElement>(`[${CHECK_BUTTON}]`)?.focus({ preventScroll: true }) }} />
            )}
          </div>
          {run.finishedAt === null && (
            <div role="progressbar" aria-label="Connectors checked" aria-valuemin={0} aria-valuemax={run.ids.length} aria-valuenow={done} className="h-0.5 bg-fill">
              <div className="h-full origin-left bg-brand transition-transform duration-400 motion-reduce:transition-none" style={{ transform: `scaleX(${done / run.ids.length || 0.02})` }} />
            </div>
          )}
          {rows.length > 0 && (
            <ul>
              {rows.map(({ id, line, d }) => {
                const asking = run.busy.has(id)
                return (
                  <li key={id} data-update-row={id} className="flex animate-in items-center gap-3 border-t border-border py-2.5 pr-3.5 pl-5 duration-240 fade-in-0 motion-reduce:animate-none">
                    <ToolMark name={d.name} logo={d.connection?.logo} icon={iconOf(d.connection)} size="sm" className="size-6.5 rounded-md" />
                    <p className="min-w-0 flex-1 text-base text-pretty">
                      <span className="mr-2 font-strong wrap-anywhere">{d.name}</span>
                      <span className={line.warn ? 'text-warning-text' : 'text-muted-foreground'}>{line.text}</span>
                    </p>
                    <Button variant="outline" aria-label={`${line.action}: ${d.name}`} aria-disabled={asking || undefined} className={cn('flex-none', phone && TAP)}
                      onClick={() => { if (line.action === 'Try again') void again(id, d.name); else go('app', { appKey: id, toolTab: 'permissions' }) }}>
                      <BusyLabel busy={asking} idle={line.action} doing="Checking" />
                    </Button>
                  </li>
                )
              })}
            </ul>
          )}
        </section>
      )}
    </>
  )
}
