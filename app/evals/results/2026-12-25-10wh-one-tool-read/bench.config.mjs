// Run from app/hub, after `sh ../evals/results/2026-12-25-10wh-one-tool-read/base.sh <main sha>`:
//   npx vitest run --config ../evals/results/2026-12-25-10wh-one-tool-read/bench.config.mjs
// Not in any project of vitest.config.ts, so no normal test run picks it up.
import { join } from 'node:path'
export default {
  root: join(import.meta.dirname, '../../../hub'),
  define: { __INHOUSE_HUB_TEST__: 'false' },
  server: { fs: { strict: false } },
  test: { environment: 'node', globals: true, include: ['bench-one-tool.ts'], testTimeout: 900_000, maxWorkers: 1 },
}
