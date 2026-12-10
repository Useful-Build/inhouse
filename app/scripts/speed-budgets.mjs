#!/usr/bin/env node
// Prints the speed bench's clock budgets (e2e/real/speed-budgets.json) from one or two bench results: the `.jsonl` of
// the lines a dispatch printed (app/evals/results/<date>-speed-*.jsonl) or the log itself. Two files, ideally two
// dispatches on the same commit, let the rule add the spread between them. The rule and the gated numbers are in
// e2e/support/speed-budget.ts; docs/ci.md "Clock budgets" says when to regenerate.
//   node scripts/speed-budgets.mjs <results.jsonl> [<second.jsonl>] > e2e/real/speed-budgets.json
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { parseBenchLines, proposeBudgets, validateBudgets } from '../e2e/support/speed-budget.ts'

const paths = process.argv.slice(2)
if (paths.length < 1 || paths.length > 2) {
  console.error('usage: node scripts/speed-budgets.mjs <results.jsonl> [<second.jsonl>] > e2e/real/speed-budgets.json')
  process.exit(2)
}
const files = paths.map(p => ({ name: basename(p), lines: parseBenchLines(readFileSync(p, 'utf8')) }))
for (const f of files) if (f.lines.length === 0) throw new Error(`${f.name} holds no speedBench lines`)
const budgets = validateBudgets(proposeBudgets(files))
if (Object.keys(budgets.scenarios).length === 0) throw new Error('no scenario had enough values to budget')
process.stdout.write(`${JSON.stringify(budgets, null, 2)}\n`)
