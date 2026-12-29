// The skills that name a tool, for its page: the first few, each opening its own page, and a way to the rest.
import type { Ctx } from '../../../state/derive'
import { stageLocked } from '../../../state/derive'
import { skillSlugs } from '../../../state/store-types'
import { skillTitle } from '../../skill-words'

export interface UsedBy { shown: { key: string; name: string; icon: string }[]; more: number }
const SHOWN = 5

export function skillsUsing(ctx: Ctx, tool: string): UsedBy {
  const slugs = skillSlugs(ctx.data, ctx.agent)
  const all = [...slugs].filter(([s]) => s.tools?.includes(tool) === true && !stageLocked(ctx, s.need)).map(([s, key]) => ({ key, name: skillTitle(s), icon: s.icon }))
  return { shown: all.slice(0, SHOWN), more: Math.max(0, all.length - SHOWN) }
}
