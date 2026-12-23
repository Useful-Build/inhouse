// Rules for the check: every open rule, who made it and when, what it left out of the last check, and Remove with its Undo.
// Opened from Today (the line for what was left out, or a rule just saved) and from the store check's sheet on Routines.
import { useCallback, useEffect, useState } from 'react'
import { agent } from '../agent'
import type { CheckRule } from '../../shared/contract/check-rules'
import { leftOutWords, ruleSentence } from '../../shared/contract/today-reasons'
import { fmtDayWord } from '../lib/format'
import { memberFor } from '../state/derive'
import { display, nowOf } from '../state/display'
import { logFailure } from '../state/store-helpers'
import { useCtx, useUi } from '../state/store'
import { nextCheckName } from '../state/today'
import { checkTimes } from '../state/today-day'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { Avatar, Button, Window, WindowHeader } from '../ui'

/** A rule as this window shows it. A removed one stays in its place, struck through, until the window closes. */
interface Row { rule: CheckRule; removed: boolean }

export function CheckRules() {
  const ctx = useCtx()
  const d = display()
  const now = nowOf()
  const [rows, setRows] = useState<readonly Row[] | 'loading' | 'failed'>('loading')
  // The rules whose Remove or Undo is on its way, and the ones whose last press was refused.
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set())
  const [refused, setRefused] = useState<ReadonlySet<string>>(new Set())
  const load = useCallback(() => {
    agent.checkRules.list().then(rules => setRows(rules.map(rule => ({ rule, removed: false }))), (e: unknown) => {
      logFailure('could not read the rules')(e)
      setRows('failed')
    })
  }, [])
  useEffect(load, [load])
  const close = () => useUi.getState().patch({ pop: null })

  const flip = async ({ rule, removed }: Row) => {
    const { id, kind, words, skus } = rule
    if (busy.has(id)) return
    const toggle = (set: ReadonlySet<string>, on: boolean) => new Set(on ? [...set, id] : [...set].filter(x => x !== id))
    setBusy(b => toggle(b, true))
    setRefused(r => toggle(r, false))
    try {
      const next: Row = removed ? { rule: (await agent.checkRules.add({ kind, words, skus })).rule, removed: false } : (await agent.checkRules.remove(id), { rule, removed: true })
      setRows(all => (typeof all === 'string' ? all : all.map(r => (r.rule.id === id ? next : r))))
    } catch (e) {
      logFailure(removed ? 'could not put the rule back' : 'could not remove the rule')(e)
      setRefused(r => toggle(r, true))
    } finally {
      setBusy(b => toggle(b, false))
    }
  }

  const { leftOut = [] } = ctx.data.todayScene
  const times = checkTimes(ctx)
  const next = nextCheckName(times.next, now, d)
  const line = ({ rule, removed }: Row): string => {
    if (refused.has(rule.id)) return removed ? "It couldn't be put back. Try again." : "It couldn't be removed. Try again."
    if (removed) return `Removed. ${next} stops using it.`
    const by = `${memberFor(ctx.data, rule.by, '')?.name ?? 'A teammate'}, ${fmtDayWord(rule.at, now, d)}`
    const out = leftOut.filter(l => l.rule === rule.id)
    if (out.length > 0) return `${by} · Left out ${leftOutWords(out)} at the last check`
    return `${by} · ${times.last === null || rule.at.ms > times.last.ms ? `${next} follows it` : 'Nothing left out at the last check'}`
  }
  return (
    // Over the routine's sheet, one of the places it opens from.
    <Window onClose={close} label="Rules for the check" size="md" layer="confirm">
      <WindowHeader title="Rules for the check" onClose={close} />
      <div className="flex-1 overflow-auto px-5.5 pt-1 pb-3.5">
        {rows === 'loading' ? (
          <div role="status" className="flex flex-col gap-3 py-4"><span className="sr-only">Loading the rules</span><Skeleton aria-hidden="true" className="h-3.5 w-3/5 animate-none rounded-sm" /><Skeleton aria-hidden="true" className="h-3.5 w-2/5 animate-none rounded-sm" /></div>
        ) : rows === 'failed' ? (
          <div role="status" className="flex flex-wrap items-center gap-2 py-4 text-base text-foreground-3">
            {"Couldn't load the rules."}<Button variant="ghost" size="sm" onClick={() => { setRows('loading'); load() }}>Try again</Button>
          </div>
        ) : rows.length === 0 ? (
          <p className="m-0 pt-2 pb-4 text-base text-pretty text-foreground-3">No rules yet. Press Not a problem on a card on Today, say why, and you can save it as a rule.</p>
        ) : (
          <ul aria-label="Rules" className="m-0 list-none p-0">
            {rows.map(r => {
              const sentence = ruleSentence(r.rule)
              return (
                <li key={r.rule.id} data-check-rule={r.removed ? 'removed' : 'open'} className="flex min-h-18 items-center gap-3 border-b border-divider py-3 last:border-b-0">
                  <Avatar who={r.rule.by} size={28} />
                  <div className="min-w-0 flex-1">
                    <div className={cn('text-base font-medium wrap-break-word', r.removed && 'text-muted-foreground line-through')}>{sentence}</div>
                    <div role="status" className={cn('mt-0.5 text-sm', refused.has(r.rule.id) ? 'text-warning-text' : 'text-muted-foreground')}>{line(r)}</div>
                  </div>
                  <Button variant="outline" aria-label={`${r.removed ? 'Undo' : 'Remove'}: ${sentence}`} aria-disabled={busy.has(r.rule.id) || undefined} onClick={() => void flip(r)}>{r.removed ? 'Undo' : 'Remove'}</Button>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </Window>
  )
}
