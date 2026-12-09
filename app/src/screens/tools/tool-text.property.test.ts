// A vendor's tool description, made readable. Ways it could break, written first:
//  - a marker survives because taking another one out uncovered it (`**` around a backtick, "# " after a tag);
//  - it adds text (an ellipsis, a heading turned into words), so a short description grows;
//  - it eats real words: snake_case names, "#general", "<channel_id>", "<workspace name>", Slack's "<@U123>", a plain
//    "3 - 2", "> 5 items", an index (foo[0](bar)), a path's "\new", or a joiner inside Hindi; or glues two words
//    together where a tag stood between them (a<br/>b);
//  - it runs paragraphs together, or leaves blank lines and stray spaces where the marks were;
//  - it loops forever on a mark it rewrites into another mark.
import { fc, test } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { runs } from '../../../shared/testing/prop-runs'
import { readableText, toolTitle } from './tool-text'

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
    ['a table keeps its cells, not its rule', '| Name | Type |\n|---|:---:|\n| id | string |', 'Name | Type\nid | string'],
    ['a path keeps its backslashes when the text around it is escaped', 'Reads C:\\new\\table.txt and stops.\\nNext line.', 'Reads C:\\new\\table.txt and stops.\nNext line.'],
    ['a lone backslash-n between letters is not an escape', 'Saves to C:\\new', 'Saves to C:\\new'],
    ['an index is not a link, and a comparison is not a quote', 'Use foo[0](bar).\n> 5 items need >= 2 pages.', 'Use foo[0](bar).\n> 5 items need >= 2 pages.'],
    ['a joiner inside Hindi stays, one beside an emoji goes', 'क्\u200Dष 👍\u200D ok', 'क्\u200Dष ok'],
    ['nothing but emoji or rules reads as nothing', '❌ ✅\n---\n|---|---|', ''],
    ['plain text as it is', 'Reads messages from a Slack channel, newest first.', 'Reads messages from a Slack channel, newest first.'],
    ['nothing', '', ''],
  ])('%s', (_, raw, want) => {
    expect(readableText(raw)).toBe(want)
  })

  // Ordinary words with markup around them, a space between each: every word the vendor wrote is still there.
  const word = fc.stringMatching(/^[a-z]{2,8}$/)
  test.prop([fc.array(fc.oneof({ weight: 2, arbitrary: word.map(w => ({ w })) }, { weight: 3, arbitrary: piece.map(m => ({ m })) }), { maxLength: 30 })], { numRuns: runs('default') })(
    'keeps every plain word, whatever markup is around it', parts => {
      const raw = parts.map(p => ('w' in p ? p.w : p.m)).join(' ')
      const out = readableText(raw)
      for (const p of parts) if ('w' in p) expect(out, `${JSON.stringify(p.w)} from ${JSON.stringify(raw)}`).toContain(p.w)
    },
  )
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
  ])('%j reads %s', (t, want) => {
    expect(toolTitle(t)).toBe(want)
  })
  test.prop([fc.stringMatching(/^[A-Za-z0-9_.-]{1,30}$/), fc.option(vendorText)], { numRuns: runs('default') })('a tool with a name (as tool names are written) is never untitled', (name, title) => {
    expect(toolTitle({ name, title }).trim()).not.toBe('')
  })
})
