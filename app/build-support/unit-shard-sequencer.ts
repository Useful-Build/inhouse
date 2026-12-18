// Vitest's sequencer with one change: under --shard, with UNIT_TIMINGS set (ci.yml's unit jobs), the files split by
// measured time (unit-shards.ts) instead of by a hash of their path. Without UNIT_TIMINGS, or with a timings file that
// has no times, it is Vitest's own split. A timings file it can't read fails the run.
import path from 'node:path'
import { BaseSequencer } from 'vitest/node'
import type { TestSpecification } from 'vitest/node'
import { keyOf, plan, readTimings } from './unit-shards.ts'

export default class UnitShardSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const source = process.env.UNIT_TIMINGS
    if (!source) return super.shard(files)
    const timings = readTimings(source)
    const { index, count } = this.ctx.config.shard!
    if (timings.run === null) {
      console.log(`::warning::No unit timings (${timings.why}), so unit ${index}/${count} splits by Vitest's hash.`)
      return super.shard(files)
    }
    const root = this.ctx.config.root
    const unitFile = (spec: TestSpecification) => ({ project: spec.project.name || '(default)', file: path.relative(root, spec.moduleId).split(path.sep).join('/') })
    const shards = plan(files.map(unitFile), timings.files, count)
    const mine = new Set(shards[index - 1]!.keys)
    console.log(`Unit shards by time from run ${timings.run}: ${files.length} files.`)
    shards.forEach((s, i) => console.log(`  ${i + 1}/${count}: ${s.keys.length} files (${s.fresh} without a time), ${(s.ms / 60000).toFixed(1)} min summed${i + 1 === index ? '  <- this shard' : ''}`))
    return files.filter(spec => { const f = unitFile(spec); return mine.has(keyOf(f.project, f.file)) })
  }
}
