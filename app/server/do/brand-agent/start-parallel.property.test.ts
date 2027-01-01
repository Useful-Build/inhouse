// The start's reads side by side (`START_PARALLEL`, core-start.ts): files, model check, prompt, facts, actions and
// skills all start before any of them answers, and the start ends the same way whatever order they answer in.
// Ways it can go wrong: a read still waits on the one before it; two reads that fail give another outcome than they
// did in a row (say a model switched off and missing files, or a refused prompt and unreadable skills); the actions
// read overrides the prompt's own word on acting; a read answered after its turn moved on changes the turn.
// The reference is the same engine with the reads in a row (`startParallel = false`), on the same scripted answers.
// The start hold answers in any order too: side by side it is asked for once the files and model checks pass, beside
// the prompt build, and it must end the start as the hold asked for after the prompt does.
import { fc } from '@fast-check/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrandSkillFile } from '../../../shared/protocol/brand-skills.ts'
import type { ChatFile } from './ports.ts'
import { runs } from '../../../shared/testing/prop-runs.ts'
import { deferred, inAgent, settle } from '../../testing/brand-agent/core-harness.ts'
import type { Harness } from '../../testing/brand-agent/core-harness.ts'

afterEach(() => vi.restoreAllMocks())

type Name = 'files' | 'model' | 'prompt' | 'facts' | 'actions' | 'skills' | 'reserve'
const NAMES: readonly Name[] = ['files', 'model', 'prompt', 'facts', 'actions', 'skills', 'reserve']

interface Script {
  files: 'none' | 'found' | 'missing' | 'throws'
  model: 'on' | 'off' | 'throws'
  cheaper: boolean
  prompt: 'acts' | 'quiet' | 'no-word' | 'throws'
  facts: 'ok' | 'throws'
  actions: 'on' | 'off' | 'throws'
  skills: 'some' | 'none' | 'throws'
}

const scriptArb: fc.Arbitrary<Script> = fc.record({
  files: fc.constantFrom('none', 'found', 'missing', 'throws'),
  model: fc.constantFrom('on', 'off', 'throws'),
  cheaper: fc.boolean(),
  prompt: fc.constantFrom('acts', 'quiet', 'no-word', 'throws'),
  facts: fc.constantFrom('ok', 'throws'),
  actions: fc.constantFrom('on', 'off', 'throws'),
  skills: fc.constantFrom('some', 'none', 'throws'),
})
/** The order the reads answer in. */
const orderArb = fc.shuffledSubarray([...NAMES], { minLength: NAMES.length, maxLength: NAMES.length })

const FILE_ID = 'f_AAAAAAAAAAAAAAAAAAAAAA'
const file = (chatId: string): ChatFile =>
  ({ id: FILE_ID, chatId, kind: 'input', path: `inputs/${FILE_ID}-a.pdf`, name: 'a.pdf', contentType: 'application/pdf', bytes: 5, sha256: 'a'.repeat(64), turnId: null })
const SKILL: BrandSkillFile = { name: 'tone', description: 'How the brand writes.', body: 'Write plainly.' }

/**
 * The start's reads, answering from `script`. While `gated`, each read waits until the driver lets it answer; `started`
 * lists the reads that were asked, in order.
 */
class Reads {
  script!: Script
  gated = false
  started: Name[] = []
  waiting: { name: Name; go: () => void }[] = []
  /** Admission reads a chat's files once before the start does: only the start's read is scripted. */
  private filesAsked = new Set<string>()

  private async asked(name: Name): Promise<void> {
    this.started.push(name)
    if (!this.gated) return
    const d = deferred()
    this.waiting.push({ name, go: d.resolve })
    await d.promise
  }

  private fail(name: Name): never {
    throw new Error(`${name} read failed`)
  }

  wire(h: Harness): void {
    const real = h.files.inputsOf.bind(h.files)
    h.files.inputsOf = async (chatId, ids) => {
      if (!this.filesAsked.has(chatId)) {
        this.filesAsked.add(chatId)
        return real(chatId, ids)
      }
      await this.asked('files')
      if (this.script.files === 'throws') this.fail('files')
      return this.script.files === 'missing' ? { missing: [...ids] } : real(chatId, ids)
    }
    const reserve = h.usage.reserve.bind(h.usage)
    h.usage.reserve = async (t) => {
      await this.asked('reserve')
      return reserve(t)
    }
  }

  /** Lets the waiting read `name` answer. */
  async answer(name: Name): Promise<void> {
    await settle()
    const i = this.waiting.findIndex(w => w.name === name)
    if (i < 0) throw new Error(`${name} is not waiting`)
    this.waiting.splice(i, 1)[0].go()
    await settle()
  }

  deps() {
    return {
      modelUsable: async (ids: readonly unknown[]) => {
        await this.asked('model')
        if (this.script.model === 'throws') this.fail('model')
        return ids.map((_, i) => i === 0 ? this.script.model === 'on' : this.script.cheaper)
      },
      systemPrompt: async () => {
        await this.asked('prompt')
        const p = this.script.prompt
        if (p === 'throws') this.fail('prompt')
        return { text: `built ${p}`, version: 3, apps: ['Shopify'], ...(p === 'no-word' ? {} : { actions: p === 'acts' }) }
      },
      turnFacts: async () => {
        await this.asked('facts')
        if (this.script.facts === 'throws') this.fail('facts')
        return { timeZone: 'Europe/London', role: 'member' as const }
      },
      actionsOn: async () => {
        await this.asked('actions')
        if (this.script.actions === 'throws') this.fail('actions')
        return this.script.actions === 'on'
      },
      brandSkills: async () => {
        await this.asked('skills')
        if (this.script.skills === 'throws') this.fail('skills')
        return this.script.skills === 'some' ? [SKILL] : []
      },
    }
  }

