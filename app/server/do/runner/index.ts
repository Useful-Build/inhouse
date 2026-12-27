// The Runner Durable Object with its container: `runner-0` .. `runner-<N-1>`.
// The BrandAgent's pool (pool.ts) calls `admit`, `prestart`, `status`, `interrupt`, `stop` and `warm`; the egress calls `touch` on
// every push. The logic is in runner.ts, behind a container port; this class hands it `ctx.container`.
// `ctx.container` only: no deprecated `Container` class, no beta scheduling or snapshots.
import { DurableObject } from 'cloudflare:workers'
import { killRunner } from '@test-controls'
import type { RunStart } from '../../../shared/protocol/index.ts'
import type { SpareStart } from '../../../shared/protocol/spare.ts'
import type { PrestartAnswer } from '../brand-agent/ports.ts'
import { runnerKeepWarm } from '../../speed-switches.ts'
import { brandAgent } from '../brand-agent/client.ts'
import { RunnerCore, sqlRunnerState, type AdmitResult, type StatusResult, type WarmResult } from './runner.ts'

export class Runner extends DurableObject<Env> {
  #core: RunnerCore<Fetcher> | undefined

  /** Built on first use: the test pool has no container, and a Runner there is only ever asked for its storage. */
  get #runner(): RunnerCore<Fetcher> {
    if (this.#core) return this.#core
    const container = this.ctx.container
    if (!container) throw new Error('this Runner has no container (containers are not enabled here)')
    const name = this.ctx.id.name
    if (name === undefined) throw new Error('a Runner is addressed by name (runner-<n>)')
    const env = this.env
    const exports = this.ctx.exports
    this.#core = new RunnerCore<Fetcher>({
      name,
      container,
      state: sqlRunnerState(this.ctx.storage.sql),
      alarm: { get: () => this.ctx.storage.getAlarm(), set: at => this.ctx.storage.setAlarm(at) },
      draining: async () => (await brandAgent(env).drainState()).drainingUntilMs !== null,
      bindings: {
        egress: props => exports.Egress({ props }),
        web: props => exports.WebEgress({ props }),
        deny: props => exports.DenyEgress({ props }),
      },
      exited: (runner, gen, cameUp) => brandAgent(env).containerExited(runner, gen, cameUp),
      up: (runner, gen, protocol) => brandAgent(env).containerUp(runner, gen, protocol),
    })
    return this.#core
  }

  admit(rs: RunStart, person?: string, dropCalls?: string[]): Promise<AdmitResult> {
    return this.#runner.admit(rs, person, dropCalls)
  }
  touch(): Promise<void> {
    return this.#runner.touch()
  }
  status(turnId: string): Promise<StatusResult> {
    return this.#runner.status(turnId)
  }
  interrupt(turnId: string): Promise<void> {
    return this.#runner.interrupt(turnId)
  }
  stop(turnId: string): Promise<void> {
    return this.#runner.stop(turnId)
  }
  prestart(spare: SpareStart, token: string, stamp?: string, person?: string): Promise<PrestartAnswer> {
    return this.#runner.prestart(spare, token, stamp, person)
  }
  warm(newerThan: number | null): Promise<WarmResult> {
    return this.#runner.warm(newerThan)
  }
  /** App open (`/api/me`): keep this runner up per `RUNNER_KEEP_WARM`. A Runner with no container (the test build) has nothing to keep. */
  async keepWarm(): Promise<void> {
    if (!this.ctx.container) return
    await this.#runner.keepWarm(runnerKeepWarm(this.env.RUNNER_KEEP_WARM))
  }
  /** The 5-minute alarm of the kept-warm runner. */
  async alarm(): Promise<void> {
    await this.#runner.alarm(runnerKeepWarm(this.env.RUNNER_KEEP_WARM))
  }

  async testKillRunner(): Promise<{ killed: boolean }> { return killRunner(this.ctx.container) }
  /** Test build only (route 67's `runnerGen`): the container generation this Runner last started, 0 for none yet. */
  async testRunnerGen(): Promise<{ gen: number }> { return { gen: sqlRunnerState(this.ctx.storage.sql).gen() } }

  async fetch(): Promise<Response> {
    return new Response('not found', { status: 404 })
  }
}
