// A connected tool's description is written by the vendor's server for a model, not a person: markdown headings, bold,
// code ticks and rules, emoji used as bullets or warnings, and XML-ish wrappers such as <examples>. readableText turns it
// into plain text a person can read. It only takes characters away (a list's "- " becomes "• ", the same length), so the
// result is never longer than what the server sent. It's text for a text node, never markup: the server is untrusted.
// The exact words the agent reads stay one click away, raw, under "What the agent reads".

// Emoji drawn as pictures (❌, ✅, 🚀, a flag), with their skin tones, joiners and variation selectors; a stray selector
// or keycap mark too, and a joiner left beside a pictograph. A joiner anywhere else is part of a script's own spelling
// (Hindi, Bengali) and stays. Text symbols that are only emoji on request (©, ™, →) stay unless the request is there.
const EMOJI = /(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F)(?:\p{Emoji_Modifier}|\uFE0F|\u200D\p{Extended_Pictographic}\uFE0F?)*|\uFE0F|\u20E3|(?<=\p{Extended_Pictographic})\u200D|\u200D(?=\p{Extended_Pictographic})/gu
// Spaces that aren't line breaks.
const SP = '[^\\S\\n]'
// A tag's attributes, as HTML or XML writes them: at least one with a value (description="a", id=x).
const ATTRS = /^(?:\s+[A-Za-z_:][\w:.-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)+\s*$/
// What a written escape is the vendor's own example in: a quoted span ("\n", "a\tb"; quotes not themselves escaped),
// a one-escape literal ('\n'), or a path (C:\new\table.txt, \\server\share). A path ends at an escape before a
// capital (C:\new\table.txt\nNext: the path is C:\new\table.txt). Each pattern reads ahead without backtracking.
const QUOTED = /(?<!\\)"[^"\n]*(?<!\\)"|'\\[nt]'/g
const PATHS = /(?<![^\s"'(])(?:[A-Za-z]:\\|\\\\)[^\s\\"]*(?:\\(?![nt][A-Z])[^\s\\"]*)*/g
const TURN: Readonly<Record<string, string>> = { n: '\n', t: ' ', '"': '"' }

/**
 * Text escaped as for JSON: a written "\n" is a line break, "\t" a space and \" a quote, once the text proves it is
 * escaped: two or more such escapes outside any quote or path. One alone ("Separate items with \n") proves nothing,
 * and one inside quotes or a path is the vendor's own example and stays as written.
 */
function unescaped(s: string): string {
  const kept = [...s.matchAll(QUOTED), ...s.matchAll(PATHS)].map(m => [m.index, m.index + m[0].length] as const).sort((a, b) => a[0] - b[0])
  const loose: number[] = []
  let k = 0
  for (const m of s.matchAll(/\\[nt"]/g)) {
    while (k < kept.length && kept[k]![1] <= m.index) k++
    if (k < kept.length && kept[k]![0] <= m.index) continue
    loose.push(m.index)
  }
  if (loose.length < 2) return s
  let out = ''
  let at = 0
  for (const i of loose) { out += s.slice(at, i) + TURN[s[i + 1]!]!; at = i + 2 }
  return out + s.slice(at)
}

/** One pass over the text. readableText repeats it until nothing changes, so a marker one step uncovers goes too. */
function pass(s: string): string {
  // A fence line (``` or ~~~ with its language) goes; the code inside stays as lines of text. Words after the marks
  // are not a language, so that line keeps them.
  s = s.replace(/^[^\S\n]*(?:`{3,}|~{3,})[\w+#.-]*[^\S\n]*(?:\n|$)/gm, '')
  // A code span holding an escape (`\n`) is quoted, so the escape stays the vendor's example once its ticks go.
  s = s.replace(/`([^`\n"]*\\[nt][^`\n"]*)`/g, '"$1"')
  s = s.replace(EMOJI, '').replace(/`/g, '')
  s = unescaped(s)
  // A wrapper tag goes, its words stay and a space takes its place (a<br/>b is "a b"): one that closes somewhere
  // (</examples>), carries real attributes (<example description="...">) or closes itself. Anything else in angle
  // brackets is the vendor's own words and stays: "<channel_id>", "<workspace name>", Slack's "<@U123>".
  const closed = new Set([...s.matchAll(/<\/([A-Za-z][\w.-]*)>/g)].map(m => m[1]!))
  s = s.replace(/<\/?([A-Za-z][\w.-]*)(\s[^<>]*?)?(\/?)>/g, (tag, name: string, attrs: string | undefined, self: string, at: number, all: string) => {
    if (!(closed.has(name) || self === '/' || (attrs !== undefined && attrs.includes('=') && ATTRS.test(attrs)))) return tag
    // A space only where the tag held two words apart; none before a comma or at a word's edge.
    return /\S/.test(all[at - 1] ?? ' ') && /[\p{L}\p{N}]/u.test(all[at + tag.length] ?? '') ? ' ' : ''
  })
  // A line left with nothing but the space an HTML sample wrote (&nbsp;) goes; inside a sentence it's the vendor's word.
  s = s.replace(new RegExp(`^${SP}*(?:&nbsp;${SP}*)+$`, 'gm'), '')
  // A link or an image keeps its words; brackets after a word are an index (foo[0](bar)), not a link.
  // Its words never hold a bracket and its address never a parenthesis, so each try reads only to the next one.
  s = s.replace(/(?<![\w\]])!?\[([^[\]\n]*)\]\([^()\s]*\)/g, '$1')
  // A table's rule line (|---|:--:|) goes; a row keeps its cells, the outer pipes gone.
  // Two runs of spaces never meet with nothing between them, so a long run is read once.
  s = s.replace(new RegExp(`^(?=[^\\n|]*\\|)${SP}*(?:\\|${SP}*)?:?-{3,}:?${SP}*(?:\\|${SP}*:?-{3,}:?${SP}*)*(?:\\|${SP}*)?$\\n?`, 'gm'), '')
  s = s.replace(new RegExp(`^${SP}*\\|(.*)\\|${SP}*$`, 'gm'), (row, cells: string) => (cells.includes('|') ? cells : row))
  // A rule on its own line (--- or * * * or ___) goes; a run of dashes inside a line breaks it into paragraphs.
  s = s.replace(new RegExp(`^${SP}*([-*_])(?:${SP}*\\1){2,}${SP}*$`, 'gm'), '')
  s = s.replace(new RegExp(`(?<!${SP})${SP}*-{3,}${SP}*`, 'g'), '\n\n')
  // Bold and italic marks; a word's own underscores (snake_case, __init__) stay, so __one_word__ is a name, not bold.
  s = s.replace(/\*{2,}/g, '')
  // The bold's words never hold another "__", so each try reads only to the next one.
  s = s.replace(/(^|[^\w])__(?=\S)(?!\w+__(?!\w))((?:[^_\n]|_(?!_))+?)(?<=\S)__(?!\w)/g, '$1$2')
  s = s.replace(/(^|[^\w*])\*(?=[^\s*])([^*\n]*?)(?<=[^\s*])\*(?![\w*])/g, '$1$2')
  s = s.replace(/(^|[^\w])_(?=[^\s_])([^_\n]*?)(?<=[^\s_])_(?!\w)/g, '$1$2')
  // Heading and quote marks at a line's start ("#general" isn't a heading and stays; "> 5 items" and ">= 2" are a
  // comparison, not a quote), and a heading run inside a line.
  s = s.replace(new RegExp(`^${SP}*(?:(?:>(?!${SP}*[\\d=])|#+(?=${SP}|$))${SP}*)+`, 'gm'), '')
  s = s.replace(new RegExp(`(^|${SP})#{2,}(?=${SP})`, 'gm'), '$1')
  // A list item reads as a bullet.
  s = s.replace(new RegExp(`^(${SP}*)[-*+]${SP}`, 'gm'), '$1• ')
  // One space between words, no space at a line's ends, at most one blank line between paragraphs.
  s = s.replace(new RegExp(`${SP}+`, 'g'), ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  return s
}

/** A tool's description as plain text for a person: no markdown marks, emoji or wrapper tags; paragraphs kept. */
export function readableText(raw: string): string {
  let s = raw.replace(/\r\n?/g, '\n')
  // Every pass that changes the text makes it shorter or turns a list mark into "•", so this ends.
  for (let next = pass(s); next !== s; next = pass(s)) s = next
  return s
}

/**
 * A tool's name for a person: its own title (the server's `title`, made plain), else its name made readable
 * (a snake_case or camelCase name reads as words: "List disputes"; an acronym stays one: "HTTPRequest" is
 * "HTTP request"). Never empty while the tool has a name.
 */
export function toolTitle(t: { name: string; title: string | null }): string {
  const own = readableText(t.title ?? '').replace(/\s+/g, ' ')
  if (own !== '') return own
  // A word starts at a capital after a small letter or digit, and before the last capital of a run of 2 or more that
  // goes on in small letters (HTTPRequest), but never between an acronym and its plural s (IDs, getIDs).
  const words = t.name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]{2,})([A-Z][a-z]{2,})/g, '$1 $2').split(/[\s_.-]+/).filter(w => w !== '')
    // A word with two or more capitals is an acronym or a name (HTTP, IDs, OAuth2) and keeps them; any other is small.
    .map(w => ((w.match(/[A-Z]/g)?.length ?? 0) >= 2 ? w : w.toLowerCase())).join(' ')
  return words === '' ? t.name : words[0]!.toUpperCase() + words.slice(1)
}

/** The parts of a text a search marks: runs of plain text and of a searched word (lower case), in order; joined, the text itself. */
export function marked(text: string, words: readonly string[]): { text: string; hit: boolean }[] {
  if (words.length === 0 || text === '') return [{ text, hit: false }]
  const low = text.toLowerCase()
  const hit = new Array<boolean>(text.length).fill(false)
  // Lower-casing can change a string's length (a few letters outside ASCII): then nothing is marked rather than the wrong letters.
  if (low.length === text.length) {
    for (const w of words) for (let i = low.indexOf(w); i !== -1; i = low.indexOf(w, i + 1)) hit.fill(true, i, i + w.length)
  }
  const out: { text: string; hit: boolean }[] = []
  for (let i = 0; i < text.length; i++) {
    const last = out[out.length - 1]
    if (last !== undefined && last.hit === hit[i]) last.text += text[i]
    else out.push({ text: text[i]!, hit: hit[i]! })
  }
  return out
}
