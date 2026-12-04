// What the Skills page says about who uses a brand skill (Stage 2 A1, mockup 1B). Pure words, so a test holds them.
//
// A brand skill is the maker's own ("Only you", or "Only <first name>" when an admin looks at another person's) until a
// person shares it with the whole team. Never "Just me" on someone else's skill.
import type { SkillDef } from '../agent'
import { firstName, skillMaker } from '../state/derive'

/** A skill's sharing as the page knows it: only a brand skill that carries it. */
export const sharingOf = (s: SkillDef) => (s.mine ? s.visibility : undefined)

/** The viewer made it: the server's `madeByMe` (by member id), never a name match (two people can share a name). */
const isOwn = (s: SkillDef) => s.madeByMe === true

/** The tag and the switch's label: "Whole team", "Only you" or "Only Priya". Null for a skill with no sharing (the Inhouse team's). */
export function sharingLabel(s: SkillDef): string | null {
  const v = sharingOf(s)
  if (v === undefined) return null
  if (v === 'team') return 'Whole team'
  return isOwn(s) ? 'Only you' : `Only ${firstName(skillMaker(s))}`
}

/** The line under the switch. A team skill whose maker has left can't go back to one person's, so it says only who uses it. */
export function sharingHelp(s: SkillDef): string | null {
  const v = sharingOf(s)
  if (v === undefined) return null
  const maker = isOwn(s) ? 'your' : `${firstName(skillMaker(s))}'s`
  if (v === 'team') return s.makerLeft === true ? "Everyone's chats and routines use it." : `Everyone's chats and routines use it. Off, only ${maker} chats do.`
  return `Only ${maker} chats use it. On, everyone's chats and routines do.`
}

/** The question before sharing: it names the saved version, so a person knows exactly which instructions go out. */
export function shareQuestion(saved: string | null, label: string | null): { title: string; text: string; action: string } {
  return {
    title: 'Share with the whole team?',
    text: `Everyone's chats and routines will use these instructions${saved ? `, as saved ${saved}` : ''}. To change them later, turn sharing off${label ? ` (back to "${label}")` : ''} first.`,
    action: 'Share with team',
  }
}
