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
import { signedInWhen } from './page/view'
import { lineOf, summaryOf } from './update-words'
import { checkAgain, checkForUpdates, closeUpdates } from './updates'
import type { UpdateRun } from './updates'

/** Under a minute old is "just now". */
const FRESH_MS = 60_000
const agoOf = (at: Instant): string => {
  const now = nowOf()
  if (now - at.ms < FRESH_MS) return 'just now'
  const d = display()
  return signedInWhen(fmtDayWord(at, now, d) === 'today' ? 'today' : fmtDay(at, d), fmtTime(at, d))
}
const CHECK_BUTTON = 'data-check-updates'

export function CheckForUpdates({ run }: { run: UpdateRun | null }) {
  const busy = run !== null && run.finishedAt === null
  // Never `disabled` while it runs: it would drop the focus of whoever pressed it. A second press does nothing.
  return (
    <Button variant="ghost" size="lg" className="text-foreground" {...{ [CHECK_BUTTON]: true }} aria-disabled={busy || undefined} onClick={() => { void checkForUpdates() }}>
      {busy ? <Spinner aria-hidden="true" /> : <Icon name="refresh" size={16} />}{busy ? 'Checking' : 'Check for updates'}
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
  const rows = run === null || run.finishedAt === null ? [] : run.ids.flatMap(id => {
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
          className="relative mt-3 overflow-hidden rounded-2xl border border-border bg-card shadow-card focus-visible:outline-none">
          <div className="flex items-center gap-3 px-4.5 py-3.5">
            <div className="min-w-0 flex-1">
              <h2 className="text-base font-semibold">{words.title}</h2>
              {words.text && <p className="mt-0.5 text-sm text-pretty text-muted-foreground">{words.text}</p>}
            </div>
            {run.finishedAt !== null && (
              <IconButton icon="close" label="Close results" tip={false} size={17} box="icon-sm" className={cn('flex-none', phone && TAP)}
                onClick={() => { closeUpdates(); document.querySelector<HTMLElement>(`[${CHECK_BUTTON}]`)?.focus({ preventScroll: true }) }} />
            )}
          </div>
          {rows.length > 0 && (
            <ul>
              {rows.map(({ id, line, d }) => {
                const asking = run.busy.has(id)
                return (
                  <li key={id} data-update-row={id} className="flex items-center gap-3 border-t border-divider px-4.5 py-2.5">
                    <ToolMark name={d.name} logo={d.connection?.logo} icon={iconOf(d.connection)} size="sm" />
                    <p className="min-w-0 flex-1 text-sm text-pretty">
                      <span className="mr-2 font-strong wrap-anywhere">{d.name}</span>
                      <span className={line.warn ? 'text-warning-text' : 'text-foreground-3'}>{line.text}</span>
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
          {run.finishedAt === null && (
            <div role="progressbar" aria-label="Connectors checked" aria-valuemin={0} aria-valuemax={run.ids.length} aria-valuenow={done} className="absolute inset-x-0 bottom-0 h-0.5">
              <div className="h-full bg-brand transition-all duration-300 motion-reduce:transition-none" style={{ width: `${Math.max(4, (done / run.ids.length) * 100)}%` }} />
            </div>
          )}
        </section>
      )}
    </>
  )
}
