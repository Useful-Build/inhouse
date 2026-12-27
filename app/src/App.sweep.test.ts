// @vitest-environment jsdom
// Every page of the product app over every kind of answer the server may give (testing/app-sweep/). Hand-written tests
// answer with the case their author had in mind; what broke pages before was a state, a kind or a missing field nobody had.
import { expect, test } from 'vitest'
import { ANSWERS } from './agent/http/schemas'
import { LONG, TROUBLE, answer, placeOf, plainly, variedRuns } from './testing/app-sweep/answers'
import { stubBrowser } from './testing/app-sweep/app'
import { NEVER_EMPTY } from './testing/app-sweep/promises'
import { PAGES, smallest, visit } from './testing/app-sweep/sweep'

stubBrowser()

test.each(PAGES)('%s opens over any answers the server may give', async (name, link) => {
  for (const choose of [plainly, ...variedRuns()]) {
    const wrong = await visit(link, choose)
    if (wrong === null) continue
    const why = await smallest(link, choose)
    expect.fail(`${name} is wrong: ${wrong}\nIt is when the server answers:\n${why.map(w => `  ${w}`).join('\n') || '  anything'}`)
  }
}, 60_000)

test('the answers hold every kind of everything, and every place the sweep knows by name', () => {
  const unmade = new Map<string, Set<string>>()
  for (const choose of [plainly, ...variedRuns()]) for (const [name, schema] of Object.entries(ANSWERS)) answer(schema, name, (at, of, hides) => {
    const place = placeOf(at).name
    const left = unmade.get(place) ?? new Set(of)
    const i = choose(at, of, hides)
    left.delete(of[i]!)
    unmade.set(place, left)
    return i
  })
  expect([...unmade].filter(([place, left]) => place.endsWith(' kind') && left.size > 0), 'kinds no run shows: give their list more items in LONG (answers.ts)').toEqual([])
  expect([...TROUBLE, ...LONG.keys(), ...NEVER_EMPTY].filter(place => !unmade.has(place)), 'places no answer has any more').toEqual([])
})
