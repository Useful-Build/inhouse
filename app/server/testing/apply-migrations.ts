// Setup for the server tests (vitest.config.ts's `server` project, in the Workers runtime): every test file gets the
// test config's local D1 with the real migrations (server/migrations/) applied. Storage is isolated per test file.
// https://developers.cloudflare.com/workers/testing/vitest-integration/configuration/ (D1 migrations)
// All of them in one batch (CH-45, server/testing/migrations-batch.ts): the same tables and d1_migrations rows as the
// plugin's applyD1Migrations, in one round trip instead of one per migration.
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { applyMigrationsInOneBatch } from './migrations-batch.ts'

const testEnv = env as Env & { TEST_MIGRATIONS: D1Migration[] }
await applyMigrationsInOneBatch(testEnv.DB, testEnv.TEST_MIGRATIONS)
