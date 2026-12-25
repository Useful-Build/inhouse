// What Today's scenes share: the store's name, the words for a check's time, and the header's figure and ring for a scene.
import { PROBLEM_KEYS } from '../../../shared/contract/today-kinds'
import { daysBefore, fmtNearDay, fmtTime, type Display } from '../../lib/format'
import type { Ctx } from '../../state/derive'
import { useCtx } from '../../state/store'
import { checkStatus, leftSome, lastFullCheck, morningCheck, STORE, whenText } from '../../state/today'
import { checkingTools, receiptRows, sceneMeter, stoppedAt, type SceneMeter } from '../../state/today-scene'
import type { SceneProps } from './TodayScenes'

export const cap1 = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
export const storeNameOf = (ctx: Ctx) => ctx.data.tools.details[STORE]?.name ?? 'Shopify'

/** When the next check runs, for day one's example: "Tomorrow at 6:00 AM", "Today at 6:00 AM", "Mon, Dec 21 at 6:00 AM". */
export function nextCheckLabel(ctx: Ctx, now: number, d: Display): string {
  const next = morningCheck(ctx)?.next
  if (!next || next.ms <= now) return 'Each morning'
  const days = daysBefore(next, now, d)
  return `${days === 0 ? 'Today' : days === -1 ? 'Tomorrow' : fmtNearDay(next, now, d)} at ${fmtTime(next, d)}`
}

/** The last full check, as a row says it ("Yesterday, 6:01 AM"). */
export const lastFullOf = (ctx: Ctx, now: number, d: Display): string | null => {
  const at = lastFullCheck(ctx)
  return at ? cap1(whenText(at, now, d)) : null
}

/** The header's figure and ring for a scene; null for the load error, a list still loading and the day's handled list. */
export function useSceneMeter({ scene, steps, now, d }: Pick<SceneProps, 'scene' | 'steps' | 'now' | 'd'>): SceneMeter | null {
  const ctx = useCtx()
  switch (scene) {
    case 'checking': {
      const tools = checkingTools(ctx, true).filter(t => t.state !== 'skipped')
      return sceneMeter({ scene, read: tools.filter(t => t.state === 'done').length, sources: tools.length })
    }
    case 'clear': {
      const { receipt, leftOut = [] } = ctx.data.todayScene
      const next = morningCheck(ctx)?.next
      const read = receiptRows(receipt ?? [], leftOut).filter(r => r.state !== 'notRead' || r.leftOut).length
      return sceneMeter({ scene, checks: receipt === null ? null : read || PROBLEM_KEYS.length, next: next && next.ms > now ? nextCheckLabel(ctx, now, d) : null, leftOut: leftSome(ctx) })
    }
    case 'first': return sceneMeter({ scene, done: steps.filter(s => s.state === 'done').length, steps: steps.length })
    case 'failed': {
      const stopped = stoppedAt(ctx)
      if (stopped && checkStatus(ctx)?.cause === 'failed') return sceneMeter({ scene, lastFull: null, read: stopped.read.length, tools: stopped.read.length + stopped.notRead.length })
      const at = lastFullCheck(ctx)
      const ago = at ? daysBefore(at, now, d) : null
      return sceneMeter({ scene, lastFull: at ? cap1(ago === 0 ? 'today' : ago === 1 ? 'yesterday' : fmtNearDay(at, now, d)) : null })
    }
    case 'paused': return sceneMeter({ scene, off: checkStatus(ctx)?.cause === 'off', store: storeNameOf(ctx) })
    default: return sceneMeter({ scene })
  }
}
