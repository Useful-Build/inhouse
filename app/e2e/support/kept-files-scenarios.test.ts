// The kept-files scenarios (test/scripted-model/scenarios/kept-files.ts) played on a real folder with a real shell, as
// e2e/api/attachments.spec.ts plays them in a container: the four turns read the bytes the spec expects.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createScriptedModel, SCENARIOS } from '../../test/scripted-model/index.ts'
import { KEPT_INPUT, KEPT_INPUT_ALTERED, KEPT_REPORT, KEPT_REPORT_REPLACED } from '../../test/scripted-model/scenarios/kept-files.ts'

const cwd = mkdtempSync(join(tmpdir(), 'kept-files-'))
afterEach(() => rmSync(cwd, { recursive: true, force: true }))

const model = createScriptedModel(SCENARIOS)
const ask = async (scenario: string, messages: unknown[]) => {
  const res = await model.handle(new Request('http://proxy/v1/messages', { method: 'POST', body: JSON.stringify({ model: 'claude-sonnet-5-6', tools: [{ name: 'Bash' }], messages }) }), scenario)
  const body = await res.json() as { content: { id?: string; text?: string; input?: { command: string } }[] }
  expect(res.status, JSON.stringify(body)).toBe(200)
  return body.content[0]!
}
const play = async (scenario: string) => {
  const user = { role: 'user', content: `scenario:${scenario}` }
  const use = await ask(scenario, [user])
  const out = execFileSync('sh', ['-c', use.input!.command], { cwd, encoding: 'utf8' })
  return (await ask(scenario, [user, { role: 'assistant', content: [use] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: use.id, content: out }] }])).text
}

it('each turn answers the hashes of the attachment and the report as they are on disk', async () => {
  const both = (...bodies: string[]) => bodies.map(b => createHash('sha256').update(b).digest('hex')).join('\n')
  expect([KEPT_INPUT_ALTERED.length, KEPT_REPORT_REPLACED.length]).toEqual([KEPT_INPUT.length, KEPT_REPORT.length])
  for (const d of ['inputs', 'outputs']) mkdirSync(join(cwd, d))
  const attached = join(cwd, 'inputs', 'f_1-brief.pdf')
  writeFileSync(attached, KEPT_INPUT)
  expect(await play('kept-files-start')).toBe(both(KEPT_INPUT, KEPT_REPORT))
  expect(await play('kept-files-again')).toBe(both(KEPT_INPUT, KEPT_REPORT))
  expect(await play('kept-files-change')).toBe(both(KEPT_INPUT_ALTERED, KEPT_REPORT_REPLACED))
  writeFileSync(attached, KEPT_INPUT) // what the runner's next restore does
  expect(await play('kept-files-after')).toBe(both(KEPT_INPUT, KEPT_REPORT_REPLACED))
})
