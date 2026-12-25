// The brand skills tool: `skill_save`, as the run's person. The agent writes a
// brand skill only here, never as a file. A routine's own run (`m_system`) has no person to make or own a skill, so it
// gets a refusal it can read. The rules (name, description, instructions, a person's 10 private skills and the size a run's skills may total, who
// may change one) are the store's. A new skill is the person's own ("Only you" on the Skills page); the agent changes only the
// person's own unshared skill, and sharing it with the team is the person's click on the Skills page, never the agent's.
import { z } from 'zod'
import { BRAND_SKILL_BODY_MAX, BRAND_SKILL_DESCRIPTION_MAX, BRAND_SKILL_NAME_MAX } from '../../../../shared/protocol/brand-skills.ts'
import { PRIVATE_SKILLS_FULL_TEXT, SKILLS_TOO_LARGE_TEXT } from '../../../../shared/protocol/skill-caps.ts'
import { SYSTEM_MEMBER_ID } from '../../../db/ids.ts'
import { saveSkill } from '../../../brand-skills/store.ts'
import { answer, refusal, tool } from '../../server/tool.ts'
import type { InhouseToolName, ToolHandler } from '../../server/tool.ts'

export const NEEDS_PERSON_TEXT = 'A skill is made by a person in a chat, not by a routine. Tell the person in the summary instead.'
// These three start "Not saved", so the person hears plainly that nothing changed.
export const SHARED_TEXT = 'Not saved: this skill is shared with the whole team, so it can\'t be changed in a chat. Tell the person: to change it, they switch it back to "Only you" on the Skills page first, and the team\'s tasks and routines go without it until they share it again. Or offer to save it under a new name.'
export const SHARED_BY_OTHER_TEXT = 'Not saved: this skill is shared with the whole team, and only the person who made it can change what it says. Tell the person: they can ask whoever made it, or you can save their version under a new name.'
export const NAME_TAKEN_TEXT = 'Not saved: that name is already taken. Offer to save it under another name.'
export const LIMIT_TEXT = `Not saved. ${PRIVATE_SKILLS_FULL_TEXT} Tell the person: they can delete one of theirs, or share one with the whole team, on the Skills page first.`
export const TOO_LARGE_TEXT = `Not saved. ${SKILLS_TOO_LARGE_TEXT} Tell the person.`
export const CONFLICT_TEXT = 'This skill changed while you were saving it. Read it again with the person, then save once more.'

export const handlers: Partial<Record<InhouseToolName, ToolHandler>> = {
  skill_save: tool({
    // Wider than the rules on purpose: the store checks them and says what to fix, in words the agent can pass on.
    input: z.object({
      name: z.string().max(200).describe(`The skill's name: lower-case words joined by hyphens, at most ${BRAND_SKILL_NAME_MAX} characters (for example "weekly-wholesale-report"). An existing brand skill's name replaces that skill.`),
      description: z.string().max(4000).describe(`One line, at most ${BRAND_SKILL_DESCRIPTION_MAX} characters: what the skill does and when to use it. No "<" or ">".`),
      body: z.string().max(BRAND_SKILL_BODY_MAX * 2).describe(`The instructions in Markdown, at most ${BRAND_SKILL_BODY_MAX} characters. No frontmatter: a leading "---" block is dropped.`),
    }).strict(),
    async call(a, scope, deps) {
      if (scope.memberId === SYSTEM_MEMBER_ID) return refusal('forbidden', NEEDS_PERSON_TEXT)
      const o = await saveSkill(deps.db, a, { actorId: scope.memberId, requestId: scope.requestId, nowMs: scope.nowMs })
      if ('refused' in o) {
        switch (o.refused) {
          case 'invalid': return refusal('invalid', `Not saved. ${o.why}`)
          case 'inactive': return refusal('forbidden', 'Only an active team member can save a skill.')
          case 'shared': return refusal('forbidden', o.mine ? SHARED_TEXT : SHARED_BY_OTHER_TEXT)
          case 'name_taken': return refusal('conflict', NAME_TAKEN_TEXT)
          case 'limit': return refusal('skill_limit', LIMIT_TEXT)
          case 'too_large': return refusal('too_large', TOO_LARGE_TEXT)
          case 'conflict': return refusal('conflict', CONFLICT_TEXT)
        }
      }
      const s = o.ok
      const data = { skill_id: s.id, name: s.name, created: o.created }
      return o.created
        ? answer(`Saved the new skill "${s.name}" as "Only you": it's used only in this person's own chats, from their next chat. To use it in the whole team's chats and routines, they switch it to "Whole team" on the Skills page. Tell the person.`, data)
        : answer(`Saved the changes to "${s.name}". They apply from this person's next chat. Tell the person.`, data)
    },
  }),
}
