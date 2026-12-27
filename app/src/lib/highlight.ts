// The app's one syntax highlighter: Shiki 4, fine-grained (shiki/core with the JavaScript regex engine: no WebAssembly,
// so no CSP change), shared by the chat's code blocks (ui/code-snippet.tsx) and the side panel's code view. Nothing
// imports this module up front: `useHighlight` (ui/use-highlight.ts) loads it the first time a finished code block or a
// code file with a grammar shows (lib/highlight-lang.ts says which, without loading this), and each language's grammar
// loads the first time it's asked for. Colours are the theme's CSS variables, read as token kinds (`data-tok`,
// index.css), so code follows light and dark without a second theme.
import { createCssVariablesTheme, createHighlighterCore } from 'shiki/core'
import type { HighlighterCore, LanguageRegistration } from 'shiki/core'
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript'
import type { Lang } from './highlight-lang'

type Grammar = () => Promise<{ default: LanguageRegistration[] }>

/** Each language's grammar, its own small chunk. */
const GRAMMARS: Readonly<Record<Lang, Grammar>> = {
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
}

/** The most text one call highlights: past it the text stays plain (a regex grammar on megabytes would hold the tab). */
export const HIGHLIGHT_MAX_CHARS = 50_000
/**
 * The longest line highlighted; a longer one stays plain (Shiki's `tokenizeMaxLineLength`). A regex grammar is quadratic
 * on one long line: an unterminated string of 50,000 characters took 4.4 s on the main thread, and 199,000 took 128 s.
 */
export const HIGHLIGHT_MAX_LINE = 2000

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
  // No time limit per line: Shiki's 500 ms stops in the middle of a line and paints the rest in the colour it was on, and
  // the first line of a language also compiles its patterns, which takes a busy computer that long. The line length above
  // bounds the work.
  const { tokens } = h.codeToTokens(code, { lang, theme: 'inhouse', tokenizeMaxLineLength: HIGHLIGHT_MAX_LINE, tokenizeTimeLimit: 0 })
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
