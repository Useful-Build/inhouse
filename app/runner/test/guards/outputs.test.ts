// The outputs hook (src/guards/outputs.ts). Only files under the session folder's `outputs/` reach the person, so a file
// tool writing anywhere else in the folder is refused with where to write it instead. Ways it could fail, written first:
//  1. a deliverable written to the session folder's root goes through (M6 CAP-01 r1 and r2: the person got no file and
//     the agent said it saved one);
//  2. a file under `outputs/` (CAP-01 r3, nested folders too) is refused;
//  3. a path that only looks like it's under `outputs/` (`outputs/../x`, `outputsx/`, the folder itself) goes through;
//  4. an edit of an attachment in `inputs/` goes through (it never reaches the person either);
//  5. a relative path is judged against the session folder rather than the CLI's current folder, or a root file named
//     `..x` is taken for a path outside the folder;
//  6. a path outside the session folder, or another tool (Bash, Read), is judged here instead of by the permission rules;
//  7. root's own entries (`.claude/`, `.mcp.json`) get an outputs/ redirect instead of the permission rules' refusal,
//     an attachment's suggested copy keeps the store's file id, or a write to the outputs/ or inputs/ folder itself is
//     pointed at `outputs/outputs`;
//  8. a refusal leaves no 'deny' audit entry, or one that can't be recorded lets the call run.
import { fc, it } from '@fast-check/vitest'
import type { HookCallbackMatcher, HookInput } from '@anthropic-ai/claude-agent-sdk'
import { describe, expect } from 'vitest'
import type { AuditEntry } from '../../../shared/protocol/index.ts'
import { preToolUseHooks } from '../../src/guards/options.ts'
import { FILE_TOOLS, outputsDecision, outputsHook } from '../../src/guards/outputs.ts'
import { userPaths } from '../../src/guards/paths.ts'
import { OUTPUTS_REFUSAL } from '../../../test/scripted-model/scenarios.ts'

/** CAP-01's session folders (app/evals/results/2026-12-02-m6-capability-run/raw/CAP-01-r1.json and -r3.json). */
const R1 = '/work/eval-e8038fd0014c4f15aef93d55'
const R3 = '/work/eval-a15aeda7e27c48398e571d2f'

type Pre = HookInput & { hook_event_name: 'PreToolUse' }
const call = (tool: string, input: Record<string, unknown>, cwd: string, id = 'toolu_1'): Pre =>
  ({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, tool_use_id: id, session_id: 's', transcript_path: '', cwd }) as unknown as Pre
const write = (path: string, cwd: string) => call('Write', { file_path: path, content: '# Supplier Summary' }, cwd)
const reason = (o: ReturnType<typeof outputsDecision>) => (o.hookSpecificOutput?.permissionDecision === 'deny' ? o.hookSpecificOutput.permissionDecisionReason : null)

const seg = fc.stringMatching(/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,15}$/).filter((s) => s !== '.' && s !== '..')
const segs = fc.array(seg, { minLength: 1, maxLength: 4 })
const tool = fc.constantFrom(...(Object.keys(FILE_TOOLS) as (keyof typeof FILE_TOOLS)[]))
const toolCall = (t: keyof typeof FILE_TOOLS, path: string, cwd: string) => call(t, { [FILE_TOOLS[t]]: path }, cwd)

