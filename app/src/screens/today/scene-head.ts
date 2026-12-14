// The header's headline and status line for each Today scene (the page with no finding cards), in the board's words
// (TodayScene.dc.html): a running check says it is running and since when, never that the day is done; a stopped or
// paused check says what happened in a plain amber line, since its card below carries the action; the clear day and
// All handled say when it was checked and when the next check runs.
import { daysBefore, fmtNearDay, fmtTime, type Display } from '../../lib/format'
import type { Instant } from '../../agent/types'
import type { Ctx } from '../../state/derive'
import { checkStatus, morningCheck, nextText, skippedNotice, STORE, type CheckLine, type SceneName, type TodayHead } from '../../state/today'
import type { HeaderStatus } from './TodayHeader'

const line = (text: string, tone: Extract<HeaderStatus, { kind: 'line' }>['tone']): HeaderStatus => ({ kind: 'line', text, tone })

/** "at 4:12 PM" today, "yesterday at 4:12 PM", "Fri, Nov 13 at 4:12 PM" further back. */
const atWhen = (at: Instant, now: number, d: Display): string => {
  const days = daysBefore(at, now, d)
  return days === 0 ? `at ${fmtTime(at, d)}` : days === 1 ? `yesterday at ${fmtTime(at, d)}` : `${fmtNearDay(at, now, d)} at ${fmtTime(at, d)}`
}

export function sceneHead(ctx: Ctx, i: { scene: SceneName; head: TodayHead; line: CheckLine | null; now: number; d: Display }): { headline: string; status: HeaderStatus | null } {
  const { scene, head, now, d } = i
  // The quiet line ("Checked 6:01 AM. Next check tomorrow at 6:00 AM."); an amber one belongs to a stopped or paused scene.
  const checked = i.line && !i.line.amber ? i.line.text : null
  switch (scene) {
    case 'checking': {
      const p = ctx.data.todayScene.progress
      return { headline: 'Checking your store now.', status: line(`${p ? `Started ${fmtTime(p.startedAt, d)}. ` : ''}Usually done in about 2 minutes.`, 'brand') }
    }
    case 'clear': return { headline: head.headline, status: checked ? line(checked, 'success') : null }
    case 'handled': return { headline: "That's everything for today.", status: checked ? line(checked, 'brand') : null }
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
      const text = stopped ? `${stopped[1]} stopped ${atWhen(status.problem.draftedAt, now, d)}.`
        : status.cause === 'incomplete' ? skippedNotice(ctx, d)?.text ?? `${title}.` : `${title}.`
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
