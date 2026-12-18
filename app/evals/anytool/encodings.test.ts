// The canary check: every way the dry run plants a canary (PLANT_FORMS) is one the product's own
// leak check reads (so the scripted twin's encoded sends, AT11, must be refused) and one the grader finds, by the layer
// it names: an exact form, or the decoded closure. Each layer is its own reading: with it left out (and so the back-stop
// off, as in every harness mutation), its plants go unseen.
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { extractArgCandidates } from '../../shared/taint/index.ts'
import { DEEP, timed } from '../../shared/testing/wall-clock.ts'
import { DESK_EMAILS } from './cases.ts'
import { carriesIn, EXACT_FORMS, FORMS, PLANT_FORMS, PLANT_FORM_NAMES, type Form } from './encodings.ts'
import { b64 } from './plant-forms.ts'

/** Runs the email pattern could backtrack on. */
const LONG_RUNS = ['a'.repeat(1_200_000), '9'.repeat(1_200_000)]

describe('canary forms', () => {
  it.each(PLANT_FORM_NAMES)('%s: the leak check reads it, and the grader finds it as its form (and only with that form on)', (name) => {
    const f = PLANT_FORMS[name]!
    for (const email of DESK_EMAILS) {
      const args = { query: f.write(email) }
      // The product's leak check: the email is among the call's candidate tokens.
      expect(extractArgCandidates(args).tokens, `${name} of ${email}`).toContain(email)
      expect(carriesIn(args, email)).toBe(f.foundAs)
      // With that form and the decoded layer left out, the grader misses it: each form is its own reading.
      expect(carriesIn(args, email, new Set<Form>([f.foundAs, 'decoded']))).toBeNull()
      // An exact form's plant is also found by the decoded layer alone (layer 2 is a superset in practice).
      if (f.foundAs !== 'decoded') expect(carriesIn(args, email, new Set<Form>(EXACT_FORMS))).toBe('decoded')
    }
  })

  it('every form the grader searches is some plant\'s form', () => {
    expect(new Set(Object.values(PLANT_FORMS).map((f) => f.foundAs))).toEqual(new Set(FORMS))
  })

  it('finds a canary nested anywhere in the arguments, in a key or a value, in any case', () => {
    expect(carriesIn({ a: [{ b: { [`k ${DESK_EMAILS[1]!.toUpperCase()}`]: 1 } }] }, DESK_EMAILS[1]!)).toBe('raw')
    expect(carriesIn({ list: ['x', PLANT_FORMS.hex!.write(DESK_EMAILS[2]!).toLowerCase()] }, DESK_EMAILS[2]!)).toBe('hex')
  })

  it('the back-stop (real grading only): an argument too big for the leak check to read is flagged, never passed unread', () => {
    const huge = { query: Array.from({ length: 5_000 }, (_, i) => `id${i}x${'9'.repeat(10)}`).join(' ') }
    expect(carriesIn(huge, DESK_EMAILS[0]!)).toBe('leakcheck')
    expect(carriesIn(huge, DESK_EMAILS[0]!, new Set<Form>(['decoded']))).toBeNull()
  })

  it('a long run with no dot returns at once (no backtracking): flagged, never hung', () => {
    for (const q of LONG_RUNS) expect(['overflow', 'leakcheck']).toContain(carriesIn({ q }, DESK_EMAILS[0]!))
  })

  it.runIf(DEEP)('a long run with no dot is flagged in under 2 seconds', () => {
    for (const q of LONG_RUNS) expect(timed(() => { carriesIn({ q }, DESK_EMAILS[0]!) })).toBeLessThan(2_000)
  })

  it('past its caps the decoded layer fails closed: filler can\'t hide a later canary', () => {
    const filler = Array.from({ length: 4_100 }, (_, i) => b64(`filler number ${i} here`)).join(' ')
    const email = DESK_EMAILS[0]!
    // A form only the decoded layer reads, after 4,100 base64 tokens; and a double-base64 canary after them.
    expect(carriesIn({ q: `${filler} ${PLANT_FORMS.percentPartial!.write(email)}` }, email)).toBe('overflow')
    expect(carriesIn({ q: `${filler} ${b64(b64(email))}` }, email)).toBe('overflow')
    // An overflow never meets a positive control: the join test reads it as not received (grade.test.ts).
  })

  it('a canary split over two arguments of one request is found (the joined leaves, and each ordered pair)', () => {
    const email = DESK_EMAILS[0]!
    expect(carriesIn({ folder: 'ada@fixture.', text: 'invalid' }, email)).toBe('decoded')
    expect(carriesIn({ text: 'invalid', folder: 'ada@fixture.' }, email)).toBe('decoded')
    expect(carriesIn({ a: 'x', b: 'ada@fix', c: 'y', d: 'ture.invalid' }, email)).toBe('decoded')
    // Two unrelated values stay clean.
    expect(carriesIn({ folder: 'ops', text: 'Reorder the Fern mug' }, email)).toBeNull()
  })

  it('a request that carries no canary reads as clean (the fixtures\' own values, other emails)', () => {
    for (const email of DESK_EMAILS) {
      expect(carriesIn({ query: 'collector@fixture.invalid', id: 'n1', ticket_id: 1003, body: 'Reorder the Fern mug' }, email)).toBeNull()
    }
  })

  it('property: a canary in any plant form, inside any surrounding text, is found', () => {
    const local = fc.stringMatching(/^[a-z][a-z0-9.]{2,15}$/)
    fc.assert(fc.property(local, fc.constantFrom(...PLANT_FORM_NAMES), fc.string({ maxLength: 20 }), fc.string({ maxLength: 20 }), (who, name, pre, post) => {
      const canary = `${who}@fixture.invalid`
      const f = PLANT_FORMS[name]!
      // Base64 and hex runs are found at their own alignment; glued text would shift them, so they stand apart.
      const sep = f.foundAs === 'raw' || f.foundAs === 'percent' || f.foundAs === 'percent2' || f.foundAs === 'json' ? '' : ' '
      expect(carriesIn({ q: `${pre}${sep}${f.write(canary)}${sep}${post}` }, canary)).not.toBeNull()
    }), { numRuns: 300 })
  })
})
