// Part of `npm run lint` (so `ci`): a layout read inside `expect(...)` in a Playwright spec is read again until it holds.
// `expect(await row.boundingBox())` or `expect(await list.evaluate(el => el.scrollTop))` reads the page once, at whatever
// frame the runner is on: a late font, a lazy view or a composer still opening moves it by a pixel, and the test fails on
// code that hasn't changed. `await expect.poll(() => list.evaluate(el => el.scrollTop)).toBe(0)` reads until it settles.
//
// What it refuses, in every *.spec.ts under e2e/: an `expect(...)` or `expect.soft(...)` whose argument awaits a layout
// read (LAYOUT below), written there or in a function of the same file that it calls (`expect(await fromBottom(page))`).
// Fine as they are: `expect.poll(...)`, and anything inside an `expect(async () => { ... }).toPass()`, which retry.
// Known gaps, for review: a read kept in a variable first (a before and after comparison needs one), and a helper from
// another file.
//
// The sites that were there before the rule are counted by file in check-layout-reads.allow.json. The count must match:
// one more fails, and so does one fewer until the number is lowered, so it only goes down. The gate makes a change to
// that file Lane 4.
// Usage, in app/: node scripts/check-layout-reads.mjs [e2e folder] [allow file] (the test points it at its probes).
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseAst } from 'rolldown/parseAst'

const LAYOUT = new Set([
  'boundingBox', 'getBoundingClientRect', 'getClientRects',
  'scrollTop', 'scrollLeft', 'scrollHeight', 'scrollWidth', 'scrollX', 'scrollY',
  'clientTop', 'clientLeft', 'clientHeight', 'clientWidth',
  'offsetTop', 'offsetLeft', 'offsetHeight', 'offsetWidth',
])
const FUNCTIONS = new Set(['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration'])

const children = node => Object.values(node).flat().filter(v => typeof v?.type === 'string')
/** Whether `test` holds for `node` or anything under it; `into` says which nodes to look inside. */
const some = (node, test, into = () => true) => test(node) || (into(node) && children(node).some(c => some(c, test, into)))

const calls = (node, names) => node.type === 'CallExpression' && node.callee.type === 'Identifier' && names.has(node.callee.name)
const propertyOf = node => (node.type === 'MemberExpression' && !node.computed ? node.property.name : undefined)
/** A layout property read (`el.scrollTop`, `row.boundingBox()`, `const { scrollTop } = el`) or a call to a helper that reads one. */
const readsLayout = helpers => node =>
  LAYOUT.has(propertyOf(node)) || calls(node, helpers) ||
  (node.type === 'ObjectPattern' && node.properties.some(p => LAYOUT.has(p.key?.name)))

/** The file's own functions that read layout, themselves or through one another. */
function layoutHelpers(program) {
  const functions = []
  some(program, node => {
    if (node.type === 'FunctionDeclaration' && node.id) functions.push([node.id.name, node.body])
    if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier' && FUNCTIONS.has(node.init?.type)) functions.push([node.id.name, node.init.body])
    return false
  })
  const helpers = new Set()
  for (let before = -1; before !== helpers.size;) {
    before = helpers.size
    for (const [name, body] of functions) if (some(body, readsLayout(helpers))) helpers.add(name)
  }
  return helpers
}

/** The lines of `source` where an `expect` reads layout once. */
export function layoutReads(source, file = 'spec.ts') {
  const program = parseAst(source, { lang: 'ts', sourceType: 'module' }, file)
  const reads = readsLayout(layoutHelpers(program))
  const isExpect = c => (c.type === 'Identifier' && c.name === 'expect') || (propertyOf(c) === 'soft' && c.object.name === 'expect')
  // An await inside a function handed to `expect` is that function's, not this expect's.
  const awaitsLayout = arg => some(arg, n => n.type === 'AwaitExpression' && some(n, reads), n => !FUNCTIONS.has(n.type))
  const lines = []
  const visit = node => {
    if (node.type === 'CallExpression') {
      if (propertyOf(node.callee) === 'toPass' || (propertyOf(node.callee) === 'poll' && node.callee.object.name === 'expect')) return
      if (isExpect(node.callee) && node.arguments.some(awaitsLayout)) lines.push(source.slice(0, node.start).split('\n').length)
    }
    children(node).forEach(visit)
  }
  visit(program)
  return lines
}

function main([dir = fileURLToPath(new URL('../e2e/', import.meta.url)), allowFile = fileURLToPath(new URL('./check-layout-reads.allow.json', import.meta.url))]) {
  const allowed = new Map(Object.entries(JSON.parse(readFileSync(allowFile, 'utf8'))))
  const problems = []
  let left = 0
  for (const name of readdirSync(dir, { recursive: true }).filter(f => f.endsWith('.spec.ts')).sort()) {
    const source = readFileSync(join(dir, name), 'utf8'), lines = layoutReads(source, name)
    const path = `e2e/${name}`, n = allowed.get(path) ?? 0
    allowed.delete(path)
    left += lines.length
    if (lines.length > n) {
      const at = lines.map(l => `  ${path}:${l}  ${source.split('\n')[l - 1].trim()}`)
      problems.push(`${path}: ${lines.length} layout read(s) read once inside expect(...), ${n} allowed. Poll it: await expect.poll(() => <the read>).toBe(...)\n${at.join('\n')}`)
    } else if (lines.length < n) problems.push(`${path}: ${lines.length} one-shot layout read(s) left, ${n} in check-layout-reads.allow.json: ${lines.length ? `lower it to ${lines.length}` : 'remove its line'}`)
  }
  for (const path of allowed.keys()) problems.push(`${path}: in check-layout-reads.allow.json, but there is no such spec: remove its line`)
  if (problems.length) {
    console.error(problems.join('\n'))
    process.exit(1)
  }
  console.log(`layout reads: no new one-shot read inside expect(...) in e2e (${left} from before the rule)`)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main(process.argv.slice(2))
