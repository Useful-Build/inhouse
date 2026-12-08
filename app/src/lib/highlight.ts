// The app's one syntax highlighter: Shiki 4, fine-grained (shiki/core with the JavaScript regex engine: no WebAssembly,
// so no CSP change), shared by the chat's code blocks (ui/code-snippet.tsx) and the side panel's code view. Nothing
// imports this module up front: `useHighlight` (ui/use-highlight.ts) loads it the first time a finished code block or a
// code file shows, and each language's grammar loads the first time it's asked for. Colours are the theme's CSS
// variables, read as token kinds (`data-tok`, index.css), so code follows light and dark without a second theme.
import { createCssVariablesTheme, createHighlighterCore } from 'shiki/core'
import type { HighlighterCore, LanguageRegistration } from 'shiki/core'
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript'

type Grammar = () => Promise<{ default: LanguageRegistration[] }>

/** The languages the app highlights, each its own small chunk. */
const GRAMMARS = {
  typescript: () => import('shiki/langs/typescript.mjs'),
  tsx: () => import('shiki/langs/tsx.mjs'),
  javascript: () => import('shiki/langs/javascript.mjs'),
  jsx: () => import('shiki/langs/jsx.mjs'),
  json: () => import('shiki/langs/json.mjs'),
  python: () => import('shiki/langs/python.mjs'),
  html: () => import('shiki/langs/html.mjs'),
  css: () => import('shiki/langs/css.mjs'),
  sql: () => import('shiki/langs/sql.mjs'),
  shellscript: () => import('shiki/langs/shellscript.mjs'),
  markdown: () => import('shiki/langs/markdown.mjs'),
  yaml: () => import('shiki/langs/yaml.mjs'),
  toml: () => import('shiki/langs/toml.mjs'),
  ini: () => import('shiki/langs/ini.mjs'),
} satisfies Record<string, Grammar>

export type Lang = keyof typeof GRAMMARS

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
  return NAMES[ext ?? s] ?? null
}

/** The most text one call highlights: past it the text stays plain (a regex grammar on megabytes would hold the tab). */
export const HIGHLIGHT_MAX_CHARS = 200_000

/** One run of text and its token kind (`keyword`, `string`, ...), or null for the text's own colour. */
export interface Token { text: string; kind: string | null }

const THEME = createCssVariablesTheme({ name: 'inhouse', variablePrefix: '--shiki-', fontStyle: false })

let highlighter: Promise<HighlighterCore> | null = null
const core = () => (highlighter ??= createHighlighterCore({ themes: [THEME], langs: [], engine: createJavaScriptRegexEngine() }))

/** `var(--shiki-token-keyword)` -> `keyword`; the text's own colour (`--shiki-foreground`) and anything else -> null. */
export function tokenKind(color: string | undefined): string | null {
  const m = /^var\(--shiki-token-([a-z-]+)\)$/.exec(color ?? '')
  return m ? m[1] : null
}

/**
 * `code` as lines of tokens in `lang`, or null when it's too long to highlight. Neighbouring runs of one kind are
 * joined, so a long line is a few spans, not one per character class.
 */
export async function highlight(code: string, lang: Lang): Promise<Token[][] | null> {
  if (code.length > HIGHLIGHT_MAX_CHARS) return null
  const h = await core()
  if (!h.getLoadedLanguages().includes(lang)) await h.loadLanguage(GRAMMARS[lang]())
  const { tokens } = h.codeToTokens(code, { lang, theme: 'inhouse' })
  return tokens.map(line => {
    const out: Token[] = []
    for (const t of line) {
      const kind = tokenKind(t.color)
      const last = out.at(-1)
      if (last && last.kind === kind) last.text += t.content
      else out.push({ text: t.content, kind })
    }
    return out
  })
}