describe('the outputs hook', () => {
  it("refuses CAP-01 r1's Write to the session folder's root, naming where the file goes (failure 1)", () => {
    const why = reason(outputsDecision(write(`${R1}/supplier-summary.md`, R1), R1))
    expect(why).toContain(`${R1}/outputs/supplier-summary.md`)
    expect(why).toMatch(/^Not saved: supplier-summary\.md is outside the outputs\/ folder/)
    expect(why).toContain('$TMPDIR')
    // The scripted model's `write-outside-outputs` (the e2e in e2e/api/attachments.spec.ts) knows the refusal by these words.
    expect(why).toContain(OUTPUTS_REFUSAL)
  })

  it("lets CAP-01 r3's Write to outputs/ go on (failure 2)", () => {
    expect(outputsDecision(write(`${R3}/outputs/supplier-summary.md`, R3), R3)).toEqual({})
  })

  it.prop([tool, segs])('any path under outputs/ goes on, for every file tool (failure 2)', (t, s) => {
    expect(outputsDecision(toolCall(t, `${R1}/outputs/${s.join('/')}`, R1), R1)).toEqual({})
  })

  it.prop([tool, segs.filter((s) => s[0] !== 'outputs' && s[0] !== 'inputs')])('any other path in the session folder is refused, with outputs/ and the same path as the place to write it (failures 1, 3)', (t, s) => {
    const rel = s.join('/')
    expect(reason(outputsDecision(toolCall(t, `${R1}/${rel}`, R1), R1))).toContain(`${R1}/outputs/${rel}`)
  })

  it('refuses paths that only look like outputs/ (failure 3)', () => {
    for (const p of ['outputs', 'outputs/', 'outputs/../x.md', 'outputs/./../x.md', 'outputsx/a.md', 'Outputs/a.md', 'x/outputs/a.md', '.claude/../a.md']) {
      expect(reason(outputsDecision(write(`${R1}/${p}`, R1), R1)), p).not.toBeNull()
    }
  })

  it('refuses an edit of an attachment in inputs/, pointing at its own name in outputs/ without the file id (failures 4, 7)', () => {
    // The store's real shape: inputs/<fileId>-<name> (app/server/files-io/store.ts saveInput).
    const why = reason(outputsDecision(call('Edit', { file_path: `${R1}/inputs/f_c6Wga7M5jjbmvDWLZwxbmA-stock list.csv`, old_string: 'a', new_string: 'b' }, R1), R1))
    expect(why).toMatch(/^Not saved: inputs\/f_c6Wga7M5jjbmvDWLZwxbmA-stock list\.csv is in inputs\//)
    expect(why).toContain(`Write the changed copy to ${R1}/outputs/stock list.csv instead.`)
    // A name that is only an id prefix, or not one, keeps what it has.
    expect(reason(outputsDecision(write(`${R1}/inputs/f_c6Wga7M5jjbmvDWLZwxbmA-`, R1), R1))).toContain(`${R1}/outputs/f_c6Wga7M5jjbmvDWLZwxbmA-`)
    expect(reason(outputsDecision(write(`${R1}/inputs/f_short-notes.md`, R1), R1))).toContain(`${R1}/outputs/f_short-notes.md`)
  })

  it('a write to the outputs/ or inputs/ folder itself is refused with a plain message, never outputs/outputs (failure 7)', () => {
    for (const p of ['outputs', 'outputs/', 'inputs', 'inputs/']) {
      const why = reason(outputsDecision(write(`${R1}/${p}`, R1), R1))
      expect(why, p).toBe(`Not saved: ${p.replace(/\/$/, '')}/ is a folder, not a file, and only files in outputs/ reach the person. Write a file meant for the person inside ${R1}/outputs/ under its own name.`)
    }
  })

  it("resolves a relative path against the CLI's current folder, and a root file named `..x` is still the folder's (failure 5)", () => {
    expect(reason(outputsDecision(write('supplier-summary.md', R1), R1))).toContain(`${R1}/outputs/supplier-summary.md`)
    expect(outputsDecision(write('outputs/supplier-summary.md', R1), R1)).toEqual({})
    // After `cd outputs` in Bash, the CLI's own folder is outputs/.
    expect(outputsDecision(write('supplier-summary.md', `${R1}/outputs`), R1)).toEqual({})
    expect(reason(outputsDecision(write('../supplier-summary.md', `${R1}/outputs`), R1))).not.toBeNull()
    expect(reason(outputsDecision(write(`${R1}/..x.md`, R1), R1))).toContain(`${R1}/outputs/..x.md`)
  })

  it('leaves paths outside the session folder, other tools and calls without a path to the rules and the tool (failure 6)', () => {
    const own = userPaths('s01')
    // Root's own entries stay with the permission deny rules (failure 7).
    for (const p of [`${R1}/.mcp.json`, `${R1}/.claude`, `${R1}/.claude/settings.json`, `${R1}/.claude/skills/x/SKILL.md`, `${own.tmp}/a.py`, `${own.home}/a.md`, `${R3}/supplier-summary.md`, '/work', '/etc/passwd', R1, `${R1}/..`, `${R1}/../x/a.md`]) {
      expect(outputsDecision(write(p, R1), R1), p).toEqual({})
    }
    expect(outputsDecision(call('Bash', { command: 'echo x > supplier-summary.md' }, R1), R1)).toEqual({})
    expect(outputsDecision(call('Read', { file_path: `${R1}/supplier-summary.md` }, R1), R1)).toEqual({})
    for (const input of [{}, { file_path: '' }, { file_path: 3 }]) expect(outputsDecision(call('Write', input, R1), R1)).toEqual({})
  })

  it('matches the file tools only, and blocks on failure', () => {
    const m = outputsHook(R1)
    expect(m.matcher).toBe('Write|Edit|NotebookEdit')
    expect(m.onFailure).toBe('block')
  })
})

/** Runs every matcher that applies to the tool (no `matcher`: every tool), in order, as the CLI does. */
async function runHooks(matchers: HookCallbackMatcher[], input: Pre) {
  const outs: unknown[] = []
  for (const m of matchers) {
    if (m.matcher !== undefined && !new RegExp(`^(?:${m.matcher})$`).test(input.tool_name)) continue
    for (const h of m.hooks) outs.push(await h(input, input.tool_use_id, { signal: new AbortController().signal }))
  }
  return outs
}
const denied = (outs: unknown[]) => outs.some((o) => (o as ReturnType<typeof outputsDecision>)?.hookSpecificOutput?.permissionDecision === 'deny')

describe('the outputs hook among the PreToolUse hooks (failure 8)', () => {
  it("CAP-01 r1's Write is refused and recorded as a deny before the allow entry; r3's records only the allow", async () => {
    const sent: AuditEntry[] = []
    const hooks = preToolUseHooks(null, [], { loneToolCall: async () => false, audit: async (e: AuditEntry) => void sent.push(e) }, R1, 1_000)
    expect(denied(await runHooks(hooks, { ...write(`${R1}/supplier-summary.md`, R1), tool_use_id: 'toolu_root' }))).toBe(true)
    expect(denied(await runHooks(hooks, { ...write(`${R1}/outputs/supplier-summary.md`, R1), tool_use_id: 'toolu_outputs' }))).toBe(false)
    expect(sent.map((e) => [e.toolUseId, e.toolName, e.decision])).toEqual([
      ['toolu_root', 'Write', 'deny'],
      ['toolu_root', 'Write', 'allow'],
      ['toolu_outputs', 'Write', 'allow'],
    ])
  })

  it("a deny that can't be recorded blocks the call", async () => {
    const hooks = preToolUseHooks(null, [], { loneToolCall: async () => false, audit: () => Promise.reject(new Error('the Worker has gone')) }, R1, 1_000)
    await expect(runHooks(hooks, write(`${R1}/supplier-summary.md`, R1))).rejects.toThrow(/audit not recorded/)
  })
})
