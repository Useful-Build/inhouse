// Skill caps (S-34), one place for the client, the demo, the server and the runner, so none can disagree.
//  - the team has at most `BRAND_TEAM_SKILLS_MAX` shared skills; each person has at most `BRAND_PRIVATE_SKILLS_MAX`
//    private ones of their own (a private skill never counts against the team's cap);
//  - a skill's instructions are at most `BRAND_SKILL_BODY_MAX` characters;
//  - a run carries the team's skills plus its person's private ones, at most `BRAND_SKILLS_BYTES_MAX` bytes of UTF-8
//    together (names, descriptions and bodies). With no control character but a newline or tab, JSON writes each byte at
//    most twice over: 768 KiB at most on the wire, well under the run start's 3 MiB (`RUN_START_MAX_BYTES`).
// The refusal words are plain and specific: which cap, the number, what to do. No zod here: the app bundle reads this.

/** The most shared (team) skills a brand keeps. */
export const BRAND_TEAM_SKILLS_MAX = 25
/** The most private skills one person keeps. */
export const BRAND_PRIVATE_SKILLS_MAX = 10
/** The most skills one run carries: every team skill and all of its person's private ones. */
export const BRAND_SKILLS_RUN_MAX = BRAND_TEAM_SKILLS_MAX + BRAND_PRIVATE_SKILLS_MAX
/** About 600 lines of instructions. */
export const BRAND_SKILL_BODY_MAX = 24_000
/** The most UTF-8 bytes the skills of one run hold together. */
export const BRAND_SKILLS_BYTES_MAX = 384 * 1024

/** What a runner at protocol v5 or below accepts (its strict `RunStart`): the Worker cuts a start to these for it (`startForPeer`). */
export const SKILLS_V5_SKILLS_MAX = 25
export const SKILLS_V5_BODY_MAX = 12_000
export const SKILLS_V5_BYTES_MAX = 192 * 1024

const count = (n: number): string => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',')

export const TEAM_SKILLS_FULL_TEXT = `Your team already shares ${BRAND_TEAM_SKILLS_MAX} skills, the most it can have. Delete a shared skill, or switch one back to private, then share this one.`
export const PRIVATE_SKILLS_FULL_TEXT = `You already have ${BRAND_PRIVATE_SKILLS_MAX} private skills, the most one person can have. Delete one, or share one with the whole team, then try again.`
export const SKILLS_TOO_LARGE_TEXT = `The skills one chat uses (the team's plus your own) can total ${BRAND_SKILLS_BYTES_MAX / 1024} KiB, and this would go over. Make this skill shorter, or delete a skill you don't use.`
export const SHARE_TOO_LARGE_TEXT = `Sharing this would take the team's skills, together with some person's private ones, over ${BRAND_SKILLS_BYTES_MAX / 1024} KiB, the most one chat can use. Make this skill shorter, or delete a skill nobody needs, then share it.`
/** Sharing refused: with the team's skills and the most private skills anyone has, one run would carry more than 35. */
export const SHARE_RUN_FULL_TEXT = `Sharing this would put some person over ${BRAND_SKILLS_RUN_MAX} skills in one chat (the team's ${BRAND_TEAM_SKILLS_MAX} plus up to ${BRAND_PRIVATE_SKILLS_MAX} of their own), and the chat could only use some of them. Ask whoever has the most private skills to delete or share some, or delete a shared skill nobody needs, then share this one.`
/** Taking a skill back refused for an admin: its maker, not the admin, already has 10 private skills. */
export const MAKER_PRIVATE_SKILLS_FULL_TEXT = `The person who made this skill already has ${BRAND_PRIVATE_SKILLS_MAX} private skills, the most one person can have, so it can't go back to private yet. Ask them to delete one or share one with the whole team, then switch this one back.`
export const SKILL_BODY_TOO_LONG_TEXT = `A skill's instructions are at most ${count(BRAND_SKILL_BODY_MAX)} characters. Make them shorter.`
