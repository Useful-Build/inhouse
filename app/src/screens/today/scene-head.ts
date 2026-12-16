// The header's headline and status line for each Today scene (the page with no finding cards), in the board's words
// (TodayScene.dc.html): a running check says it is running and since when, never that the day is done; a stopped or
// paused check says what happened in a plain amber line, since its card below carries the action; the clear day and
// All handled say when it was checked and when the next check runs. The day's checks stand before the line as dots.
import { daysBefore, fmtNearDay, fmtTime, type Display } from '../../lib/format'
import type { Instant } from '../../agent/types'
import type { Ctx } from '../../state/derive'
import { checkStatus, morningCheck, nextText, STORE, whenText, type SceneName, type TodayHead } from '../../state/today'
import { checkClock, checkDots, checkedLine, toolNotices } from '../../state/today-day'
import type { HeaderStatus } from './TodayHeader'

type Line = Extract<HeaderStatus, { kind: 'line' }>
const line = (text: string, tone: Line['tone'], checks?: Line['checks']): HeaderStatus => ({ kind: 'line', text, tone, ...(checks ? { checks } : {}) })

/** "at 4:12 PM" today, "yesterday at 4:12 PM", "Fri, Nov 13 at 4:12 PM" further back. */
const atWhen = (at: Instant, now: number, d: Display): string => {
  const days = daysBefore(at, now, d)
  return days === 0 ? `at ${fmtTime(at, d)}` : days === 1 ? `yesterday at ${fmtTime(at, d)}` : `${fmtNearDay(at, now, d)} at ${fmtTime(at, d)}`
}

export function sceneHead(ctx: Ctx, i: { scene: SceneName; head: TodayHead; now: number; d: Display; admin: boolean }): { headline: string; status: HeaderStatus | null } {
  const { scene, head, now, d } = i
  const checked = checkedLine(ctx, now, d)
  const dots = checkDots(ctx, now, d)
  switch (scene) {
    case 'checking': {
      const p = ctx.data.todayScene.progress
      return { headline: 'Checking your tools now.', status: line(`${p ? `The ${checkClock(ctx, p.startedAt, d)} check started. ` : ''}Usually done in about 3 minutes.`, 'brand', dots) }
    }
    // A clear day that only missed other tools is still clear: its card names them.
    case 'clear': return { headline: "You're all caught up.", status: checked ? line(checked, 'success', dots) : null }
    case 'handled': return { headline: 'Nothing else needs you today.', status: checked ? line(checked, 'brand', dots) : null }
    case 'first': {
      const store = ctx.data.tools.details[STORE]?.name ?? 'Shopify'
      const next = morningCheck(ctx)?.next
      const when = next && next.ms > now ? nextText(next, now, d) : 'soon'
      return { headline: head.headline, status: line(ctx.data.tools.connected.includes(STORE) ? `${store} is connected. The first check runs ${when}.` : 'Two steps, then your first check runs on its own.', 'brand') }
    }
    case 'failed': {
      const status = checkStatus(ctx)
      if (!status) return { headline: head.headline, status: null }
      const title = status.problem.title.replace(/\.$/, '')
      // "The 6:00 AM check didn't finish" says when it stopped: a failed run's card is dated when the run ended.
      const stopped = status.cause === 'failed' ? /^(The .+ check) didn't finish$/.exec(title) : null
      if (stopped) {
        const at = status.problem.draftedAt
        const last = ctx.data.todayCheck.lastAt ?? ctx.data.todaySummary?.asOf ?? null
        const full = last === null ? '' : ` Last full check ${daysBefore(last, now, d) === 0 ? checkClock(ctx, last, d) : whenText(last, now, d)}.`
        const today = daysBefore(at, now, d) === 0
        return { headline: today ? `${stopped[1]} stopped early.` : head.headline, status: line(`Stopped ${today ? fmtTime(at, d) : atWhen(at, now, d)}.${full}`, 'warning', today ? dots : undefined) }
      }
      const text = status.cause === 'incomplete' ? toolNotices(ctx, d, i.admin)[0]?.text ?? `${title}.` : `${title}.`
      return { headline: head.headline, status: line(text, 'warning') }
    }
    case 'paused': {
      const status = checkStatus(ctx)
      const lost = ctx.data.tools.connection[STORE]
      const text = status?.cause === 'off' ? `${status.problem.title.replace(/\.$/, '')}.`
        : lost?.status === 'disconnected' && lost.since ? `Disconnected ${atWhen(lost.since, now, d)}.`
          : status ? status.problem.sub : null
      return { headline: head.headline, status: text ? line(text, 'warning') : null }
    }
    case 'error': return { headline: head.headline, status: line("Couldn't reach Inhouse.", 'faint') }
    case 'loading': return { headline: head.headline, status: null }
  }
}
