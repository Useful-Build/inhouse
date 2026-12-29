// What a skill is for, as the Skills page groups them. No imports: the contract, the server and the page all read it.

/** In the page's order. */
export const SKILL_CATEGORIES = ['documents', 'writing', 'store', 'inhouse'] as const
export type SkillCategory = (typeof SKILL_CATEGORIES)[number]

export const SKILL_CATEGORY_TITLE: Readonly<Record<SkillCategory, string>> = {
  documents: 'Documents and files', writing: 'Writing and design', store: 'Store and data', inhouse: 'Inhouse',
}

/** Our own skills, by the name in their file. A name here with no skill behind it does nothing. */
const BUILT_IN: Readonly<Record<string, SkillCategory>> = {
  pdf: 'documents', word: 'documents', spreadsheet: 'documents', slides: 'documents',
  'brand-writing': 'writing', 'design-taste': 'writing', 'visual-design': 'writing', images: 'writing',
  'about-inhouse': 'inhouse', 'skill-creator': 'inhouse', 'skill-scanner': 'inhouse',
}

/** A built-in skill's category, or undefined for one nobody filed (a test fails until it is). */
export const builtInCategory = (name: string): SkillCategory | undefined => Object.hasOwn(BUILT_IN, name) ? BUILT_IN[name] : undefined
