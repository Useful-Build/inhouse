// Which grammar reads a code block's fence or a file's name. Kept apart from the highlighter (lib/highlight.ts) so a
// screen can ask without loading Shiki: only a block or file with a grammar loads it.

/** The languages the app highlights; lib/highlight.ts has a grammar chunk for each. */
export const LANGS = [
  'typescript', 'tsx', 'javascript', 'jsx', 'json', 'python', 'html', 'css', 'sql', 'shellscript', 'markdown', 'yaml', 'toml', 'ini',
] as const

export type Lang = (typeof LANGS)[number]

/** A fence's language or a file's extension, as people write them, to the grammar that reads it. */
const NAMES: Readonly<Record<string, Lang>> = {
  ts: 'typescript', typescript: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'tsx',
  js: 'javascript', javascript: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'jsx',
  json: 'json', jsonc: 'json', json5: 'json',
  py: 'python', python: 'python',
  html: 'html', htm: 'html',
  css: 'css',
  sql: 'sql',
  sh: 'shellscript', bash: 'shellscript', zsh: 'shellscript', shell: 'shellscript', shellscript: 'shellscript', console: 'shellscript',
  md: 'markdown', markdown: 'markdown',
  yaml: 'yaml', yml: 'yaml',
  toml: 'toml',
  ini: 'ini', cfg: 'ini', conf: 'ini',
}

/** The grammar for a fence's language or a file name's extension; null for anything else (shown as plain text). */
export function langOf(nameOrFence: string): Lang | null {
  const s = nameOrFence.trim().toLowerCase()
  const ext = /\.([a-z0-9]+)$/.exec(s)?.[1]
  return Object.hasOwn(NAMES, ext ?? s) ? NAMES[ext ?? s] : null
}
