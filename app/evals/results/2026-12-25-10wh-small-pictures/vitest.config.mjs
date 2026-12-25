// Runs measure.mjs alone, in workerd, with Cloudflare's offline Images binding (sharp inside miniflare). Its own config,
// so the normal test run never collects it. PICS serves the made-up pictures make-pictures.mjs writes.
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

const app = fileURLToPath(new URL('../../../', import.meta.url))
const pics = process.env.PICS_DIR
const down = () => new Response('stand-in', { status: 503 })
export default defineConfig({
  root: app,
  resolve: { alias: Object.fromEntries(Object.entries({
    '@test-issuer': 'server/auth/test-issuer.ts', '@scripted-model': 'test/scripted-model/index.ts', '@test-controls': 'server/ops/test-controls.ts',
    '@test-shop': 'server/egress/test-shop.ts', '@test-fakes': 'server/ops/test-fakes.ts', '@eval-trace': 'server/eval-trace/on.ts', '@': 'src',
  }).map(([k, v]) => [k, `${app}${v}`])) },
  define: { __INHOUSE_TEST_BUILD__: 'false', __INHOUSE_EVAL_BUILD__: 'false', __RELEASE_SHA__: JSON.stringify('test') },
  plugins: [cloudflareTest(async () => ({
    wrangler: { configPath: './wrangler.test.jsonc' },
    miniflare: {
      compatibilityDate: '2026-11-11',
      bindings: { TEST_MIGRATIONS: await readD1Migrations(`${app}server/migrations`) },
      images: { binding: 'IMAGES' },
      serviceBindings: {
        HUB: down, HUB_CONNECT: down, HUB_DELIVERY: down, HUB_WRITE: down,
        PICS: req => { const name = new URL(req.url).pathname.slice(1); return new Response(name ? readFileSync(`${pics}/${name}`) : JSON.stringify(readdirSync(pics).sort())) },
      },
    },
  }))],
  test: { include: ['evals/results/2026-12-25-10wh-small-pictures/measure.mjs'], setupFiles: ['server/testing/apply-migrations.ts'], testTimeout: 900_000, hookTimeout: 120_000, provide: { migrated: true } },
})