  /** Lets the waiting reads answer, the earliest in `order` first, until none is left. */
  async drain(order: readonly Name[]): Promise<void> {
    for (;;) {
      await settle()
      if (this.waiting.length === 0) return
      this.waiting.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name))
      this.waiting.shift()!.go()
    }
  }
}

/** Where one start ended, with its ids taken out, so a start in another chat can be compared with it. */
async function startIn(h: Harness, reads: Reads, chatId: string, script: Script, parallel: false | readonly Name[]) {
  reads.script = script
  reads.gated = parallel !== false
  h.core.startParallel = parallel !== false
  if (script.files !== 'none') h.files.inputs.set(chatId, [file(chatId)])
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  const a = await h.submit(chatId, 'key-start', script.files === 'none' ? {} : { attachments: [{ fileId: FILE_ID, name: 'a.pdf' }] })
  if (!('turnId' in a)) throw new Error(`not admitted: ${JSON.stringify(a)}`)
  await (parallel === false ? settle() : reads.drain(parallel))
  const logged = errors.mock.calls.map(c => (c[0] as { event?: string }).event).sort()
  errors.mockRestore()
  const row = h.turn(a.turnId)
  const ids = [a.turnId, a.runId, chatId, row.session_id].filter((s): s is string => s !== null)
  const anon = (s: string | null) => s === null ? null : ids.reduce((x, id) => x.replaceAll(id, '#'), s)
  const place = h.pool.calls.find(c => c.method === 'place' && (c.args[0] as { runId: string }).runId === a.turnId)
  const placed = place === undefined ? null : anon(JSON.stringify({ ...(place.args[0] as object), runToken: undefined }))
  return {
    state: row.state, outcome: row.outcome, failure: row.failure, cancel_why: row.cancel_why, cheaper_on: row.cheaper_on,
    reserved: row.reserved, prompt_version: row.prompt_version, prompt_apps: row.prompt_apps, start: anon(row.start_json),
    placed, reserves: h.usage.calls.filter(c => c.method === 'reserve' && (c.args[0] as { turnId: string }).turnId === a.turnId).length,
    logged,
  }
}

describe('the start reads side by side (START_PARALLEL)', () => {
  it("every read is asked before any answers, and a built prompt's word on acting leaves the actions read unasked; in a row, the first holds the rest back", () => {
    const reads = new Reads()
    return inAgent(async h => {
      reads.wire(h)
      reads.script = { files: 'found', model: 'on', cheaper: false, prompt: 'quiet', facts: 'ok', actions: 'on', skills: 'some' }
      reads.gated = true
      const send = (chatId: string) => {
        h.files.inputs.set(chatId, [file(chatId)])
        return h.submit(chatId, `key-${chatId}`, { attachments: [{ fileId: FILE_ID, name: 'a.pdf' }] })
      }
      h.core.startParallel = true
      const a = await send('c-par')
      await settle()
      expect([...reads.started].sort()).toEqual(['facts', 'files', 'model', 'prompt', 'skills'])
      await reads.drain(NAMES)
      expect(reads.started).not.toContain('actions')
      // The prompt's word (no operation) wins over `actionsOn`: a start sends `actions` only when on.
      expect('turnId' in a && h.turn(a.turnId).state).toBe('live')
      expect('turnId' in a && JSON.parse(h.turn(a.turnId).start_json!) as object).not.toHaveProperty('actions')

      reads.started = []
      h.core.startParallel = false
      await send('c-row')
      await settle()
      expect(reads.started).toEqual(['files'])
      await reads.drain(NAMES)
      expect(reads.started).toEqual(['files', 'model', 'prompt', 'facts', 'reserve', 'skills'])
    }, reads.deps())
  })

  it("the hold is asked for once the files, model and facts answer, while the prompt is still built, with the facts' zone", () => {
    const reads = new Reads()
    return inAgent(async h => {
      reads.wire(h)
      reads.script = { files: 'found', model: 'on', cheaper: false, prompt: 'quiet', facts: 'ok', actions: 'on', skills: 'some' }
      reads.gated = true
      h.core.startParallel = true
      h.files.inputs.set('c-hold', [file('c-hold')])
      const a = await h.submit('c-hold', 'key-hold', { attachments: [{ fileId: FILE_ID, name: 'a.pdf' }] })
      for (const name of ['files', 'model', 'facts', 'reserve'] as const) await reads.answer(name)
      expect(reads.waiting.map(w => w.name)).toContain('prompt')
      // The ledger needn't read the zone again: the start's facts give it.
      expect(h.usage.calls.find(c => c.method === 'reserve')?.args[0]).toMatchObject({ timeZone: 'Europe/London' })
      await reads.drain(NAMES)
      expect('turnId' in a && h.turn(a.turnId).state).toBe('live')
    }, reads.deps())
  })

  for (const prompt of ['built', 'fixed'] as const) {
    it(`any order of answers ends the start as the reads in a row do (${prompt} prompt)`, () => {
      const reads = new Reads()
      const { systemPrompt, ...rest } = reads.deps()
      let n = 0
      return inAgent(async h => {
        reads.wire(h)
        await fc.assert(fc.asyncProperty(scriptArb, orderArb, async (script, order) => {
          n++
          const inRow = await startIn(h, reads, `c-row-${n}`, script, false)
          const sideBySide = await startIn(h, reads, `c-par-${n}`, script, order)
          expect(sideBySide).toEqual(inRow)
        }), { numRuns: runs('default') })
      }, { ...rest, ...(prompt === 'built' ? { systemPrompt } : {}) })
    })
  }
})
