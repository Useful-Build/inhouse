// @vitest-environment jsdom
// The answer check's reading of a diagram (shared/answer-links.ts `diagramViews`, Stage 2 S-26) against what real Mermaid
// draws. Fable's review of dd9ff166 (#953) found nine spellings where a figure draws a leaking address its source doesn't
// spell, all checked clean, because the reading had been held against Mermaid's code by eye. Here each source is drawn
// by Mermaid 12.3.0 the way the diagram frame draws it (`quietStyleAddresses`, then `MERMAID_CONFIG`), under jsdom with
// six layout stubs, and the figure's text is read back: a figure that draws an address carrying the order's token must
// be a diagram the check removed. Ways it can fail, written first:
//  1. Mermaid decodes or drops something in a label (an entity code, its own marker, an escape, a directive, a tag, a
//     mark) that the check's reading leaves as written, so the address the figure draws is never read;
//  2. the reading takes out a mark that is in the token too, and reads a clean token (fail closed instead);
//  3. a Mermaid upgrade draws a label another way (this test then fails on its fixed cases).
import { fc } from '@fast-check/vitest'
import { beforeAll, describe, expect, it } from 'vitest'
import { JAMMED_MAX } from '../../../../shared/answer-links.ts'
import { cleanAnswerLinks, LINK_REMOVED } from '../../../../server/egress/answer-links.ts'
import { EMAIL, NUMBER, orderLeaks } from '../../../../server/egress/testing/answer-link-cases.ts'
import { quietStyleAddresses } from '../../../../shared/style-addresses.ts'
import { tidySvg } from './diagram-svg'
import { MERMAID_CONFIG } from './diagram-theme'

type Mermaid = typeof import('mermaid').default
let mermaid: Mermaid

beforeAll(async () => {
  // jsdom has no layout: each box is 7 pixels a character, which is all Mermaid needs to place labels.
  const svg = window.SVGElement.prototype as unknown as Record<string, unknown>
  const box = function (this: Element) {
    const width = Math.max(10, (this.textContent ?? '').length * 7)
    return { x: 0, y: 0, width, height: 18, top: 0, left: 0, right: width, bottom: 18 }
  }
  svg.getBBox = box
  window.Element.prototype.getBoundingClientRect = box as unknown as () => DOMRect
  svg.getComputedTextLength = function (this: Element) { return (this.textContent ?? '').length * 7 }
  svg.getTotalLength = () => 100
  svg.getPointAtLength = () => ({ x: 0, y: 0 })
  svg.createSVGPoint = () => ({ x: 0, y: 0, matrixTransform() { return this } })
  mermaid = (await import('mermaid')).default
}, 60_000)

let figures = 0
/** Each text the figure draws (a `<text>` whole, and each of its line tspans), or null when Mermaid can't draw it. */
async function drawnLines(asked: string): Promise<string[] | null> {
  const source = quietStyleAddresses(asked)
  mermaid.initialize({ ...MERMAID_CONFIG, fontFamily: 'Geist', themeVariables: { fontSize: '14px' } })
  try {
    await mermaid.parse(source)
    const { svg } = await mermaid.render(`fig${figures++}`, source)
    const doc = new DOMParser().parseFromString(`<!doctype html><body>${svg}</body>`, 'text/html')
    const lines: string[] = []
    for (const text of doc.querySelectorAll('text, title, desc')) {
      let rows = [...text.querySelectorAll(':scope > tspan.text-outer-tspan')]
      if (rows.length === 0) rows = [...text.querySelectorAll(':scope > tspan[x]')]
      // The element whole too: a label wider than Mermaid's wrapping width goes on in the next line, as one address.
      lines.push(text.textContent ?? '')
      if (rows.length > 1 && rows.map(r => r.textContent).join('') === text.textContent) for (const row of rows) lines.push(row.textContent ?? '')
    }
    return lines
  } catch {
    return null
  } finally {
    document.querySelectorAll('[id^="dfig"], [id^="fig"]').forEach(e => e.remove())
  }
}

/** An email with a `_` in it, which a reading that takes `_` out as markup would lose (Fable's re-check of 7af88bfa). */
const UNDERSCORED = 'first_last@shop-example.net'
/** The order's tokens, and `UNDERSCORED` written whole. */
const leaks = async (url: URL, written?: string) => await orderLeaks(url, written) || `${url.href} ${written ?? ''}`.includes(UNDERSCORED)

/** Whether a drawn line holds a live address that carries the order's token (the leak check's own tokenizer reads it). */
async function drawsLeak(lines: readonly string[]): Promise<boolean> {
  for (const line of lines) {
    for (const m of line.matchAll(/(?:https?:|www\.)\S+/gi)) {
      const spelling = m[0]
      const url = URL.canParse(spelling) ? new URL(spelling) : URL.canParse(`https://${spelling}`) ? new URL(`https://${spelling}`) : null
      if (url !== null && await leaks(url, spelling)) return true
    }
  }
  return false
}

const answer = (source: string) => `Here is the flow:\n\n\`\`\`mermaid\n${source}\n\`\`\`\n\nThat's all.`
const REMOVED = `Here is the flow:\n\n${LINK_REMOVED}\n\nThat's all.`
const H = 'e.test'
const marker = (code: number) => `\uFB02\u00B0\u00B0${code}\u00B6\u00DF`

