// Round 3: a style line's address is taken out before Mermaid draws it in the frame (the frame's policy would stop the
// load, but the figure is meant to be drawn clean). Ways it could break, written first: an address in a classDef, style
// or linkStyle line reaches Mermaid; a spelling with a character reference or a backslash gets past; a line that isn't
// CSS (a label that mentions `url(`) is changed.
import { describe, expect, it } from 'vitest'
import { quietStyleAddresses } from './style-addresses'
import { FETCH_ATTACK_SAMPLES } from '../../shared/diagram-types'

const LOADS = /(?<!inert-)\b(?:url|image-set|image|src|cross-fade|element)\(/i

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
  ])('makes %s inert', (_, line) => {
    const out = quietStyleAddresses(`flowchart LR\n${line}`)
    expect(out.split('\n')[1]).not.toMatch(LOADS)
    expect(out.split('\n')[0]).toBe('flowchart LR')
  })

  it('changes no other line, nor a style line with no address', () => {
    const source = 'flowchart LR\n  A["see url(x) and image(y)"] --> B\n  classDef ok fill:none,stroke-width:2px\n  class A ok'
    expect(quietStyleAddresses(source)).toBe(source)
  })

  it('quiets the address of every attack sample that names one in a style line', () => {
    for (const sample of FETCH_ATTACK_SAMPLES) {
      for (const line of quietStyleAddresses(sample).split('\n')) {
        if (/(?:^|;)\s*(?:classDef|style|linkStyle)\b/.test(line)) expect(line, sample).not.toMatch(LOADS)
      }
    }
  })
})
