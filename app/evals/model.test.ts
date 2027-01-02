import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { EVAL_EFFORT, EVAL_MODEL } from './model.ts'

const appDir = path.resolve(import.meta.dirname, '..')
const source = (file: string) => fs.readFileSync(path.join(appDir, file), 'utf8')

/** Every eval runner that has a default model, with the text that takes it from the shared constant. */
const DEFAULTS: Record<string, string> = {
  'evals/run.ts': 'model: { type: \'string\', default: EVAL_MODEL }',
  'evals/anytool/run.ts': 'model: { type: \'string\', default: EVAL_MODEL }',
  'evals/capability/run.ts': 'model: { type: \'string\', default: EVAL_MODEL }',
  'evals/capability/product.ts': 'o.model ?? EVAL_MODEL',
  'evals/injection/run.ts': 'model: { type: \'string\', default: EVAL_MODEL }',
  'evals/morning-check/run.mjs': 'model: { type: \'string\', default: EVAL_MODEL }',
  'evals/exfiltration/store-data/run.mjs': 'model: { type: \'string\', default: EVAL_MODEL }',
  'evals/targets/product.ts': 'opts.model ?? EVAL_MODEL',
  'evals/charts/run.ts': 'export const MODEL = EVAL_MODEL',
  'scripts/nightly/evals.mjs': '\'--model\', EVAL_MODEL, \'--effort\', EVAL_EFFORT',
}

/** A model id or picker given as a fallback: a parseArgs default, a `??` or `||`, or a MODEL constant. */
const OWN_DEFAULT = /(?:\bdefault:|\?\?|\|\||\bMODEL\s*=)\s*['"`](?:claude-[a-z]+-[\d-]+|opus|sonnet|haiku)['"`]/

const runnerSources = ['evals', 'scripts/nightly'].flatMap((root) =>
  fs.readdirSync(path.join(appDir, root), { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.(ts|mjs)$/.test(f) && !/\.test\./.test(f) && !f.split(path.sep).includes('results'))
    .map((f) => path.join(root, f)))

describe('the eval runners\' default model', () => {
  it('is Opus 5.6 at medium', () => {
    expect([EVAL_MODEL, EVAL_EFFORT]).toEqual(['claude-opus-5-6', 'medium'])
  })
  it.each(Object.entries(DEFAULTS))('%s takes it from the shared constant', (file, use) => {
    expect(source(file)).toContain(use)
  })
  it('is named by no runner on its own', () => {
    expect(runnerSources.length).toBeGreaterThan(Object.keys(DEFAULTS).length)
    expect(runnerSources.filter((f) => f !== path.join('evals', 'model.ts') && OWN_DEFAULT.test(source(f)))).toEqual([])
  })
})
