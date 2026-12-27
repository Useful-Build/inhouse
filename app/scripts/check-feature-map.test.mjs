// The feature map check: each mistake main's single-file map really had fails it, a clean map passes.
import { describe, expect, test } from 'vitest'
import { checkMap, coveredFields, splitUnmapped } from './check-feature-map.mjs'

const INDEX = [
  '# Inhouse feature map', '', '## Areas', '', '- [Today](docs/features/today.md)', '', '## Gaps', '', '- none',
  '', '## Unmapped specs', '', '- `e2e/api/webhooks.spec.ts`', '',
].join('\n')
const TODAY = [
  '# Today', '', 'Today: findings', '  Path:     Today',
  '  Covered:  e2e/today-redesign.spec.ts, src/state/today.test.ts (the store step), and', '            hub/connectors/slack/delivery.test.ts',
].join('\n')
const SPECS = ['e2e/today-redesign.spec.ts', 'e2e/api/webhooks.spec.ts']
const FILES = new Set(['e2e/today-redesign.spec.ts', 'e2e/api/webhooks.spec.ts', 'src/state/today.test.ts', 'hub/connectors/slack/delivery.test.ts'])

const run = ({ index = INDEX, today = TODAY, specs = SPECS, featureFiles = ['today.md'] } = {}) => checkMap({
  files: [{ name: 'index.md', text: index }, { name: 'area/today.md', text: today }],
  specs, exists: p => FILES.has(p), featureFiles, linked: new Set(['today.md']),
})

describe('feature map check', () => {
  test('a clean map passes', () => {
    expect(run()).toEqual([])
  })

  test('a Covered path that does not exist fails, on a continuation line too (main named hub/connections/ for hub/connectors/)', () => {
    expect(run({ today: TODAY.replace('hub/connectors/', 'hub/connections/') })).toEqual([
      'area/today.md:5: Covered names hub/connections/slack/delivery.test.ts, which doesn\'t exist',
    ])
  })

  test('a spec or test named without its folder fails in a Covered field, on a continuation line too (main named `run.test.ts`)', () => {
    const today = TODAY + ', `run.test.ts` (the sender gone),\n            today-redesign.spec.ts and AskCard.revisit.test.tsx'
    expect(run({ today })).toEqual(['run.test.ts', 'today-redesign.spec.ts', 'AskCard.revisit.test.tsx']
      .map(name => `area/today.md:5: Covered names ${name} without its folder: write its path from app/`))
    expect(run({ today: TODAY + ', server/outbox/group/run.test.ts' })).toEqual(["area/today.md:5: Covered names server/outbox/group/run.test.ts, which doesn't exist"])
  })

  test('brace shorthand fails (main named five api specs as one)', () => {
    const today = TODAY + '\nProduct proof: `e2e/api/{today,activity,bell,library,routines}.spec.ts` on the test build.'
    expect(run({ today })).toEqual([
      'area/today.md: brace shorthand `e2e/api/{today,activity,bell,library,routines}.spec.ts`: name each path in full',
    ])
  })

  test('a line over the cap fails (main had one of 15,592 characters)', () => {
    expect(run({ today: TODAY + '\n  Expected: ' + 'x'.repeat(1000) })).toEqual([
      'area/today.md:7: line is 1012 characters (cap 1000); wrap it',
    ])
  })

  test('a spec no area names and the list leaves out fails (main named about 30 specs nowhere)', () => {
    expect(run({ index: INDEX.replace('- `e2e/api/webhooks.spec.ts`', '') })).toEqual([
      'e2e/api/webhooks.spec.ts: no area names it; add it to its entry\'s Covered line or to Unmapped specs',
    ])
  })

  test('the unmapped list stays honest: no gone spec, no spec an area names', () => {
    const index = INDEX.replace('- `e2e/api/webhooks.spec.ts`', '- `e2e/api/webhooks.spec.ts`\n- `e2e/gone.spec.ts`\n- `e2e/today-redesign.spec.ts`')
    expect(run({ index })).toEqual([
      'Unmapped specs lists e2e/gone.spec.ts, which doesn\'t exist',
      'Unmapped specs lists e2e/today-redesign.spec.ts, which the map names: drop it from the list',
    ])
  })

  test('an area file the index does not link fails', () => {
    expect(run({ featureFiles: ['today.md', 'orphan.md'] })).toEqual(['docs/features/orphan.md: not linked from the index'])
  })

  test('a path is read whole: .tsx is not .ts, .json is not .js, .jsonc is not .json', () => {
    const files = new Set([...FILES, 'src/ui/Today.ts', 'ops/tables/a.js', 'ops/tables/b.json'])
    const today = TODAY + '\n  Covered:  src/ui/Today.tsx, ops/tables/a.json and ops/tables/b.jsonc'
    expect(checkMap({
      files: [{ name: 'index.md', text: INDEX }, { name: 'area/today.md', text: today }],
      specs: SPECS, exists: p => files.has(p), featureFiles: ['today.md'], linked: new Set(['today.md']),
    })).toEqual([
      "area/today.md:7: Covered names src/ui/Today.tsx, which doesn't exist",
      "area/today.md:7: Covered names ops/tables/a.json, which doesn't exist",
      "area/today.md:7: Covered names ops/tables/b.jsonc, which doesn't exist",
    ])
  })

  test('a Covered field runs over its indented continuation lines only', () => {
    expect(coveredFields(TODAY)).toEqual([{ line: 5, text: TODAY.split('\n').slice(4).map(l => l.trim()).join(' ').replace(/^/, '  ') }])
  })

  test('the unmapped section is split out of the index', () => {
    const { listed, rest } = splitUnmapped(INDEX)
    expect(listed).toEqual(['e2e/api/webhooks.spec.ts'])
    expect(rest).not.toContain('webhooks')
  })
})
