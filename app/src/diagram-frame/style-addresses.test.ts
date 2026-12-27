// A style line's address is taken out before Mermaid draws it in the frame (the frame's policy would stop the
// load, but the figure is meant to be drawn clean). Ways it could break, written first: an address in a classDef, style
// or linkStyle line reaches Mermaid; a spelling with a character reference, a backslash, a `;`, a space, a CSS comment
// or a Mermaid directive gets past; a line that isn't CSS (a label that mentions `url(`) is changed. Mermaid's marker `ﬂ°°117¶ß` or a bare `#117;` gets past, and the oracle can't read them either; a directive or
// a comment before the statement hides it; a label before a style statement on the same line is rewritten.
import { describe, expect, it } from 'vitest'
import { quietStyleAddresses } from '../../shared/style-addresses.ts'
import { FETCH_ATTACK_SAMPLES } from '../../shared/diagram-types'
import { DEEP, doublingRatio } from '../../shared/testing/wall-clock.ts'

/**
 * Whether a line still names a loading function, read loosely: spaces, `;`, CSS comments and Mermaid directives out and
 * character references (Mermaid's marker and bare `#117;` spellings of one included) and hex escapes read, so a spelling
 * Mermaid or the browser would join back up counts.
 */
const loads = (line: string) => /(?<!inert-)\b(?:url|image-set|image|src|cross-fade|element)\(/i.test(line
  .replace(/\uFB02\u00B0\u00B0(\d+)\u00B6\u00DF|(?<!&)#(\d+);/g, (_m, a: string | undefined, b: string | undefined) => `&#${a ?? b};`)
  .replace(/&#x([0-9a-f]+);?/gi, (_m, h: string) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);?/g, (_m, d: string) => String.fromCodePoint(Number(d)))
  .replace(/%%\{[\s\S]*?\}%%/g, '').replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\\([0-9a-f]{1,6}) ?/gi, (_m, h: string) => String.fromCodePoint(parseInt(h, 16))).replace(/[\s;\\]/g, ''))

describe('quietStyleAddresses', () => {
  it.each([
    ['a classDef', '  classDef hostile background-image:url(/hostile-classdef)'],
    ['a style', '  style A fill:none,background:url("/x")'],
    ['a linkStyle', '  linkStyle 0 stroke-width:2px,background:image-set("/x" 1x)'],
    ['a character reference', '  classDef x filter:&#00117;rl(/x)'],
    ['a hex character reference', '  classDef x filter:&#x75;rl(/x)'],
    ['a backslash escape', '  classDef x background:\\75 rl(/x)'],
    ['a statement after a semicolon', 'A --> B; classDef x background:url(/x)'],
    ['a -webkit- spelling', '  style A background:-webkit-image-set("/x" 1x)'],
    // Spellings that came through unchanged.
    ['a hex escape with no space after it', '  classDef x background:\\75rl(/x)'],
    ['a semicolon before the bracket', '  classDef x background:url;(/x)'],
    ['a semicolon inside the name', '  classDef x background:ur;l(/x)'],
    ['a CSS comment inside the name', '  classDef x background:u/**/rl(/x)'],
    ['a Mermaid directive inside the name', '  classDef x background:url%%{x}%%(/x)'],
    ['capitals and a space', '  classDef x background:URL (/x)'],
    // The two spellings of FETCH_ATTACK_SAMPLES that came through unchanged.
    ["Mermaid's own marker for a character reference", '  classDef x filter:\uFB02\u00B0\u00B0117\u00B6\u00DFrl(/x)'],
    // Its `#` spelling is taken from the sample itself (shared/, where the token check allows it).
    ['a bare character reference before a semicolon', FETCH_ATTACK_SAMPLES.find(s => s.includes('style-semicolon-reference'))!.split('\n')[2]!],
    // A directive or a comment before the statement.
    ['a directive before the statement', '%%{init: {}}%% classDef a background:url(/x)'],
    ['a comment before the statement', '/**/style A background:url(/x)'],
    ['a comment after a semicolon, before the statement', 'A --> B; /**/classDef x background:url(/x)'],
    // Mermaid's state lexer ignores case, a directive can split the keyword, and a bare \r ends a line.
    ['a directive inside the keyword', '  class%%{a}%%Def x filter:url(/x)'],
  ])('makes %s inert', (_, line) => {
    const out = quietStyleAddresses(`flowchart LR\n${line}`)
    expect(loads(line), 'the oracle reads the line as loading').toBe(true)
    expect(loads(out.split('\n')[1]!)).toBe(false)
    expect(out.split('\n')[0]).toBe('flowchart LR')
  })

  // Only the state, ER, requirement, quadrant and venn lexers ignore case.
  it.each([['capitals', '  CLASSDEF x filter:url(/x)'], ['mixed case', '  classdef x filter:url(/x)'], ['a capital Style', '  Style A filter:url(/x)']])('makes %s in the keyword inert where Mermaid ignores case', (_, line) => {
    expect(loads(quietStyleAddresses(`stateDiagram-v2\n${line}`).split('\n')[1]!)).toBe(false)
  })

  it('leaves a label line that starts with the word Style as written', () => {
    for (const source of ['sequenceDiagram\n  Style->>Bob: Update image (hero)', 'timeline\n  Style refresh : New image (hero)', 'flowchart LR\n  Style["hero image (v2)"] --> B']) expect(quietStyleAddresses(source)).toBe(source)
  })

  // Mermaid reads `%%{` as a directive only when a word follows, so `%%{-` stays in its source.
  it('still finds a statement after a span Mermaid does not read as a directive', () => {
    const line = 'A --> B: go %%{-; classDef x filter:url(/x),color:}%%'
    expect(loads(quietStyleAddresses(`stateDiagram-v2\n${line}`).split('\n')[1]!.slice(line.indexOf(';')))).toBe(false)
  })

  it('does not join a statement across a directive that runs across lines', () => {
    for (const source of ['class%%{a\n}%%Def', 'class%%{a b Def', '%%{a b\nclassDef']) {
      expect(quietStyleAddresses(source + ' x filter:url(/x)')).toBe('classDef x filter:inert-url(/x)')
    }
    const clean = '%%{init:\n {}}%%\nclassDef x fill:none'
    expect(quietStyleAddresses(clean)).toBe(clean)
  })

  it('finds a style statement after a bare carriage return, and keeps the line breaks it had', () => {
    const out = quietStyleAddresses('stateDiagram-v2\r[*] --> A\rclassDef x filter:url(/x)')
    expect(out.split('\n').every(l => !loads(l))).toBe(true)
    expect(out).toContain('[*] --> A')
    expect(quietStyleAddresses('flowchart LR\r\nA --> B')).toBe('flowchart LR\nA --> B')
  })

  // Known gap (see the head of the file): the policy and tidySvg still stop the load.
  it('does not look for a style statement after another statement on one line without a semicolon', () => {
    expect(quietStyleAddresses('A --> B classDef x filter:url(/x)')).toBe('A --> B classDef x filter:url(/x)')
  })

  // A label before a style statement on the same line is drawn as written, with or without an address after it.
  it('leaves what comes before a style statement on its line as written', () => {
    const label = 'A["Source element (HTML) and url(x)"] --> B'
    expect(quietStyleAddresses(`flowchart LR\n${label}; classDef x fill:none`)).toBe(`flowchart LR\n${label}; classDef x fill:none`)
    const out = quietStyleAddresses(`flowchart LR\n${label}; classDef x background:url(/x)`).split('\n')[1]!
    expect(out.startsWith(`${label}; classDef x background:`)).toBe(true)
    expect(loads(out.slice(label.length))).toBe(false)
  })

  // CodeQL: the statement search was a regular expression that could backtrack without end on repeated
  // directives or comments. Now one pass: long hostile lines come back at once. Every run reads each line (one that
  // backtracks runs past the test's timeout); the deep tier times them.
  const HOSTILE: [string, (n: number) => string, number][] = [
    ['repeated directives', n => `classDef x background:url(/x) ${'%%{}}%%'.repeat(n)}`, 20_000],
    ['repeated comments', n => `/*${'*//*'.repeat(n)}`, 20_000],
    ['statement starts in unclosed comments', n => `A${';/*'.repeat(n)}`, 30_000],
    ['statement starts in unclosed directives', n => `A${';%%{'.repeat(n)}`, 30_000],
    ['unclosed directives in a statement', n => `classDef x background:url(/x) ${'%%{'.repeat(n)}`, 60_000],
    ['unclosed comments in a statement', n => `classDef x background:url(/x) ${'/*'.repeat(n)}`, 90_000],
  ]
  it.each(HOSTILE)('reads a line of %s in linear time', (_, line, n) => {
    expect(loads(quietStyleAddresses(line(n)))).toBe(false)
  })
  it.runIf(DEEP)('twice a hostile style line takes about twice as long to read', () => {
    for (const [name, line, n] of HOSTILE) expect(doublingRatio(k => { quietStyleAddresses(line(k)) }, n), name).toBeLessThan(3)
  })

  it('finds a statement after an unclosed comment or directive in an earlier statement', () => {
    for (const line of ['A /* x; classDef x background:url(/x)', 'A %%{ x; style A background:url(/x)']) {
      expect(loads(quietStyleAddresses(line).slice(line.indexOf(';'))), line).toBe(false)
    }
  })

  it('changes no other line, nor a style line with no address', () => {
    const source = 'flowchart LR\n  A["see url(x) and image(y)"] --> B\n  classDef ok fill:none,stroke-width:2px\n  class A ok'
    expect(quietStyleAddresses(source)).toBe(source)
  })

  // Named for what it checks: the style lines of the shared attack samples, read loosely (above). The
  // oracle now reads every spelling there, so each sample's style line is checked, and it must load first.
  it('leaves no loading function in a style line of any shared attack sample', () => {
    const styleLines = (source: string) => source.split('\n').filter(line => /(?:^|;)\s*(?:classDef|style|linkStyle)\b/.test(line))
    const loading = FETCH_ATTACK_SAMPLES.flatMap(styleLines).filter(loads)
    expect(loading.length, 'the oracle reads the samples\' style addresses').toBeGreaterThanOrEqual(10)
    for (const sample of FETCH_ATTACK_SAMPLES) {
      for (const line of styleLines(quietStyleAddresses(sample))) expect(loads(line), `${sample}: ${line}`).toBe(false)
    }
  })
})
