// A skill as people read it. Its `n` is its id: links, Use and the runner go by that, never by the title.
import type { SkillDef } from '../agent/types'

export const skillTitle = (s: Pick<SkillDef, 'n' | 'title'>): string => s.title ?? s.n
export const skillLine = (s: Pick<SkillDef, 'd' | 'line'>): string => s.line ?? s.d
