// A vendor's tool description, made readable. Ways it could break, written first:
//  - a marker survives because taking another one out uncovered it (`**` around a backtick, "# " after a tag);
//  - it adds text (an ellipsis, a heading turned into words), so a short description grows;
//  - it eats real words: snake_case names, "#general", "<channel_id>", "<workspace name>", Slack's "<@U123>", a plain
//    "3 - 2", "> 5 items", an index (foo[0](bar)), a path's "\new", or a joiner inside Hindi; or glues two words
//    together where a tag stood between them (a<br/>b);
//  - it runs paragraphs together, or leaves blank lines and stray spaces where the marks were;
//  - it reads a lone "\n" a vendor wrote on purpose (`joined with "\n"`) as escaped JSON and breaks the line there;
//  - it loops forever on a mark it rewrites into another mark, or reads a long line once per mark in it.
// A search's marks (`marked`): the parts don't join back to the text, or a searched word isn't marked, or other text is.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { runs } from './testing/prop-runs.ts'
import { DEEP, doublingRatio } from './testing/wall-clock.ts'
import { marked, readableText, toolTitle } from './tool-text.ts'

/** The marks readableText promises to take out, each as a test on its result. */
const LEFT: readonly [string, (s: string) => boolean][] = [
  ['a code tick', s => s.includes('`')],
  ['a bold mark', s => s.includes('**')],
  // "> 5" and ">= 2" are a comparison and stay.
  ['a heading or quote mark at a line start', s => /^[^\S\n]*(?:>(?![^\S\n]*[\d=])|#+(?:[^\S\n]|$))/m.test(s)],
  ['a rule', s => s.includes('---')],
  ['a closing tag', s => /<\/[A-Za-z][\w.-]*>/.test(s)],
  ['an emoji', s => /\p{Emoji_Presentation}|\uFE0F|\u20E3|\p{Extended_Pictographic}\u200D|\u200D\p{Extended_Pictographic}/u.test(s)],
  ['a table rule', s => /^[^\S\n]*\|?(?:[^\S\n]*:?-{3,}:?[^\S\n]*\|)+/m.test(s)],
  ['a run of blank lines', s => s.includes('\n\n\n')],
  ['space at an end', s => s !== s.trim() || / \n|\n /.test(s)],
]

// Text built mostly from the pieces vendors write, so markers meet each other and real words often.
const piece = fc.constantFrom(
  '#', '##', '### ', '# ', '>', '> ', '*', '**', '***', '_', '__', '`', '```', '```json', '~~~', '-', '- ', '---', '-----', '+ ',
  '<examples>', '</examples>', '<example description="a">', '<br/>', '<workspace name>', '\\n', '\\"', '|---|---|', '| a | b |', 'C:\\new\\table.txt', '<b>', '</b>', '<channel_id>', '<@U123>', '<#C1>', '[docs](https://x.example/a)', '![logo](a.png)',
  '❌', '✅', '⚠️', '🚀', '👍🏽', '1️⃣', '🇺🇸', '©', '→', '\n', '\n\n', '\n\n\n', ' ', '  ', '\t', '\r\n', '\u00A0',
  'word', 'snake_case_name', '__init__', '#general', 'a.b', '3 - 2', '(', ')', ':', 'Use', 'keywords',
)
const vendorText = fc.oneof(
  { weight: 4, arbitrary: fc.array(piece, { maxLength: 40 }).map(a => a.join('')) },
  { weight: 1, arbitrary: fc.string({ unit: 'binary', maxLength: 80 }) },
)

describe('readableText', () => {
  test.prop([vendorText], { numRuns: runs('default') })('leaves none of the marks it takes out, and never grows the text', raw => {
    const out = readableText(raw)
    for (const [what, has] of LEFT) expect(has(out), `${what} in ${JSON.stringify(out)} from ${JSON.stringify(raw)}`).toBe(false)
    expect(out.length).toBeLessThanOrEqual(raw.length)
  })

  test.prop([vendorText], { numRuns: runs('default') })('is settled: reading its own result changes nothing', raw => {
    const out = readableText(raw)
    expect(readableText(out)).toBe(out)
  })

  test.each([
    ['headings, bold and ticks', '## Search\n**stripe_data_search**: Start here. Requires `search_string`.', 'Search\nstripe_data_search: Start here. Requires search_string.'],
    ['a rule between paragraphs, inline as on one line', 'Reads a channel. --- Split your query into 2 fields.', 'Reads a channel.\n\nSplit your query into 2 fields.'],
    ['a rule on its own line', 'First part.\n\n---\n\nSecond part.', 'First part.\n\nSecond part.'],
    ['an emoji used as a warning', 'Require both. ❌ Semantic search is not available.', 'Require both. Semantic search is not available.'],
    ['wrapper tags, with Slack mentions kept', '<examples>\nUser: in:<#CX1234> from:<@U123456>\n</examples>', 'User: in:<#CX1234> from:<@U123456>'],
    ['a placeholder that never closes', 'Pass <channel_id> to read it.', 'Pass <channel_id> to read it.'],
    ['list items as bullets, numbers kept', 'It takes:\n- question (str): the question.\n* language (str, optional)\n1. keywords', 'It takes:\n• question (str): the question.\n• language (str, optional)\n1. keywords'],
    ['a code fence', 'Example:\n```json\n{"intent": "x"}\n```\nDone.', 'Example:\n{"intent": "x"}\nDone.'],
    ['a link keeps its words', 'See [the docs](https://docs.example/a) first.', 'See the docs first.'],
    ['italic marks, word underscores kept', 'Use *only* the _public_ search, not snake_case_name or __init__.', 'Use only the public search, not snake_case_name or __init__.'],
    ['a channel name is not a heading', '#general is the default.', '#general is the default.'],
    ['a quote', '> keywords: ["Project"]', 'keywords: ["Project"]'],
    ['tags with attributes, and text escaped as for JSON', '<example description="List pages">\\nCall it with {\\"query\\": \\"x\\"}.</example>', 'Call it with {"query": "x"}.'],
    ['placeholders with a space stay', 'Pass <workspace name> and <user id>.', 'Pass <workspace name> and <user id>.'],
    ['a tag between two words is a space', 'a<br/>b and <b>bold</b>, then c<br>d', 'a b and bold, then c<br>d'],
    ['the space left of an HTML sample goes, one in a sentence stays', 'Drop in blocks:\n<div class="text">Hello world!</div>\n<div class="image">&nbsp;</div>\nWrite &nbsp; for a space.', 'Drop in blocks:\nHello world!\n\nWrite &nbsp; for a space.'],
    ['a table keeps its cells, not its rule', '| Name | Type |\n|---|:---:|\n| id | string |', 'Name | Type\nid | string'],
    ['a path keeps its backslashes when the text around it is escaped', 'Reads C:\\new\\table.txt and stops.\\nNext line.\\nLast.', 'Reads C:\\new\\table.txt and stops.\nNext line.\nLast.'],
    ['a path ends before an escape that starts a sentence', 'Reads C:\\new\\table.txt\\nNext and \\"q\\"', 'Reads C:\\new\\table.txt\nNext and "q"'],
    ['one escape in quotes is what the vendor meant', 'Lines are joined with "\\n".', 'Lines are joined with "\\n".'],
    ['one bare escape is what the vendor meant', 'Separate items with \\n (a newline).', 'Separate items with \\n (a newline).'],
    ['a quoted tab stays', 'Print "\\t" for tabs', 'Print "\\t" for tabs'],
    ['quoted escapes stay even when the text around them is escaped', 'Join with "\\n".\\nSplit on "\\t".\\nDone.', 'Join with "\\n".\nSplit on "\\t".\nDone.'],
    ['an escape in a code span reads as quoted', 'Use `\\n` and `\\t`.', 'Use "\\n" and "\\t".'],
    ['a lone backslash-n between letters is not an escape', 'Saves to C:\\new', 'Saves to C:\\new'],
    ['an index is not a link, and a comparison is not a quote', 'Use foo[0](bar).\n> 5 items need >= 2 pages.', 'Use foo[0](bar).\n> 5 items need >= 2 pages.'],
    ['a joiner inside Hindi stays, one beside an emoji goes', 'क्\u200Dष 👍\u200D ok', 'क्\u200Dष ok'],
    ['nothing but emoji or rules reads as nothing', '❌ ✅\n---\n|---|---|', ''],
    ['plain text as it is', 'Reads messages from a Slack channel, newest first.', 'Reads messages from a Slack channel, newest first.'],
    ['nothing', '', ''],
  ])('%s', (_, raw, want) => {
    expect(readableText(raw)).toBe(want)
  })

  // Ordinary words with markup around them, a space between each: every word the vendor wrote is still there. Words
  // carry digits, end punctuation and backslash sequences, and at most one is a lone escape a vendor wrote on purpose
  // ("\n", `"\t"`, a Windows path); with one in the text, no escaped piece is drawn, since two escapes are escaped JSON.
  const word = fc.stringMatching(/^[a-z0-9]{1,4}(?:\\[dws][a-z0-9]{1,3})?[.,:;!?%]?$/).filter(w => /[a-z0-9]/.test(w))
  const lone = fc.constantFrom('\\n', '\\t', '"\\n"', '"\\t"', 'x\\ny', 'C:\\new\\table.txt', 'C:\\temp\\notes')
  const ESCAPED = new Set(['\\n', '\\"', 'C:\\new\\table.txt'])
  const plain = piece.filter(m => !ESCAPED.has(m))
  const textOf = (one: string | null) => fc.array(fc.oneof({ weight: 2, arbitrary: word.map(w => ({ w })) }, { weight: 3, arbitrary: (one === null ? piece : plain).map(m => ({ m })) }), { maxLength: 30 })
    .chain(parts => one === null ? fc.constant(parts) : fc.nat(parts.length).map(i => [...parts.slice(0, i), { w: one }, ...parts.slice(i)]))
  test.prop([fc.option(lone).chain(textOf)], { numRuns: runs('default') })(
    'keeps every plain word, whatever markup is around it', parts => {
      const raw = parts.map(p => ('w' in p ? p.w : p.m)).join(' ')
      const out = readableText(raw)
      for (const p of parts) if ('w' in p) expect(out, `${JSON.stringify(p.w)} from ${JSON.stringify(raw)}`).toContain(p.w)
    },
  )

  // Each mark the cleaner reads, repeated along one line: doubling the line about doubles the time, never quadruples it.
  it.runIf(DEEP)('reads a long line of any mark in time linear in its length', () => {
    const shapes: [string, (k: number) => string][] = [
      ['table cells', k => '|a'.repeat(k)], ['spaced pipes', k => '| '.repeat(k) + 'x'], ['table rule', k => '|' + '---|'.repeat(k) + 'x'],
      ['bold underscores', k => '__a '.repeat(k)], ['italic underscores', k => '_a'.repeat(k)], ['stars', k => '*a'.repeat(k)],
      ['spaces', k => ' '.repeat(k) + 'x'], ['open brackets', k => '['.repeat(k) + 'x'], ['unclosed links', k => '[a]('.repeat(k)],
      ['escapes', k => '"\\n '.repeat(k)], ['open tags', k => '<a '.repeat(k)], ['attributes', k => '<a' + ' b=1'.repeat(k)],
    ]
    for (const [name, at] of shapes) expect(doublingRatio(k => { readableText(at(k)) }, 50_000), name).toBeLessThan(3)
  })
})

describe('toolTitle', () => {
  test.each([
    [{ name: 'list_disputes', title: null }, 'List disputes'],
    [{ name: 'listOpenDisputes', title: '' }, 'List open disputes'],
    [{ name: 'stripe-api.read', title: '  ' }, 'Stripe api read'],
    [{ name: 'notion_fetch', title: 'Fetch a **Notion** page' }, 'Fetch a Notion page'],
    [{ name: 'x_1', title: '❌' }, 'X 1'],
    [{ name: '_', title: null }, '_'],
    [{ name: 'HTTPRequest', title: null }, 'HTTP request'],
    [{ name: 'getURL_v2', title: null }, 'Get URL v2'],
    [{ name: 'run_SQL_query', title: null }, 'Run SQL query'],
    [{ name: 'OAuth2Token', title: null }, 'OAuth2 token'],
    [{ name: 'IDs_list', title: null }, 'IDs list'],
    [{ name: 'getIDs', title: null }, 'Get IDs'],
  ])('%j reads %s', (t, want) => {
    expect(toolTitle(t)).toBe(want)
  })
  test.prop([fc.stringMatching(/^[A-Za-z0-9_.-]{1,30}$/), fc.option(vendorText)], { numRuns: runs('default') })('a tool with a name (as tool names are written) is never untitled', (name, title) => {
    expect(toolTitle({ name, title }).trim()).not.toBe('')
  })
})

describe('marked', () => {
  const word = fc.constantFrom('camp', 'a', 'Send', 'zz')
  test.prop([fc.string({ maxLength: 60 }).map(t => `${t} Campaign send`), fc.array(word, { maxLength: 3 })], { numRuns: runs('default') })(
    'joins back to the text, and marks exactly the letters inside a searched word, case ignored', (text, ws) => {
      const words = ws.map(w => w.toLowerCase())
      const parts = marked(text, words)
      expect(parts.map(p => p.text).join('')).toBe(text)
      const low = text.toLowerCase()
      if (low.length !== text.length) return
      const want = [...text].map((_, i) => words.some(w => { for (let j = Math.max(0, i - w.length + 1); j <= i; j++) if (low.startsWith(w, j)) return true; return false }))
      expect(parts.flatMap(p => [...p.text].map(() => p.hit))).toEqual(want)
    })
  it('marks every place a word is, and nothing with no words', () => {
    expect(marked('Get campaign messages for a Campaign', ['campaign'])).toEqual([
      { text: 'Get ', hit: false }, { text: 'campaign', hit: true }, { text: ' messages for a ', hit: false }, { text: 'Campaign', hit: true },
    ])
    expect(marked('Get campaigns', [])).toEqual([{ text: 'Get campaigns', hit: false }])
  })
})
