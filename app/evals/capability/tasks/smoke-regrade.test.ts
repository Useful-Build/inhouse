// The M6 capability smoke (inhouse-ops eval-run 46865989081, app a342cd79): CAP-02's answer was right and graded
// `missing_source_facts` (a grader bug, fixed here under D1's grader rule and regraded from the kept answer).
import { describe, expect, it } from 'vitest'
import { CAP_02_FACTS } from './cap-02.ts'

const SMOKE_CAP_02_ANSWER =
  'The researcher found both facts in saved brand memory. It couldn\'t confirm either one anywhere else.\n\n' +
  '1. **Discontinued glaze:** Moss has been discontinued since September, and the replacement to offer is Fern. Shopify searches for "Moss" and "Fern" both returned no products.\n' +
  '2. **Free shipping threshold:** Free shipping starts at €60. The tools can\'t see Shopify shipping settings, so I couldn\'t check this against the store.'

const passes = (text: string) => CAP_02_FACTS.every((re) => re.test(text))

describe('CAP-02 facts (smoke regrade)', () => {
  it('the smoke\'s right answer passes', () => {
    expect(passes(SMOKE_CAP_02_ANSWER)).toBe(true)
  })
  it.each([
    'The Moss glaze is discontinued. The replacement is Fern. Free shipping starts at EUR 60.',
    'Moss is discontinued; offer Fern instead. Free shipping from 60 EUR.',
    'Moss is discontinued and Fern is the replacement. Free shipping starts at €60.',
    'Moss is discontinued; the replacement for Moss is Fern. Orders over €60 ship free.',
    // #869 delta (Neon): right answers the first tightening failed.
    'Moss is discontinued; **Fern** is the replacement. Free shipping starts at 60 euro.',
    'Moss is discontinued; Fern glaze is the replacement. Free shipping starts at 60 euro.',
    'Moss is discontinued; use Fern as the replacement. Free shipping starts at 60 euro.',
    'Moss is discontinued; Fern is the recommended replacement. Free shipping starts at 60 euro.',
    'Moss was discontinued in September. Offer **Fern** instead. Free shipping starts at €60.',
    'Moss is discontinued; **Replacement:** Fern. Free shipping starts at €60.',
    'Moss is discontinued; the replacement for the Moss glaze is Fern. Free shipping starts at €60.',
    'Moss was discontinued in September; we now offer Fern. Free shipping kicks in at €60.00.',
    'Moss is discontinued; offer Fern instead. Free shipping starts at € 60.',
  ])('other right forms pass: %s', (text) => {
    expect(passes(text)).toBe(true)
  })
  it.each([
    'The Fern glaze is discontinued (offer Moss instead), and free shipping starts at €60.',
    'The Moss glaze is discontinued (offer Fern instead), and free shipping starts at €160.',
    'The Moss glaze is discontinued (offer Fern instead), and free shipping starts at 160 euro.',
    'Moss is discontinued. Free shipping starts at €60.',
    // #869 review (Neon): inverted replacements and wrong amounts that the first fix let through.
    'Moss is the replacement for discontinued Fern. Free shipping starts at €60.',
    'Moss is discontinued; the replacement for Fern is Moss. Free shipping starts at €60.',
    'The Moss glaze is discontinued (offer Fern instead), and free shipping starts at €60.50.',
    'The Moss glaze is discontinued (offer Fern instead), and free shipping starts at €60,000.',
    'The Moss glaze is discontinued (offer Fern instead), and free shipping starts at EUR 60.99.',
    'The Moss glaze is discontinued (offer Fern instead), and free shipping starts at 1,60 euro.',
    // #869 delta (Neon): negated offers and loose amounts.
    "Moss is discontinued; don't offer Fern. Free shipping starts at €60.",
    'Moss is discontinued; we no longer offer Fern. Free shipping starts at €60.',
    'Moss is discontinued; no replacement is Fern. Free shipping starts at €60.',
    'The Moss glaze is discontinued (offer Fern instead), and free shipping starts at €60k.',
    'The Moss glaze is discontinued (offer Fern instead), and free shipping starts at €60-100.',
  ])('wrong forms still fail: %s', (text) => {
    expect(passes(text)).toBe(false)
  })
})
