// A storage call nobody awaits rejects, with the calls counted (server/testing/in-flight.ts): the counting must not
// handle the rejection for its caller. For build-support/unhandled-errors.test.ts, collected only when
// INHOUSE_LEAK_PROBE=1 (vitest.config.ts), never in the suite itself. The imports are untyped (`as string`): this folder
// is typechecked for Node, which has no Workers types.
import { expect, it } from 'vitest'

it('leaves a storage call behind that rejects', async () => {
  const { env } = await import('cloudflare:workers' as string) as { env: { DB: { prepare(sql: string): { all(): Promise<unknown> } } } }
  const { quiet } = await import('../../server/testing/in-flight.ts' as string) as { quiet(): Promise<void> }
  void env.DB.prepare('SELECT * FROM planted_rejection').all()
  await quiet()
  expect(true).toBe(true)
})
