// Writes <connector>/source.ts from <connector>/connector.js, for every folder here that has a connector.js (the template is
// a starting point, not a connector): the hub's catalog imports the connector's source as one string (a Dynamic Worker module
// is plain JavaScript text, and the hub bundle has no loader for a raw file). `--check` writes nothing and exits 1 when a
// committed file is not what its module gives (the kit's test runs the same check).
// No dependency: Node only. Run from app/connector-kit: `npm run build`.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

const NOT_CONNECTORS = new Set(['template', 'tests', 'scripts', 'node_modules'])

/** The generated file's whole text for a connector module's source. */
function sourceFileText(source) {
  return `// GENERATED from connector.js by scripts/build-source.mjs (npm run build in app/connector-kit). Do not edit: change the module.
export const CONNECTOR_SOURCE: string = ${JSON.stringify(source)}
`
}

const connectors = readdirSync(root, { withFileTypes: true })
  .filter(d => d.isDirectory() && !NOT_CONNECTORS.has(d.name) && existsSync(join(root, d.name, 'connector.js')))
  .map(d => d.name)
let stale = false
for (const name of connectors) {
  const text = sourceFileText(readFileSync(join(root, name, 'connector.js'), 'utf8'))
  const target = join(root, name, 'source.ts')
  if (process.argv.includes('--check')) {
    if (!existsSync(target) || readFileSync(target, 'utf8') !== text) {
      console.error(`${name}/source.ts is not what ${name}/connector.js gives: run \`npm run build\` in app/connector-kit`)
      stale = true
    }
  } else {
    writeFileSync(target, text)
  }
}
if (stale) process.exit(1)
