// Route 84's two shapes (a tab opened before the deploy that brought reference files still runs the first one). No zod here:
// the client's entry budget reads this file.
/**
 * The header the page's own client sends on route 84 to say it reads the newer shape (`references`, and a `null` body for a
 * skill with no instructions to show). A client that doesn't send it (a tab opened before this shape came in, whose parser
 * is strict and wants a string body and no `references`) is answered in the first shape.
 */
// TODO (2026-12-05): remove the header and the first shape after one release (target: the release after 2026-12-05); see SkillPageV1Schema.
export const SKILL_PAGE_HEADER = 'X-Inhouse-Skill-Page'
export const SKILL_PAGE_SHAPE = '2'

/** What the page says where an engine skill's instructions would be: they aren't ours to show. Also the body an older client reads for one. */
export const ENGINE_SKILL_LINE = "This skill is built into the engine your Inhouse agent runs on, so its instructions aren't shown here."
