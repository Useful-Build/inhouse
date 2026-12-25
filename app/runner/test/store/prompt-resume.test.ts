// The system prompt of a resumed session, with the real SDK and CLI against the scripted model (no real model call): each
// turn runs in a fresh config dir and resumes from the store alone. Ways it could fail, written first:
// - the CLI records the first turn's prompt in the transcript and sends that on every resume, so a chat never learns that
//   a tool was connected or an action switched on since it started;
// - a session recorded that way keeps its old prompt;
// - with the prompt unchanged, the system blocks or the tools differ between turns, so the prompt cache misses every turn.
import { spawn } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { createScriptedModel, type MessagesRequest } from '../../../test/scripted-model/index.ts'
import { PROXY_URL, fakeEgress } from '../run/support/fake-egress.ts'
import { printed, serve, sessionBundle, tempDirs } from '../run/support/cli-harness.ts'

const SESSION_ID = '1e7c2f9a-5b3b-4d2f-8a88-6f3c4d5e6f71'

const temp = tempDirs()
const bundle = sessionBundle(temp, 'prompt')


async function turn(o: { storeUrl: string; modelUrl: string; work: string; prompt: string; systemPrompt: string; resume: boolean; recorded: boolean }) {
  const child = spawn(process.execPath, [bundle()], {
    cwd: o.work,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      PATH: process.env.PATH!, HOME: o.work, CLAUDE_CONFIG_DIR: temp('prompt-cfg-'), ANTHROPIC_BASE_URL: `${o.modelUrl}/model`,
      ANTHROPIC_API_KEY: 'scripted-model-takes-no-key', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      DISABLE_AUTOUPDATER: '1', STORE_URL: o.storeUrl, WORK_DIR: o.work, SESSION_ID, PROMPT: o.prompt, SYSTEM_PROMPT: o.systemPrompt,
      RESUME: o.resume ? '1' : '0', RECORDED: o.recorded ? '1' : '0',
    },
  })
  return JSON.parse(await printed(child)) as { result: string }
}

/** Two turns of one session, the second in a fresh process with `second` as its prompt: the model request of each. */
async function twoTurns(first: string, second: string, recorded = false): Promise<[MessagesRequest, MessagesRequest]> {
  const egress = fakeEgress()
  const store = await serve(async (req) => egress.fetch(`${PROXY_URL}${new URL(req.url).pathname}`, { method: req.method, headers: { 'content-type': 'application/json' }, body: await req.text() }))
  const asked: MessagesRequest[] = []
  const seen = (r: MessagesRequest) => (asked.push(r), true)
  const model = createScriptedModel({ chat: { turns: [{ content: [{ type: 'text', text: 'one' }], expect: seen }, { content: [{ type: 'text', text: 'two' }], expect: seen }] } })
  const m = await serve((req) => model.handle(req, 'chat'))
  const work = temp('prompt-work-')
  try {
    const base = { storeUrl: store.url, modelUrl: m.url, work }
    expect(await turn({ ...base, prompt: 'first', systemPrompt: first, resume: false, recorded })).toEqual({ result: 'one' })
    expect(await turn({ ...base, prompt: 'second', systemPrompt: second, resume: true, recorded: false })).toEqual({ result: 'two' })
    expect(model.misses).toEqual([])
    expect(asked).toHaveLength(2)
    return [asked[0]!, asked[1]!]
  } finally {
    store.close()
    m.close()
  }
}

describe('the system prompt of a resumed session, the real CLI', () => {
  it.each([['a session the runner started', false], ['a session with a recorded prompt', true]])("%s: the resume sends the new turn's prompt, not the first one's", async (_what, recorded) => {
    const [one, two] = await twoTurns('PROMPT-A: no apps are connected.', 'PROMPT-B: the store is connected.', recorded)
    expect(JSON.stringify(one.system)).toContain('PROMPT-A')
    expect(JSON.stringify(two.system)).toContain('PROMPT-B')
    expect(JSON.stringify(two.system)).not.toContain('PROMPT-A')
  }, 120_000)

  it('an unchanged prompt sends the same system blocks and tools on both turns, so the cached prefix holds', async () => {
    const [one, two] = await twoTurns('PROMPT-A', 'PROMPT-A')
    expect(two.system).toEqual(one.system)
    expect(two.tools).toEqual(one.tools)
  }, 120_000)
})
