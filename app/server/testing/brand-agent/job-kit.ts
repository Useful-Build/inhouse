// The job engine's test fakes: the texts port, the owner's membership read, the settings read and the bell
// notice, each a field a test sets, with what the engine asked for recorded. `wireJobs(h)` wires them on a harness's
// engine (again after every `restart()`, as index.ts does on every start).
import type { RunEventBody } from '../../../shared/protocol/index.ts'
import { ev } from './core-harness.ts'
import type { Harness } from './core-harness.ts'
import type { JobDeps, JobNotice, JobTurnSettings } from '../../do/brand-agent/jobs/types.ts'

export interface FakeJobDeps extends JobDeps {
  /** Every notice the engine sent, in order (a repeat with the same id is recorded too: dedupe is the store's). */
  sent: JobNotice[]
  member: { active: boolean; throws: boolean }
  settingsAnswer: JobTurnSettings | { refused: 'model_off' | 'invalid' }
  notifyThrows: { on: boolean }
}

/** A checkpoint at `n` entries. */
export const cp = (n: number) => ({ mainEntries: n, lastUuid: `u${n}`, lastUuidIndex: n - 1 })
/** A job's step that ran out of turns, its session saved at `n` entries. */
export const maxTurns = (n: number): RunEventBody[] => [ev.started(), ev.tool('Bash'), ev.text('working'), ev.checkpoint(n, `u${n}`, n - 1), ev.finished('error_max_turns'), ev.released(cp(n))]

export const CARRY_ON = (n: number) => `carry on ${n}`
export const AFTER_CUT_OFF = (n: number) => `after cut off ${n}`

export function fakeJobDeps(): FakeJobDeps {
  const d: FakeJobDeps = {
    sent: [],
    member: { active: true, throws: false },
    settingsAnswer: {
      model: 'claude-sonnet-5-6', pickerId: 'sonnet', effort: 'medium', sideModel: 'claude-haiku-5-5', maxTurns: 25,
      webFetchDomains: [], webSearch: false, subagentModel: 'claude-sonnet-5-6',
    },
    notifyThrows: { on: false },
    texts: { carryOn: CARRY_ON, afterCutOff: AFTER_CUT_OFF },
    async memberActive() {
      if (d.member.throws) throw new Error('members read failed')
      return d.member.active
    },
    async settings() { return d.settingsAnswer },
    async defaultSettings() { return d.settingsAnswer },
    async notify(n) {
      if (d.notifyThrows.on) throw new Error('notice write failed')
      d.sent.push(n)
    },
  }
  return d
}

/** Wires `deps` on the harness's engine; returns them. */
export function wireJobs(h: Harness, deps: FakeJobDeps = fakeJobDeps()): FakeJobDeps {
  h.core.setJobs(deps)
  return deps
}

export interface JobRowView {
  job_id: string; chat_id: string; owner_id: string; root_turn_id: string; last_turn_id: string | null
  state: 'running' | 'waiting' | 'ended'; outcome: string | null; gen: number; pending_n: number
  started_at_ms: number; deadline_ms: number; infra_retries: number; idle_steps: number; ended_at_ms: number | null
  result_sent: number; waiting_since_ms: number | null
}

export const jobsOf = (h: Harness): JobRowView[] =>
  h.sql.exec<JobRowView & Record<string, SqlStorageValue>>('SELECT * FROM jobs ORDER BY started_at_ms, job_id').toArray().map(r => ({ ...r }))

/** Every stored chat event of the object, across runs, in order. */
export const allEvents = (h: Harness): { type: string; [k: string]: unknown }[] =>
  h.sql.exec<{ json: string }>('SELECT json FROM events ORDER BY run_id, seq').toArray().map(r => JSON.parse(r.json) as { type: string })
