// Round 3: a style line's address is taken out before Mermaid draws it in the frame (the frame's policy would stop the
// load, but the figure is meant to be drawn clean). Ways it could break, written first: an address in a classDef, style
// or linkStyle line reaches Mermaid; a spelling with a character reference, a backslash, a `;`, a space, a CSS comment
// or a Mermaid directive gets past; a line that isn't CSS (a label that mentions `url(`) is changed.
import { describe, expect, it } from 'vitest'
import { quietStyleAddresses } from './style-addresses'
import { FETCH_ATTACK_SAMPLES } from '../../shared/diagram-types'

/**
 * Whether a line still names a loading function, read loosely: spaces, `;`, CSS comments and Mermaid directives out and
 * character references and hex escapes read, so a spelling Mermaid or the browser would join back up counts.
 */
const loads = (line: string) => /(?<!inert-)\b(?:url|image-set|image|src|cross-fade|element)\(/i.test(line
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
    // Round 3 (Sonnet): spellings that came through unchanged.
    ['a hex escape with no space after it', '  classDef x background:\\75rl(/x)'],
    ['a semicolon before the bracket', '  classDef x background:url;(/x)'],
    ['a semicolon inside the name', '  classDef x background:ur;l(/x)'],
    ['a CSS comment inside the name', '  classDef x background:u/**/rl(/x)'],
    ['a Mermaid directive inside the name', '  classDef x background:url%%{x}%%(/x)'],
    ['capitals and a space', '  classDef x background:URL (/x)'],
  ])('makes %s inert', (_, line) => {
    const out = quietStyleAddresses(`flowchart LR\n${line}`)
    expect(loads(line), 'the oracle reads the line as loading').toBe(true)
    expect(loads(out.split('\n')[1]!)).toBe(false)
    expect(out.split('\n')[0]).toBe('flowchart LR')
  })

  it('changes no other line, nor a style line with no address', () => {
    const source = 'flowchart LR\n  A["see url(x) and image(y)"] --> B\n  classDef ok fill:none,stroke-width:2px\n  class A ok'
    expect(quietStyleAddresses(source)).toBe(source)
  })

  // Round 3 (Sonnet): named for what it checks: the style lines of the shared attack samples, read loosely (above).
  it('leaves no loading function in a style line of any shared attack sample', () => {
    for (const sample of FETCH_ATTACK_SAMPLES) {
      for (const line of quietStyleAddresses(sample).split('\n')) {
        if (/(?:^|;)\s*(?:classDef|style|linkStyle)\b/.test(line)) expect(loads(line), `${sample}: ${line}`).toBe(false)
      }
    }
  })
})
