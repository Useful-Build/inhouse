// What the Skills page says about who uses a brand skill. Pure words, so a test holds them.
//
// A brand skill is the maker's own ("Only you", or "Only <first name>" when an admin looks at another person's) until a
// person shares it with the whole team. Never "Just me" on someone else's skill.
import type { SkillDef } from '../agent'
import { firstName, skillMaker } from '../state/derive'

/** A skill's sharing as the page knows it: only a brand skill that carries it. */
export const sharingOf = (s: SkillDef) => (s.mine ? s.visibility : undefined)

/** The viewer made it: the server's `madeByMe` (by member id), never a name match (two people can share a name). */
const isOwn = (s: SkillDef) => s.madeByMe === true

/** The tag and the switch's label: "Whole team", "Only you" or "Only Priya". Null for a skill with no sharing (Inhouse's built-in skills). */
export function sharingLabel(s: SkillDef): string | null {
  const v = sharingOf(s)
  if (v === undefined) return null
  if (v === 'team') return 'Whole team'
  return isOwn(s) ? 'Only you' : `Only ${firstName(skillMaker(s))}`
}

/** The line under the switch. Only its maker is told how to change the steps: nobody else can, shared or not. */
export function sharingHelp(s: SkillDef): string | null {
  const v = sharingOf(s)
  if (v === undefined) return null
  if (v === 'team') return `Everyone's tasks and routines use it.${isOwn(s) && s.makerLeft !== true ? ' To change its steps, stop sharing it first.' : ''}`
  return `Only ${isOwn(s) ? 'you' : firstName(skillMaker(s))} can use it now.`
}

/** The question before sharing: it names the saved version, so a person knows exactly which instructions go out. */
export function shareQuestion(saved: string | null, label: string | null): { title: string; text: string; action: string } {
  return {
    title: 'Share with the whole team?',
    text: `Everyone's tasks and routines will use these instructions${saved ? `, as saved ${saved}` : ''}. To change them later, turn sharing off${label ? ` (back to "${label}")` : ''} first.`,
    action: 'Share with team',
  }
}
