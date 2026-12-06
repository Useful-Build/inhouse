// The canary for CH-46's server-pure project (server/testing/binding-free.ts): it runs in the server project by default
// and in server-pure with UNIT_SERVER_PURE=1, and must fail in the wrong place. In the Workers runtime either way (a
// file moved to the node project fails to load: cloudflare:workers is the runtime's); in server the migrations are
// there, in server-pure they aren't, and a query on a migrated table fails there as a misplaced file's would.
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, inject, it } from 'vitest'

const e = env as Env & { TEST_MIGRATIONS: D1Migration[] }

it('runs in the Workers runtime with the test config\'s bindings', () => {
  expect(navigator.userAgent).toBe('Cloudflare-Workers')
  expect(typeof WebSocketPair).toBe('function')
  expect(typeof e.DB?.prepare).toBe('function')
  expect(e.TEST_MIGRATIONS.length).toBeGreaterThan(50)
})

it('has the migrations exactly where its project says it should', async () => {
  const migrated = (inject as (key: string) => unknown)('migrated')
  expect(typeof migrated).toBe('boolean')
  const ledger = e.DB.prepare('SELECT COUNT(*) AS n FROM d1_migrations').first<{ n: number }>()
  if (migrated) await expect(ledger).resolves.toEqual({ n: e.TEST_MIGRATIONS.length })
  else await expect(ledger).rejects.toThrow(/no such table: d1_migrations/)
  const settings = e.DB.prepare('SELECT COUNT(*) AS n FROM settings').first()
  if (migrated) await expect(settings).resolves.toEqual({ n: 0 })
  else await expect(settings).rejects.toThrow(/no such table: settings/)
})
