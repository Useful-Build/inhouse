// Read-only reads of the mock's sample data folder and its source, for the data checks in e2e/sample-data.spec.ts.
// Mock only: P2's real client has no sample data, so these stay out of fx.ts.
import { readFileSync, readdirSync } from 'node:fs'

const DATA = new URL('../../src/agent/sample-data/', import.meta.url)

/** A sample data file, parsed (name like "usage.json"). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const sampleJson = (name: string): any => JSON.parse(readFileSync(new URL(name, DATA), 'utf8'))

/** The names of every sample data file. */
export const sampleFiles = (): string[] => readdirSync(DATA).filter(f => f.endsWith('.json'))

/** The source of the mock module, for the checks on the answers it writes in code. */
/** The demo agent's source: the mock, and the files its scripted answers, long jobs and chat engine moved to. The answers written in code are checked wherever they are. */
export const mockSource = (): string => ['mock.ts', 'mock-core.ts', 'mock-data.ts', 'mock-records.ts', 'mock-saved.ts', 'mock-script.ts', 'mock-chat.ts', 'mock-jobs.ts'].map(f => readFileSync(new URL(`../../src/agent/${f}`, import.meta.url), 'utf8')).join('\n')

/** The text written in code that a person can read in the demo: the string literals and the text of the demo switches, with the comments cut out. */
export const demoCodeText = (): string[] => {
  const files = ['agent/mock.ts', 'agent/mock-core.ts', 'agent/mock-data.ts', 'agent/mock-records.ts', 'agent/mock-saved.ts', 'agent/mock-script.ts', 'agent/mock-chat.ts', 'agent/mock-jobs.ts', 'agent/mock-actions.ts', 'agent/mock-connections.ts', 'agent/mock-notify.ts', 'shell/DevSwitcher.tsx', 'shell/DemoButton.tsx']
  const out: string[] = []
  for (const f of files) {
    const code = readFileSync(new URL(`../../src/${f}`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    for (const m of code.matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\[\s\S])*)`/g)) out.push(`${f}: ${m[1] ?? m[2] ?? m[3]}`)
    // JSX text between tags, as DevSwitcher's labels.
    for (const m of code.matchAll(/>([A-Za-z][^<>{}\n]*)</g)) out.push(`${f}: ${m[1]}`)
  }
  return out
}
