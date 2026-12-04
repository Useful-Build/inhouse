// The instructions the demo's chat "wrote" for a skill it made: a skill's page always has some to show.
/** `tools` is what the skill reads, when it is known (a demo saved before skills carried a body knows only the description). */
export function madeSkillBody(desc: string, tools?: string): string {
  return `## What it does\n\n${desc}\n` + (tools ? `\n## What it reads\n\n${tools}\n` : '')
}
