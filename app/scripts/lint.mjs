// `npm run lint`: oxlint and the check scripts, run side by side. Each one's output is printed whole, in this order,
// every one runs whatever the others do, and the run fails with the exit code of the first that failed.
// `node scripts/lint.mjs tokens` runs the check scripts alone (`npm run lint:tokens`).
import { spawn } from 'node:child_process'

const TOKENS = [
  ['node', 'scripts/check-format.mjs'],
  ['node', 'scripts/check-tokens.mjs', 'src'],
  ['node', 'scripts/check-app-rules.mjs'],
  ['node', 'scripts/check-workers-safety.mjs'],
  ['node', 'scripts/check-layout-reads.mjs'],
  ['node', 'scripts/check-icons.mjs'],
  ['node', 'scripts/check-quarantine.mjs'],
]
const [only] = process.argv.slice(2)
if (only !== undefined && only !== 'tokens') throw new Error(`lint.mjs takes "tokens" or nothing, not ${JSON.stringify(only)}`)
// oxlint is found on the PATH npm gives a script (node_modules/.bin).
const commands = only === 'tokens' ? TOKENS : [['oxlint'], ...TOKENS]

// Each child writes into one buffer, so its stdout and stderr stay in the order they arrived.
const run = ([command, ...args]) => new Promise((resolve) => {
  const chunks = []
  const child = spawn(command === 'node' ? process.execPath : command, args, { stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.on('data', (data) => chunks.push([process.stdout, data]))
  child.stderr.on('data', (data) => chunks.push([process.stderr, data]))
  child.on('error', (error) => resolve({ chunks, failed: `could not run: ${error.message}`, code: 1 }))
  child.on('close', (code, signal) => resolve({ chunks, failed: code === 0 ? null : signal ? `killed by ${signal}` : `exit ${code}`, code: code ?? 1 }))
})

const results = commands.map(run)
let exitCode = 0
for (const [i, result] of results.entries()) {
  const { chunks, failed, code } = await result
  for (const [stream, data] of chunks) stream.write(data)
  if (failed === null) continue
  console.error(`lint: \`${commands[i].join(' ')}\` failed (${failed})`)
  exitCode ||= code
}
process.exitCode = exitCode
