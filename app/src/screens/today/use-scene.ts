// The scene Today shows with no finding cards, and the header's figure and ring for it (the page frame's), read the
// same way by the scene and the header.
import { useSyncExternalStore } from 'react'
import { agent } from '../../agent'
import { PROBLEM_KEYS } from '../../../shared/contract/today-kinds'
import { daysBefore, fmtNearDay, fmtTime, type Display } from '../../lib/format'
import { display, nowOf } from '../../state/display'
import type { Ctx } from '../../state/derive'
import { useCtx } from '../../state/store'
import { checkStatus, morningCheck, setupSteps, STORE, whenText, type TodayKind } from '../../state/today'
import { handledToday, sceneMeter, sceneOf, type SceneMeter } from '../../state/today-scene'

export const cap1 = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
export const storeNameOf = (ctx: Ctx) => ctx.data.tools.details[STORE]?.name ?? 'Shopify'

export function useScene(kind: TodayKind) {
  const ctx = useCtx()
  const now = nowOf()
  const d = display()
  const status = checkStatus(ctx)
  const handled = handledToday(ctx, now, d)
  const progress = ctx.data.todayScene.progress
  const scene = sceneOf({ kind, cause: status?.cause ?? null, checking: progress !== null, handled: handled.length })
  return { ctx, now, d, status, handled, progress, scene }
}

/** When the next check runs, for day one's example: "Tomorrow at 6:00 AM", "Today at 6:00 AM", "Mon, Dec 21 at 6:00 AM". */
export function nextCheckLabel(ctx: Ctx, now: number, d: Display): string {
  const next = morningCheck(ctx)?.next
  if (!next || next.ms <= now) return 'Each morning'
  const days = daysBefore(next, now, d)
  return `${days === 0 ? 'Today' : days === -1 ? 'Tomorrow' : fmtNearDay(next, now, d)} at ${fmtTime(next, d)}`
}

/** The last full check, as a row says it ("Yesterday, 6:01 AM"): the newest figures, else the check's last run. */
export const lastFullOf = (ctx: Ctx, now: number, d: Display): string | null => {
  const at = ctx.data.todaySummary?.asOf ?? null
  return at ? cap1(whenText(at, now, d)) : null
}

/** The header's figure and ring for the scene Today shows; null with cards (the ring's own) and for the load error. */
export function useSceneMeter(kind: TodayKind): SceneMeter | null {
  const { ctx, now, d, handled, progress, scene } = useScene(kind)
  const admin = useSyncExternalStore(agent.subscribe, () => agent.me()?.can.invite === true)
  switch (scene) {
    case null: return null
    case 'checking': return sceneMeter({ scene, read: progress?.sources.filter(s => s.state === 'done').length ?? 0, sources: progress?.sources.length ?? 0 })
    case 'clear': return sceneMeter({ scene, checks: ctx.data.todayScene.receipt?.length ?? PROBLEM_KEYS.length })
    case 'handled': return sceneMeter({ scene, handled: handled.length, total: handled.length })
    case 'first': {
      const steps = setupSteps(ctx, { now, d, admin })
      return sceneMeter({ scene, done: steps.filter(s => s.state === 'done').length, steps: steps.length })
    }
    case 'failed': {
      const at = ctx.data.todaySummary?.asOf
      return sceneMeter({ scene, lastFull: at ? cap1(daysBefore(at, now, d) === 1 ? 'yesterday' : fmtNearDay(at, now, d)) : null })
    }
    case 'paused': return sceneMeter({ scene, off: checkStatus(ctx)?.cause === 'off', store: storeNameOf(ctx) })
    default: return sceneMeter({ scene })
  }
}