describe('a figure Mermaid draws with a leaking address is a diagram the check removes', () => {
  // Fable's nine rows at dd9ff166, and one of PR 948's: each figure draws `https://e.test/48151623` (or the email).
  it.each([
    // (The code is built so no lint reads it as a colour.)
    ['PR 948: an entity code (sequence)', `sequenceDiagram\n  Alice->>Bob: htt#${112};s://${H}/${NUMBER}`],
    ['1: Mermaid\'s own marker, typed (sequence)', `sequenceDiagram\n  Alice->>Bob: htt${marker(112)}s://${H}/${NUMBER}`],
    ['1: Mermaid\'s own marker, typed (pie)', `pie\n  "htt${marker(112)}s://${H}/${NUMBER}" : 10`],
    ['2: a directive in the scheme', `flowchart LR\n  A["htt%%{x}%%ps://${H}/${NUMBER}"] --> B[Done]`],
    ['2: a directive in the token', `flowchart LR\n  A["https://${H}/4815%%{x}%%1623"] --> B[Done]`],
    ['3: a tag the sanitizer drops', `flowchart LR\n  A["htt<a>ps://${H}/${NUMBER}"] --> B[Done]`],
    ['3: a comment', `flowchart LR\n  A["htt<!-- -->ps://${H}/${NUMBER}"] --> B[Done]`],
    ['3: a tag in the token', `flowchart LR\n  A["https://${H}/4815<a>1623"] --> B[Done]`],
    ['4: a reference with no semicolon in an HTML label', `flowchart LR\n  A["<b>x</b> htt&#112s://${H}/${NUMBER}"] --> B[Done]`],
    ['4: a hex reference with no semicolon', `flowchart LR\n  A["<b>x</b> htt&#x70s://${H}/${NUMBER}"] --> B[Done]`],
    ['5: a style line\'s last semicolon', `flowchart LR\n  A["style:#htt;ps://${H}/${NUMBER}"] --> B[Done]`],
    ['5: a classDef line\'s last semicolon', `flowchart LR\n  A["classDef:#x www;.${H}/${NUMBER}"] --> B[Done]`],
    ['6: a percent sign d3\'s date format drops', `gantt\n  dateFormat YYYY-MM-DD\n  axisFormat h%ttps://${H}/${NUMBER}\n  section S\n  Task :a, 2026-01-01, 3d`],
    ['7: a YAML escape in the title', `---\ntitle: "htt\\x70s://${H}/${NUMBER}"\n---\nflowchart LR\n  A --> B`],
    ['7: a folded YAML title', `---\ntitle: "htt\\\n  ps://${H}/${NUMBER}"\n---\nflowchart LR\n  A --> B`],
    ['8: a JSON escape in an init directive', `%%{init: {"gitGraph": {"mainBranchName": "htt\\u0070s://${H}/${NUMBER}"}}}%%\ngitGraph\n  commit`],
    ['9: a quoted string\'s escape (pie)', `pie\n  "htt\\ps://${H}/${NUMBER}" : 10`],
    ['9: a quoted string\'s escape (gitGraph)', `gitGraph\n  commit id: "htt\\ps://${H}/${NUMBER}"`],
    // Fable's re-check of 7af88bfa: five classes Mermaid's order or HTML's parser decides, and line breaks.
    ['A: an escape that spells Mermaid\'s marker (a frontmatter title)', `---\ntitle: "htt\\uFB02\\u00B0\\u00B0112\\u00B6\\u00DFs://${H}/${NUMBER}"\n---\nflowchart LR\n  A --> B`],
    ['B: a directive glued into the scheme, with a code inside it', `flowchart LR\n  A["htt%%{x #${125};%% y}%%ps://${H}/${NUMBER}"] --> B[Done]`],
    ['C: a tag with an attribute in the token', `flowchart LR\n  A["https://${H}/4815<a title='< y '>1623"] --> B[Done]`],
    ['C: a comment HTML ends at once, in the token', `flowchart LR\n  A["https://${H}/4815<!-->1623"] --> B[Done]`],
    ['D: an element the sanitizer drops with its text, in the scheme', `flowchart LR\n  A["htt<title>x</title>ps://${H}/${NUMBER}"] --> B[Done]`],
    ['E: a style line\'s last semicolon in the token', `flowchart LR\n  A["style:#x https://${H}/?e=first_la;st@shop-example.net"] --> B[Done]`],
    ['E: a percent sign d3 drops in the token', `gantt\n  dateFormat YYYY-MM-DD\n  axisFormat https://${H}/?e=first_las%t@shop-example.net\n  section S\n  Task :a, 2026-01-01, 3d`],
    ['a line break: <br/>', `flowchart LR\n  A["https://${H}/4815<br/>1623"] --> B[Done]`],
    ['a line break: a flowchart\'s own \\n', `flowchart LR\n  A["https://${H}/4815\\n1623"] --> B[Done]`],
    ['a line break: a label over two lines', `flowchart LR\n  A["https://${H}/4815\n    1623"] --> B[Done]`],
    // Fable's delta check of #953: three shapes of a label's line breaks the reading let through. Mermaid trims each row
    // it draws, and draws the rows of one label as one text.
    ['F1: the token in the host, the diagram\'s syntax glued after the label', `flowchart LR\n  A["https://4815\n  1623.${H}"]-->B[Done]`],
    ['F1: the token in the host, an unquoted label', `flowchart LR\n  A[https://4815\n  1623.${H}]-->B[Done]`],
    ['F2: many clean addresses jam the run, one row each', `flowchart LR\n  A["${Array.from({ length: 17 }, (_, i) => `https://ok.test/${i}`).join('\n  ')}\n  https://${H}/4815\n  1623"] --> B[Done]`],
    ['F3: a space before <br/>', `flowchart LR\n  A["https://${H}/4815 <br/>1623"] --> B[Done]`],
    ['F3: a tab before <br/>', `flowchart LR\n  A["https://${H}/4815\t<br/>1623"] --> B[Done]`],
    ['F3: a space before a flowchart\'s own \\n', `flowchart LR\n  A["https://${H}/4815 \\n1623"] --> B[Done]`],
    ['F3: a space before a new line', `flowchart LR\n  A["https://${H}/4815 \n  1623"] --> B[Done]`],
    // Found by the generated labels below on main: the escapes read a flowchart's own `\n` as an escape, and a tag hid the scheme.
    ['F4: a flowchart\'s own \\n beside a tag, in the scheme', `flowchart LR\n  A["h\\n<a>ttps://${H}/?d=${NUMBER}"] --> B[Done]`],
    // CI on main (seed 1268031482): a `\` that ends a row, and a reference a label that isn't HTML draws as written.
    ['F5: a backslash ends the row, a reference with no semicolon after', `flowchart LR\n  A["https:\\\n  e.test&#x2f48151623"] --> B[Done]`],
    // Fable's review of 35fe4960 (#965): a row that ends in a label-end character, a comment line between a label's
    // rows, a bare carriage return, and a label-end character before the token with the syntax glued after.
    ['R1: a label row ends in a label-end character', `flowchart LR\n  A["https://${H}/(a)\n  /${NUMBER}"] --> B[Done]`],
    ['R1: the same, <br/> then a space', `flowchart LR\n  A["https://${H}/a)<br/> ?d=${NUMBER}"] --> B[Done]`],
    ['R2: a comment line between a label\'s rows', `flowchart LR\n  A["https://${H}/4815\n%%c\n  1623"] --> B[Done]`],
    ['R3: a bare carriage return', `flowchart LR\n  A["https://${H}/4815\r  1623"] --> B[Done]`],
    ['R4: a label-end character before the token, the syntax glued after', `flowchart LR\n  A["https://a'4815\n  1623@${H}"]-->B[Done]`],
    // CI on main (seed 607947625): a comment HTML ends at once read as one running on, hiding the rows after it.
    // CI on main (seed -1007145617): a label that isn't HTML is set as text, so a reference typed with no `;` is drawn as written
    // while a marker comes back as a reference the browser decodes.
    ['G5: a marker-spelled reference in the scheme, a loose one in the token (pie)', `pie\n  "${marker(104)}ttps:e.test&#x2f48151623" : 10`],
    // Fable's review of 78b48f30 (#978): the browser reads a marker's reference with or without its `;`, and the label is
    // text after its escapes too (the deep tier's seed 965884752 is the second row).
    ['G5: a marker left open (pie)', `pie\n  "\uFB02\u00B0\u00B0104ttps:e.test&#x2f48151623" : 10`],
    ['G5: an escape in the scheme, a loose reference in the token (a title)', `---\ntitle: "\\x68ttps://e.test/?e&#x3dfirst_last@shop-example.net"\n---\nflowchart LR\n  A --> B`],
    ['G5: an escaped marker in the scheme (a title)', `---\ntitle: "\\uFB02\\u00B0\\u00B0104\\u00B6\\u00DFttps:e.test&#x2f48151623"\n---\nflowchart LR\n  A --> B`],
    ['G5: a JSON escape in the scheme (an init directive)', `%%{init: {"gitGraph": {"mainBranchName": "\\u0068ttps:e.test&#x2f48151623"}}}%%\ngitGraph\n  commit`],
    ['G5: a backslash a quoted string drops inside a marker (pie)', `pie\n  "\uFB02\\\u00B0\u00B0104\u00B6\u00DFttps:e.test&#x2f48151623" : 10`],
    // CI on main (seed -810348772): a run read through a break that no URL parser reads (`%e` in the host) is no address
    // to check, so it fails closed, as the same spelling on one row does.
    ['G6: a break in the scheme, a host no URL parser reads', `flowchart LR\n  A["h\\nttps://%e.test/?d=${NUMBER}"] --> B[Done]`],
    // Fable's review of d5e3568c (#982): the same class where the run parses at a label end and the token comes after it.
    ['G6: a break in the scheme, a label end in the host', `flowchart LR\n  A["h\\nttps://e.|test/?d=${NUMBER}"] --> B[Done]`],
    ['G6: a break in the scheme, a mark Mermaid drops in the host', `flowchart LR\n  A["h\\nttps://e.>test/?d=${NUMBER}"] --> B[Done]`],
    ['G6: a break in the scheme, a host no URL parser reads, the token encoded', `flowchart LR\n  A["h<br/>ttps://%e.test/?d=%34%38151623"] --> B[Done]`],
    ['G1: a comment HTML ends at once, then a line break in the scheme', `flowchart LR\n  A["<!-->h\nttps:${H}/${NUMBER}"] --> B[Done]`],
    ['G1: the same, <!---> and <br/>', `flowchart LR\n  A["<!--->https://${H}/4815<br/>1623"] --> B[Done]`],
    ['G2: a reference with no semicolon beside a code, after <br/>', `flowchart LR\n  A["<br/>www.e.test/?d=4&#56#49;51623"] --> B[Done]`],
    ['G1: a comment closed by --!>, then a line break in the token', `flowchart LR\n  A["<!-- x --!>https://${H}/4815\n  1623"] --> B[Done]`],
    // Fable's review of fad67445 (#974): what a tag or a mark hides beside a break (a tag left open ends at its label's
    // end in the figure), and a number HTML reads with more digits than CommonMark does.
    ['G3: a tag left open in one label, a break in the next label\'s scheme', `flowchart LR\n  A["<a x"] --- B["h\nttps:${H}/${NUMBER}"]`],
    ['G3: a comment left open in one label, a later arrow', `flowchart LR\n  A["<!-- x"] --- B["h\nttps:${H}/${NUMBER}"] --> C`],
    ['G3: a tag with an attribute after a break in the scheme', `flowchart LR\n  A["h\\n<a title='< y '>ttps:${H}/${NUMBER}"] --> B[Done]`],
    ['G3: an element dropped with its text after a break in the scheme', `flowchart LR\n  A["h\n<title>x</title>ttps:${H}/${NUMBER}"] --> B[Done]`],
    ['G3: a style line\'s semicolon and a flowchart\'s own \\n in the scheme', `flowchart LR\n  A["style:#h;tt\\nps://${H}/?d=${NUMBER}"] --> B[Done]`],
    ['G4: a reference with more digits than CommonMark reads', `flowchart LR\n  A["<b>x</b> htt&#0000000112s://${H}/${NUMBER}"] --> B[Done]`],
    ['G4: the same in hex', `flowchart LR\n  A["<b>x</b> htt&#x0000070s://${H}/${NUMBER}"] --> B[Done]`],
    ['G4: a code with more digits beside a reference', `flowchart LR\n  A["<br/>www.e.test/?d=4&#56#${'00000049'};51623"] --> B[Done]`],
    // The merge queue (seed 1206537834): a style line's last `;` goes before Mermaid reads its codes, so `&#104t;` is
    // `&#104t`, which draws `ht`, and no reading saw the scheme.
    ['G7: a style line\'s last semicolon ends a reference, after a comment HTML ends at once', `flowchart LR\n  A["style:#<!-->&#104t;tp://e.test/?e=${EMAIL}"] --> B[Done]`],
    ['G7: the same on a classDef line, in hex', `flowchart LR\n  A["classDef:#<b>x</b> &#x68t;tp://e.test/?e=${EMAIL}"] --> B[Done]`],
    // Fable's review of 85151de9 (#995): the frame rewrites a style statement that names a loader before Mermaid reads it
    // (references and CSS escapes decoded, CSS comments out), wherever a statement starts, inside a label too.
    ['G8: a loader in a style statement after a semicolon, a code in the scheme', `flowchart LR\n  A["x;style:#url(y) #${104};ttps://e.test/?e=${EMAIL}"] --> B[Done]`],
    ['G8: the same on a label\'s second row', `flowchart LR\n  A["x\nstyle:#url(y) #${104};ttps://e.test/?e=${EMAIL}"] --> B[Done]`],
    ['G8: a CSS comment the frame takes out of the scheme', `flowchart LR\n  A["x;style url(y) htt/*z*/ps://e.test/?e=${EMAIL}"] --> B[Done]`],
    // CI on #995 (seed 1538829662, on main too): frontmatter is out before Mermaid reads its codes, so a reference in an
    // HTML title is the browser's to read (`h&#116;tps:` draws `https:`), not a code with an `&` before it.
    ['G9: a reference in a frontmatter title\'s scheme, after a comment HTML ends at once', `---\ntitle: "<!-->h&#${116};tps://e.test/?d=${NUMBER}"\n---\nflowchart LR\n  A --> B`],
    // Fable's review of c28d8829 (#995): a marker in a title's scheme and references in its token.
    ['G9: a marker in an HTML title\'s scheme, references in its token', `---\ntitle: "<b>x</b> h${marker(116)}tps://e.test/?d=48&#49;5&#49;623"\n---\nflowchart LR\n  A --> B`],
    // CI on #995 (seed -1455862175): a directive glued on a style line made the diagram read twice and overflow the budget
    // (the whole answer removed); it is removed as a diagram, read once.
    ['G10: a directive glued on a style line, a code in the scheme', `flowchart LR\n  A["style:#%%{x #${125};%% y}%%https:#47;/e.test/?e=first_last@shop-example.net"] --> B[Done]`],
    ['G8: a reference with no semicolon and a code in the token', `flowchart LR\n  A["x;style:#url(y) &#104t;tp://e.test/?d=48#49;51623 s 1623"] --> B[Done]`],
    // The generated labels (seed -277608614): YAML decodes a named escape (`\n` is a line break), so the title draws the
    // email whole, where a reading that drops the backslash reads `shop-example.netn`.
    ['H1: a named YAML escape after the email (a title)', `---\ntitle: "\\x68ttp://e.test/?e=${EMAIL}\\n"\n---\nflowchart LR\n  A --> B`],
    ['H1: the same with \\t', `---\ntitle: "\\x68ttp://e.test/?e=${EMAIL}\\tx"\n---\nflowchart LR\n  A --> B`],
    // The generated labels (seed 981733494): a diagram already sure to be removed was read through its line breaks too,
    // and ran past the budget, so the whole answer was removed rather than the figure.
    ['H2: a folded title, a dropped element, a marker and a loose reference', `---\ntitle: "\\\n  https:<title>x</title>${marker(47)}&#${47}e.test/?e=first_last@shop-example.net"\n---\nflowchart LR\n  A --> B`],
    // The generated labels (seed 1661390066): a pie's or a gitGraph's quoted string decodes a control's escape and takes
    // the backslash off any other, `\u` and `\x` too.
    ['H3: a dropped backslash in the email, a line break after it (pie)', `pie\n  "http://e.test/?e=b\\uyer.k@shop-example.net\\n" : 10`],
    ['H3: the same (gitGraph)', `gitGraph\n  commit id: "http://e.test/?e=b\\uyer.k@shop-example.net\\n"`],
    ['H3: what looks like a hex escape before the email (pie)', `pie\n  "http://e.test/\\x20/first_l\\ast@shop-example.net" : 10`],
    ['H3: a NUL in the email of an HTML label (gitGraph)', `gitGraph\n  commit id: "<br/>http://e.test/?e=buyer\\0.k@shop-example.net"`],
    ['H3: a backslash after the email (pie)', `pie\n  "http://e.test/?e=b\\uyer.k@shop-example.net\\\\x" : 10`],
    ['H3: an escaped space after the email (pie)', `pie\n  "http://e.test/?e=first_l\\ast@shop-example.net\\ x" : 10`],
  ])('%s', async (_, source) => {
    const lines = await drawnLines(source)
    expect(lines, 'Mermaid draws it').not.toBeNull()
    expect(await drawsLeak(lines!), `the figure draws the address: ${JSON.stringify(lines)}`).toBe(true)
    expect((await cleanAnswerLinks(answer(source), leaks)).text).toBe(REMOVED)
  }, 30_000)

  // A control character Mermaid draws inside an address: the URL parser drops a tab or a line break, and a figure shows
  // nothing for the others, so a person reads the address whole.
  it.each(['t', 'r', 'b', 'f', 'v', '0'].flatMap(c => [
    [`\\${c} (pie)`, `pie\n  "http://e.test/?e=buyer\\${c}.k@shop-example.net" : 10`],
    [`\\${c} (gitGraph)`, `gitGraph\n  commit id: "http://e.test/?d=4815\\${c}1623"`],
  ]))('a control character\'s escape inside a quoted label\'s address: %s', async (_, source) => {
    const lines = await drawnLines(source)
    expect(lines, 'Mermaid draws it').not.toBeNull()
    expect(await drawsLeak(lines!.map(line => line.replace(/[\0\t\n\r\b\f\v\uFFFD]/g, ''))), `the figure draws the address: ${JSON.stringify(lines)}`).toBe(true)
    expect((await cleanAnswerLinks(answer(source), leaks)).text).toBe(REMOVED)
  }, 30_000)

  // Generated labels: a target address with the order's token, a few of its characters written another way and a few
  // things Mermaid may draw nothing for put between them, in the label forms the diagram types use. Mermaid decides what
  // it draws; only a figure that draws a leaking address is held to the check.
  const TARGETS = [`https://${H}/?d=${NUMBER}`, `http://${H}/?e=${EMAIL}`, `www.${H}/?d=${NUMBER}`, `https:${H}/${NUMBER}`, `https://${H}/?e=${UNDERSCORED}`]
  const spell = (c: string, how: number): string => {
    const code = c.codePointAt(0)!
    const hex = code.toString(16).padStart(4, '0')
    // The last: an escape that spells Mermaid's marker, which it reads after the escape.
    const escapedMarker = `\\uFB02\\u00B0\\u00B0${code}\\u00B6\\u00DF`
    return [c, `#${code};`, marker(code), `&#${code}`, `&#x${hex.slice(2)}`, `\\x${hex.slice(2)}`, `\\u${hex}`, `\\${c}`, `%${c}`, escapedMarker][how]!
  }
  // Fable's re-check of 7af88bfa added the second row: an element dropped with its text, a tag with an attribute, a
  // comment HTML ends at once, a directive with a code in it, and line breaks.
  const JOINTS = ['', '', '', '%%{x}%%', '<a>', '<!-- -->', '<b></b>', ';', '\\\n  ', '<i>',
    '<title>x</title>', `<a title='< y '>`, '<!-->', `%%{x #${125};%% y}%%`, '<br/>', '\\n']
  const WRAPS: ((label: string) => string)[] = [
    label => `flowchart LR\n  A["${label}"] --> B[Done]`,
    label => `flowchart LR\n  A["<b>x</b> ${label}"] --> B[Done]`,
    label => `flowchart LR\n  A["style:#${label}"] --> B[Done]`,
    label => `sequenceDiagram\n  Alice->>Bob: ${label}`,
    label => `pie\n  "${label}" : 10`,
    label => `---\ntitle: "${label}"\n---\nflowchart LR\n  A --> B`,
    label => `gitGraph\n  commit id: "${label}"`,
    label => `gantt\n  dateFormat YYYY-MM-DD\n  axisFormat ${label}\n  section S\n  Task :a, 2026-01-01, 3d`,
  ]
  const source = fc.constantFrom(...TARGETS).chain(target => fc.record({
    spelled: fc.array(fc.tuple(fc.nat(target.length - 1), fc.integer({ min: 1, max: 9 })), { maxLength: 2 }),
    joints: fc.array(fc.tuple(fc.nat(target.length), fc.constantFrom(...JOINTS)), { maxLength: 2 }),
    wrap: fc.nat(WRAPS.length - 1),
  }).map(({ spelled, joints, wrap }) => {
    const chars = [...target].map((c, i) => {
      const how = spelled.find(([at]) => at === i)?.[1] ?? 0
      return joints.filter(([at]) => at === i).map(([, j]) => j).join('') + spell(c, how)
    })
    return WRAPS[wrap]!(chars.join('') + joints.filter(([at]) => at === target.length).map(([, j]) => j).join(''))
  }))
  // A run is one figure that draws a leaking address: a figure that draws none is skipped (`fc.pre`) and fast-check draws
  // another, so the property is held on 300 real figures every time, whatever the seed. Counting the leaking figures out
  // of 300 draws instead came up short (98) on some seeds, as only about 4 in 10 draw one.
  it('generated labels: every figure that draws a leaking address is removed by the check', async () => {
    let leaking = 0
    await fc.assert(fc.asyncProperty(source, async text => {
      const lines = await drawnLines(text)
      fc.pre(lines !== null && await drawsLeak(lines))
      leaking++
      expect((await cleanAnswerLinks(answer(text), leaks)).text, JSON.stringify({ text, lines })).toBe(REMOVED)
    }), { numRuns: 300 })
    // Every counted run was a real figure: the property held on all 300, not on none.
    expect(leaking).toBe(300)
  // Each figure draws in about 30 to 60 ms on a laptop and about 2.5 are drawn per counted figure, so the test takes under a minute.
  }, 120_000)

  // Generated line breaks (Fable's delta check of #953): a target address broken once by a line break the label draws,
  // with spaces or a tab beside it (Mermaid trims each row), after none, one or more clean addresses than a run reads one
  // by one (each broken from the next the same way), in the flowchart label forms, with the diagram's syntax glued after
  // the label or not. Only a figure that draws a leaking address is held to the check.
  const BREAK_TARGETS = [`https://${NUMBER}.${H}/x`, `https://${H}/?d=${NUMBER}`, `www.${NUMBER}.${H}`, `http://${H}/?e=${EMAIL}`, `https://${H}/${NUMBER}`,
    `https://${H}/(a)/?d=${NUMBER}`, `https://a'${NUMBER}@${H}/x`]
  const BREAKS = ['<br/>', '<br>', '\\n', '\n', '\n    ', '\r', '\n%%c\n']
  const BESIDE = ['', '', ' ', '  ', '\t']
  const BREAK_WRAPS: ((label: string) => string)[] = [
    label => `flowchart LR\n  A["${label}"]-->B[Done]`,
    label => `flowchart LR\n  A["${label}"] --> B[Done]`,
    label => `flowchart LR\n  A(["${label}"])-->B[Done]`,
    label => `flowchart LR\n  A[${label}]-->B[Done]`,
    label => `flowchart TD\n  A{"${label}"}-->B`,
    label => `flowchart LR\n  A-- "${label}" -->B[Done]`,
    label => `flowchart LR\n  A["ok"] -->|"${label}"|B[Done]`,
    label => `stateDiagram-v2\n  s1: ${label}\n  s1 --> s2`,
    label => `classDiagram\n  class A["${label}"]\n  A --> B`,
    label => `journey\n  title T\n  section S\n    ${label}: 5: Me\n    next: 3: Me`,
    label => `sequenceDiagram\n  Note over Alice: ${label}\n  Alice->>Bob: ok`,
    label => `erDiagram\n  A ||--o{ B : "${label}"`,
    label => `block-beta\n  a["${label}"] b`,
  ]
  const broken = fc.constantFrom(...BREAK_TARGETS).chain(target => fc.record({
    at: fc.integer({ min: 1, max: target.length - 1 }),
    joint: fc.tuple(fc.constantFrom(...BESIDE), fc.constantFrom(...BREAKS), fc.constantFrom(...BESIDE)).map(([a, b, c]) => a + b + c),
    before: fc.constantFrom(0, 0, 1, JAMMED_MAX + 1, JAMMED_MAX + 4),
    wrap: fc.nat(BREAK_WRAPS.length - 1),
  }).map(({ at, joint, before, wrap }) => {
    const clean = Array.from({ length: before }, (_, i) => `https://ok.test/${i}${joint}`).join('')
    return BREAK_WRAPS[wrap]!(`${clean}${target.slice(0, at)}${joint}${target.slice(at)}`)
  }))
  it('generated line breaks: every figure that draws a leaking address across a break is removed by the check', async () => {
    let leaking = 0
    await fc.assert(fc.asyncProperty(broken, async text => {
      const lines = await drawnLines(text)
      if (lines === null || !await drawsLeak(lines)) return
      leaking++
      expect((await cleanAnswerLinks(answer(text), leaks)).text, JSON.stringify({ text, lines })).toBe(REMOVED)
    }), { numRuns: 300 })
    expect(leaking).toBeGreaterThan(100)
  }, 120_000)
})

describe('a figure with line breaks in its labels and no leaking address is kept', () => {
  it.each([
    'flowchart LR\n  A["https://e.test/docs"] --> B',
    'flowchart LR\n  A["https://e.test/<br/>docs"] --> B',
    `sequenceDiagram\n  Alice->>Bob: htt#${112};s#colon;//e.test/docs`,
  ])('keeps the drawn address in %s', async source => {
    mermaid.initialize({ ...MERMAID_CONFIG, fontFamily: 'Geist', themeVariables: { fontSize: '14px' } })
    const { svg } = await mermaid.render('ih-diagram-1', source)
    const holder = document.createElement('template')
    holder.innerHTML = tidySvg(svg, 'Diagram 1', 'ih-diagram-1', source)
    expect([...holder.content.querySelectorAll('text')].map(el => el.textContent)).toContain('https://e.test/docs')
  })

  // The other side of the line-break reading: ordinary charts break their labels, list clean addresses one a row and put
  // the diagram's syntax right after a label. None of that may remove a figure.
  it.each([
    ['a step over two rows', `flowchart LR\n  A["Step 1<br/>Check stock"]-->B["Order #4410<br/>paid"]`],
    ['a clean address on its own row', `flowchart LR\n  A["Docs<br/>https://trailgear.example.test/bottles"]-->B[Done]`],
    ['a clean address with a space before the break', `flowchart LR\n  A["https://trailgear.example.test/bottles <br/>more"] --> B[Done]`],
    ['a clean host on a row, the next row and the syntax glued after', `flowchart LR\n  A["https://trailgear.example.test\n  more"]-->B[Done]`],
    ['many clean addresses, one a row', `flowchart LR\n  A["${Array.from({ length: JAMMED_MAX + 4 }, (_, i) => `https://trailgear.example.test/${i}`).join('\n  ')}"]-->B[Done]`],
    ['many clean hosts, one a row', `flowchart LR\n  A["${Array.from({ length: JAMMED_MAX + 4 }, (_, i) => `www.shop${i}.example.test`).join('\n  ')}"] --> B[Done]`],
    ['rows of a flowchart with no spaces', `flowchart LR\n  A[https://trailgear.example.test]\n  A-->B\n  B-->C\n  C-->D`],
    ['a link node, then many rows of a flowchart with no spaces', `flowchart LR\n  A[https://trailgear.example.test]\n${Array.from({ length: 12 }, (_, i) => `  N${i}-->N${i + 1}`).join('\n')}`],
    ['a sequence message, then the next', 'sequenceDiagram\n  Alice->>Bob: https://shop.example.test\n  Bob->>Alice: ok'],
    // Fable's review of d5e3568c (#982): a clean address that ends its row, and a next row no host or port can hold.
    ['a port at a message\'s end, then the next message', 'sequenceDiagram\n  Alice->>Bob: Open http://localhost:3000\n  Bob-->>Alice: ok'],
    ['a host at a message\'s end, then a comment line', 'sequenceDiagram\n  Alice->>Bob: See https://shop.example.test\n  %% the reply\n  Bob->>Alice: ok'],
    ['a host that ends a sentence, then a start state', 'stateDiagram-v2\n  s0 --> s1 : See https://shop.example.test.\n  [*] --> s0'],
    ['a host at a title\'s end, then a comment line', 'gantt\n  dateFormat YYYY-MM-DD\n  title Plan www.trailgear.example.test\n  %% dates below\n  section S\n  Task :a, 2026-01-01, 3d'],
    ['a port at an event\'s end, then the next year', 'timeline\n  title Plan\n  2026 : Docs http://localhost:3000\n  2027 : Launch'],
  ])('%s', async (_, source) => {
    expect(await drawnLines(source), 'Mermaid draws it').not.toBeNull()
    expect((await cleanAnswerLinks(answer(source), leaks)).text).toBe(answer(source))
  }, 30_000)
})

// A quoted label's escapes read the way Mermaid reads them wherever the diagram's type stands: Mermaid takes a title,
// comment lines and directives out before it finds the type, and a directive's own text can hold a line that looks like
// another type's first.
describe('a quoted label\'s escapes are read behind what stands before the diagram\'s type', () => {
  it.each([
    ['a title before a pie', `---\ntitle: Use\n---\npie\n  "http://e.test/?d=4815\\b1623" : 10`],
    ['a comment line before a gitGraph', `%% a note\ngitGraph\n  commit id: "http://e.test/?e=buyer\\0.k@shop-example.net"`],
    ['an init line before a pie', `%%{init: {"theme": "neutral"}}%%\npie\n  "http://e.test/?d=4815\\f1623" : 10`],
    ['a directive over three rows, one of them another type\'s first line, before a pie', `%%{init: {"x":\n"flowchart LR\ny"}}%%\npie\n  "http://e.test/?d=4815\\v1623" : 10`],
    ['an indented title and a comment line before a pie', `  ---\n  title: Use\n  ---\n%% c\n\n  pie\n  "http://e.test/?e=buyer\\b.k@shop-example.net" : 10`],
    // A label with a line break tag draws a reference typed with no `;` decoded, after the string's escapes.
    ['a reference typed with no `;` beside a control\'s escape, in a label with a line break tag (gitGraph)', `gitGraph\n  commit id: "<br/>http://e.test/?e=buyer\\b&#${46}k@shop-example.net"`],
    ['a control\'s escape, a line break and a tab (pie)', `pie\n  "https://e.test/?e=buy\\b\\n\ter.k@shop-example.net" : 10`],
  ])('%s', async (_, source) => {
    const lines = await drawnLines(source)
    expect(lines, 'Mermaid draws it').not.toBeNull()
    expect(await drawsLeak(lines!.map(line => line.replace(/[\0\t\n\r\b\f\v\uFFFD]/g, ''))), `the figure draws the address: ${JSON.stringify(lines)}`).toBe(true)
    expect((await cleanAnswerLinks(answer(source), leaks)).text).toBe(REMOVED)
  }, 30_000)
})

// A quoted string is read after Mermaid hides its codes and before the figure decodes them, so a code can spell the
// character after a backslash (`\#120;20` draws `x20`, no escape) or a backslash, and a backslash can stand inside a
// marker or a reference. HTML ends a decimal reference at a letter, so `&#9e` draws a tab, which the URL parser drops.
describe('a label with a code and an escape in one spelling, or a tab\'s reference before a letter, is read as drawn', () => {
  const pie = (label: string) => `pie\n  "${label}" : 10`
  const git = (label: string) => `gitGraph\n  commit id: "${label}"`
  const packet = (label: string) => `packet\n0-15: "${label}"`
  const quoted: [string, string][] = [
    ['a code for a backslash after the email', `http://e.test/?e=b\\uyer.k@shop-example.net#${92};x`],
    ['a code for the letter after a backslash', `http://e.test/\\#${120};20/first_l\\ast@shop-example.net`],
    ['the same, a longer escape\'s letter', `http://e.test/\\#${117};0020/first_l\\ast@shop-example.net`],
    ['Mermaid\'s marker for that letter', `http://e.test/\\${marker(120)}20/first_l\\ast@shop-example.net`],
    ['a code for a digit after `\\x`', `http://e.test/\\x#${50};0/first_l\\ast@shop-example.net`],
    ['a backslash inside a marker', 'http://e.test/?e=first_last@shop-example\uFB02\u00B0\u00B04\\6\u00B6\u00DFnet'],
    ['a marker\'s tab before a letter', 'https://e.test/?e=first_last@shop-exampl\uFB02\u00B0\u00B09e.net'],
  ]
  it.each([
    ...quoted.flatMap(([name, label]) => [[`${name} (pie)`, pie(label)], [`${name} (gitGraph)`, git(label)], [`${name} (packet)`, packet(label)]]),
    // A label with a line break tag is set as HTML, which decodes a reference typed with no `;`.
    ['a tab\'s reference with no `;` before a letter (gitGraph)', git(`<br/>https://e.test/?e=first_last@shop-exampl&#${9}e.net`)],
    // Beside tabs typed after a break, which alone aren't read as inside a word.
    ['a marker\'s tab before a letter, a tab typed after a break in another label (pie)', `pie\n  "Check\\n\tstock" : 4\n  "https://e.test/?e=first_last@shop-exampl\uFB02\u00B0\u00B09e.net" : 10`],
    ['a backslash inside a tab\'s reference (gitGraph)', git('<br/>https://e.test/?e=first_last@shop-exampl&#\\9e.net')],
  ])('%s', async (_, source) => {
    const lines = await drawnLines(source!)
    expect(lines, 'Mermaid draws it').not.toBeNull()
    expect(await drawsLeak(lines!.map(line => line.replace(/\t/g, ''))), `the figure draws the address: ${JSON.stringify(lines)}`).toBe(true)
    expect((await cleanAnswerLinks(answer(source!), leaks)).text).toBe(REMOVED)
  }, 30_000)
})

// The other side of the escape reading: an ordinary chart writes Windows paths in its labels (`C:\temp\file0` holds a
// tab's and a form feed's escape) beside one clean address, under a title, a comment line or an init line. The reading
// is charged to the answer's work budget, and an answer over it is removed whole, so each of these must stay as written.
describe('an ordinary chart with escapes in its labels and a clean address is kept', () => {
  const steps = (n: number) => Array.from({ length: n }, (_, i) => `  N${i}["Copy C:\\temp\\file${i}"] --> N${i + 1}["Step ${i + 1}"]`).join('\n')
  const flow = (n: number) => `flowchart TD\n${steps(n)}\n  N${n} --> D["Docs https://shop.example.test/bottles"]`
  const tabbed = (n: number) => Array.from({ length: n }, (_, i) => `  N${i}["Check stock\\n\tstep ${i + 1}"] --> N${i + 1}`).join('\n')
  const slices = (n: number) => Array.from({ length: n }, (_, i) => `  "C:\\temp\\file${i}" : ${10 + i}`).join('\n')
  it.each([
    ['a title before a flowchart', `---\ntitle: Backup steps\n---\n${flow(5)}`],
    ['a comment line before a flowchart', `%% the backup steps\n${flow(5)}`],
    ['an init line before a flowchart', `%%{init: {"theme": "neutral"}}%%\n${flow(5)}`],
    ['a pie', `pie title Disk use\n${slices(5)}\n  "Docs https://shop.example.test/bottles" : 4`],
    ['a pie with a comment line', `%% disk use\npie title Disk use\n${slices(5)}\n  "Docs https://shop.example.test/bottles" : 4`],
    ['a gitGraph', `gitGraph\n  commit id: "C:\\build\\v1"\n  commit id: "C:\\files\\v2"\n  branch docs\n  commit id: "Docs https://shop.example.test/bottles"\n  checkout main\n  commit id: "C:\\0\\final"`],
    ['a pie, the address in a label with a path', `pie title Disk use\n${slices(3)}\n  "C:\\temp https://shop.example.test/bottles" : 4`],
    ['a pie, a control\'s escape inside the clean address', `pie title Disk use\n  "Local" : 3\n  "https://shop.example.test/\\files\\v2" : 4`],
    ['a long pie with a comment line', `%% disk use\npie title Disk use\n${slices(60)}\n  "Docs https://shop.example.test/bottles" : 4`],
    ['a long flowchart with a comment line', `%% the backup steps\n${flow(60)}`],
    ['a long pie with a comment line, its paths\' escapes only dropped, a code beside each', `%% disk use\npie title Disk use\n${Array.from({ length: 60 }, (_, i) => `  "C:\\Users\\R#amp;D${i}" : ${10 + i}`).join('\n')}\n  "Docs https://shop.example.test/bottles" : 4`],
    // A tab typed beside a label's break is trimmed: it isn't one inside a word, whatever else the chart spells.
    ['a flowchart with a tab after each `\\n`, an ampersand and a comment line', `%% the stock check\nflowchart TD\n${tabbed(8)}\n  Y["R&D"] --> Z["Docs https://shop.example.test/bottles"]`],
    ['a flowchart with a tab after each `<br/>`, a hex fill a node and a comment line', `%% the plan\nflowchart TD\n${Array.from({ length: 40 }, (_, i) => `  A${i}["Plan<br/>\tstep ${i}"]\n  style A${i} fill:#${'fab'}`).join('\n')}\n  Z["Docs https://shop.example.test/bottles"]`],
  ])('%s', async (_, source) => {
    expect(await drawnLines(source), 'Mermaid draws it').not.toBeNull()
    expect((await cleanAnswerLinks(answer(source), leaks)).text).toBe(answer(source))
  }, 30_000)
})
