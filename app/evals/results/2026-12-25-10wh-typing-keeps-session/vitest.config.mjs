// Runs chain.mjs alone (its own config, so the normal test run never collects it).
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const app = fileURLToPath(new URL('../../../', import.meta.url))
export default defineConfig({
  root: app,
  resolve: { alias: { '@client': `${app}src/agent/client.demo.ts`, '@sample': `${app}src/agent/sample-data`, '@': `${app}src` } },
  define: { __INHOUSE_TEST_BUILD__: 'false', __INHOUSE_EVAL_BUILD__: 'false', __RELEASE_SHA__: JSON.stringify('test') },
  test: { include: ['evals/results/2026-12-25-10wh-typing-keeps-session/chain.mjs'], environment: 'jsdom', testTimeout: 900_000 },
})
