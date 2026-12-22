// scripts/check-product-config.mjs: one failing fixture per rule (each must exit 1 and name its rule), one passing
// fixture per JSONC shape the parser must take (exit 0), the test build's own config refused (exit 1, as CI requires), and usage or an unreadable file exit 2.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { checkHub, checkPool, stripJsonc } from './check-product-config.mjs'
import { DIAGRAM_FRAME_SCRIPT, DIAGRAM_WRAPPER_PAGE } from '../shared/diagram-types.ts'

const script = fileURLToPath(new URL('./check-product-config.mjs', import.meta.url))
const fixtures = fileURLToPath(new URL('./check-product-config-fixtures/', import.meta.url))
const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' })

/** What each failing fixture's report must say: the rule, not just any failure. */
const RULE_TEXT = {
  'test-build-var': 'vars.INHOUSE_TEST_BUILD is set',
  'test-issuer-jwks': 'vars.TEST_ISSUER_JWKS is set',
  // The eval build (p3-eval-observability rev 2, rec 2): the eval brand marker is the sandbox eval deployment's alone.
  'eval-brand-var': "vars.INHOUSE_EVAL_BRAND is set: only the sandbox's eval deployment is an eval brand",
  'env-block': 'env is set: a deployable config has no env blocks',
  // One door: the one app, never the old two-app list, and no key the Worker's strict schema would refuse.
  'apps-list': 'INHOUSE_ACCESS has an apps list (the old two-app shape)',
  'access-unknown-key': 'INHOUSE_ACCESS.allowAll is set',
  'access-not-object': 'vars.INHOUSE_ACCESS must be a JSON object',
  'team-domain': 'teamDomain must be https://<name>.cloudflareaccess.com',
  'access-not-json': 'INHOUSE_ACCESS is missing or not JSON',
  'app-no-origin': 'has no origin',
  'app-no-aud': 'has no aud',
  'origin-not-https': 'must be a bare https:// origin',
  'aud-not-hex': 'aud must be 64 lowercase hex',
  'service-token-role': 'maps a token to "admin"',
  // The Worker's schema requires serviceTokens as a record with non-empty keys, so a config without one never boots.
  'service-tokens-missing': 'INHOUSE_ACCESS.serviceTokens must be an object',
  'service-tokens-null': 'INHOUSE_ACCESS.serviceTokens must be an object',
  'service-tokens-array': 'INHOUSE_ACCESS.serviceTokens must be an object',
  'service-tokens-string': 'INHOUSE_ACCESS.serviceTokens must be an object',
  'service-token-empty-id': 'INHOUSE_ACCESS.serviceTokens has an empty token client id',
  'brand-workers-dev': 'workers.dev or preview hostname',
  'brand-preview-host': 'workers.dev or preview hostname',
  'workers-dev-true': 'workers_dev must be false',
  'preview-urls-true': 'preview_urls must be false',
  'workers-dev-missing': 'workers_dev must be false',
  'version-metadata-missing': 'version_metadata needs a binding name',
  'secret-var-named': 'vars.AUDIT_HASH_KEY looks like a secret',
  'secret-var-pattern': 'vars.SESSION_TOKEN looks like a secret',
  // P8a F2: the Shopify webhook secrets are a Worker secret, never a var (its name ends in SECRETS, which the pattern misses).
  'secret-var-webhook': 'vars.SHOPIFY_WEBHOOK_SECRETS looks like a secret',
  // P3 (p3-design section 7).
  'pool-mismatch': "the Runner container's max_instances (4) must be 3 x RUNNER_POOL (6)",
  'pool-not-number': 'vars.RUNNER_POOL must be a whole number of 2 or more',
  'pool-no-container': 'containers must be exactly one, for the Runner class',
  // P3 (p3-design 8.2): the gateway the egress calls must be named.
  'gateway-id-empty': 'vars.AI_GATEWAY_ID must name the AI Gateway',
  // P4 (p4-h1.md OC 4), widened by P5 W1, P5 W4, and Stage 1 M2-C: HUB, HUB_CONNECT, HUB_DELIVERY, HUB_WRITE.
  'hub-server-gateway': "services[0] binds ServerGateway: the product Worker binds the hub's HUB → ReadGateway, HUB_CONNECT → ConnectGateway, HUB_DELIVERY → DeliveryGateway, HUB_WRITE → WriteGateway only",
  'hub-no-entrypoint': 'services[0] binds inhouse-hub with no entrypoint (its default export): bind ReadGateway',
  'hub-other-entrypoint': 'services[0].entrypoint must be ReadGateway for HUB, not "Admin"',
  'hub-second-entry': 'services must bind HUB exactly once (found 2)',
  'hub-missing': 'services must bind HUB exactly once (found 0)',
  'hub-other-service': 'services[1] binds "other-worker": the product Worker binds the hub (HUB → ReadGateway, HUB_CONNECT → ConnectGateway, HUB_DELIVERY → DeliveryGateway, HUB_WRITE → WriteGateway) only',
  'hub-binding-name': 'services[0] binds inhouse-hub as "SHOPIFY": its bindings are HUB, HUB_CONNECT, HUB_DELIVERY and HUB_WRITE',
  'hub-connect-missing': 'services must bind HUB_CONNECT exactly once (found 0)',
  'hub-connect-entrypoint': 'services[1].entrypoint must be ConnectGateway for HUB_CONNECT, not "DeliveryGateway"',
  // P5 W4 (B2, 2026-11-21): HUB_DELIVERY → DeliveryGateway joins the exact list.
  'hub-delivery-missing': 'services must bind HUB_DELIVERY exactly once (found 0)',
  'hub-delivery-entrypoint': 'services[2].entrypoint must be DeliveryGateway for HUB_DELIVERY, not "ConnectGateway"',
  // HUB_WRITE → WriteGateway joins the exact list.
  'hub-write-missing': 'services must bind HUB_WRITE exactly once (found 0)',
  'hub-write-entrypoint': 'services[3].entrypoint must be WriteGateway for HUB_WRITE, not "ReadGateway"',
  // Stage 2 trust audit M3: WebFetch's global fetch() routes as on the public internet, never straight to a same-zone origin.
  'fetch-not-strict': 'compatibility_flags must hold global_fetch_strictly_public and not global_fetch_private_origin',
  // unsafe.metadata would override compatibility_flags at upload; a product config without main skipped the fetch rule.
  'unsafe': 'unsafe is set: a deployable config has no unsafe block',
  'no-main': 'main must be set: the product is a Worker script',
  // The product template's region hint, and only that (absent passes: a build before it had none).
  'placement-region': 'placement must be absent or exactly { region: "aws:us-east-1" } (the product template\'s region hint), not {"region":"aws:eu-west-1"}',
  'placement-field': 'placement must be absent or exactly { region: "aws:us-east-1" } (the product template\'s region hint), not {"region":"aws:us-east-1","mode":"smart"}',
  'sbx-name': 'config.name carries inhouse-sbx-',
  'sbx-host': 'config.vars.INHOUSE_ACCESS carries inhouse-sbx-',
}

describe('check-product-config', () => {
  const failing = readdirSync(fixtures).filter(f => f.startsWith('fail-')).map(f => f.slice(5, -'.jsonc'.length))

  test('every rule has a failing fixture, and every failing fixture a rule', () => {
    expect(failing.sort()).toEqual(Object.keys(RULE_TEXT).sort())
  })

  for (const rule of Object.keys(RULE_TEXT)) {
    test(`refuses ${rule} with exit 1 and names it`, () => {
      const r = run(`${fixtures}fail-${rule}.jsonc`)
      expect(r.status).toBe(1)
      expect(r.stderr).toContain(RULE_TEXT[rule])
      // One rule broken: exactly one failure listed.
      expect(r.stderr.split('\n').filter(l => l.startsWith('  - '))).toHaveLength(1)
    })
  }

  for (const pass of readdirSync(fixtures).filter(f => f.startsWith('pass'))) {
    test(`passes ${pass} with exit 0`, () => {
      const r = run(`${fixtures}${pass}`)
      expect(r.stderr).toBe('')
      expect(r.status).toBe(0)
    })
  }

  test('stripJsonc drops a trailing comma before comments and the closing bracket, and keeps commas in strings', () => {
    expect(JSON.parse(stripJsonc('{"a": 1, // c\n /* d */ }'))).toEqual({ a: 1 })
    expect(JSON.parse(stripJsonc('[1, /* x */\n]'))).toEqual([1])
    expect(JSON.parse(stripJsonc('{"a": ",}", "b": [1, 2], /* , */ "c": 3}'))).toEqual({ a: ',}', b: [1, 2], c: 3 })
  })

  // The real deployable template: INHOUSE_ACCESS is filled the way the ops repo fills it, from the pass fixture's value.
  const template = fileURLToPath(new URL('../wrangler.product.jsonc', import.meta.url))
  const accessOf = file => JSON.parse(stripJsonc(readFileSync(file, 'utf8'))).vars.INHOUSE_ACCESS
  test('passes wrangler.product.jsonc with INHOUSE_ACCESS filled in', () => {
    const config = JSON.parse(stripJsonc(readFileSync(template, 'utf8')))
    config.vars.INHOUSE_ACCESS = accessOf(`${fixtures}pass.jsonc`)
    // The template gets this binding in #125; the test passes on a base with or without it.
    config.version_metadata ??= { binding: 'CF_VERSION_METADATA' }
    // The template binds AI and ships AI_GATEWAY_ID empty; the release fills it like INHOUSE_ACCESS.
    config.vars.AI_GATEWAY_ID = 'house-gateway'
    const file = join(mkdtempSync(join(tmpdir(), 'product-config-')), 'filled.json')
    writeFileSync(file, JSON.stringify(config))
    const r = run(file)
    expect(r.stderr).toBe('')
    expect(r.status).toBe(0)
  })

  test('refuses wrangler.product.jsonc with INHOUSE_ACCESS filled but AI_GATEWAY_ID left empty, naming that rule only', () => {
    const config = JSON.parse(stripJsonc(readFileSync(template, 'utf8')))
    config.vars.INHOUSE_ACCESS = accessOf(`${fixtures}pass.jsonc`)
    config.version_metadata ??= { binding: 'CF_VERSION_METADATA' }
    expect(config.ai).toEqual({ binding: 'AI' })
    expect(config.vars.AI_GATEWAY_ID).toBe('')
    const file = join(mkdtempSync(join(tmpdir(), 'product-config-')), 'unfilled-gateway.json')
    writeFileSync(file, JSON.stringify(config))
    const r = run(file)
    expect(r.status).toBe(1)
    expect(r.stderr.split('\n').filter(l => l.startsWith('  - '))).toEqual([
      '  - vars.AI_GATEWAY_ID must name the AI Gateway (lowercase letters, digits and dashes): the egress calls the model through it',
    ])
  })

  test('refuses a config that also holds global_fetch_private_origin, naming the strict fetch rule only', () => {
    const config = JSON.parse(stripJsonc(readFileSync(`${fixtures}pass.jsonc`, 'utf8')))
    config.compatibility_flags = ['global_fetch_strictly_public', 'global_fetch_private_origin']
    const file = join(mkdtempSync(join(tmpdir(), 'product-config-')), 'private-origin.json')
    writeFileSync(file, JSON.stringify(config))
    const r = run(file)
    expect(r.status).toBe(1)
    expect(r.stderr.split('\n').filter(l => l.startsWith('  - '))).toEqual([`  - ${RULE_TEXT['fetch-not-strict']}: WebFetch's fetch to a host in the Worker's own zone would otherwise skip that zone's Workers and security settings`])
  })

  test('refuses global_fetch_private_origin in a config with no main, naming both rules', () => {
    const config = JSON.parse(stripJsonc(readFileSync(`${fixtures}pass.jsonc`, 'utf8')))
    delete config.main
    config.compatibility_flags = ['global_fetch_private_origin']
    const file = join(mkdtempSync(join(tmpdir(), 'product-config-')), 'no-main-private-origin.json')
    writeFileSync(file, JSON.stringify(config))
    const r = run(file)
    expect(r.status).toBe(1)
    const lines = r.stderr.split('\n').filter(l => l.startsWith('  - '))
    expect(lines).toHaveLength(2)
    expect(lines.some(l => l.includes(RULE_TEXT['no-main']))).toBe(true)
    expect(lines.some(l => l.includes(RULE_TEXT['fetch-not-strict']))).toBe(true)
  })

  // Every product build that runs WebFetch (the product, the test build the sandbox deploys per PR, the eval build)
  // carries the flag in its source config; the vite plugin copies compatibility_flags into the generated config.
  for (const name of ['wrangler.product.jsonc', 'wrangler.test.jsonc', 'wrangler.eval.jsonc']) {
    test(`${name} holds global_fetch_strictly_public`, () => {
      const config = JSON.parse(stripJsonc(readFileSync(fileURLToPath(new URL(`../${name}`, import.meta.url)), 'utf8')))
      expect(config.compatibility_flags).toContain('global_fetch_strictly_public')
      expect(config.compatibility_flags).not.toContain('global_fetch_private_origin')
    })
  }

  // The product Worker's API handlers run beside D1's primary and the brand's objects (US East),
  // not near the visitor; dropping the hint puts three Atlantic trips back on every European API call.
  test('wrangler.product.jsonc places its Worker by region hint at aws:us-east-1', () => {
    expect(JSON.parse(stripJsonc(readFileSync(template, 'utf8'))).placement).toEqual({ region: 'aws:us-east-1' })
  })

  test('refuses the unfilled wrangler.product.jsonc on INHOUSE_ACCESS only', () => {
    const r = run(template)
    expect(r.status).toBe(1)
    // Without #125's version_metadata binding the template also lists that rule; this test is about INHOUSE_ACCESS.
    const lines = r.stderr.split('\n').filter(l => l.startsWith('  - ') && !l.includes('version_metadata'))
    expect(lines).toEqual(['  - vars.INHOUSE_ACCESS is missing or not JSON'])
  })

  // An Access path covers its sub-paths and matches case-insensitively (#1077), so under or on any other spelling of
  // the two paths Access opens without a sign-in (the client ID page and the diagram frame's script) Cloudflare's
  // single-page fallback would serve the app's page past Access: the Worker must see those paths (it answers 404,
  // server/index.ts). It sees every path no static file has, as long as that fallback is off (`not_found_handling:
  // none`) and no rule sends a missing file anywhere else: a `!` rule would, straight to the assets, whose 404 carries
  // its folder's year-long Cache-Control. The static files must stay served before the Worker, or their _headers blocks
  // (the script's own cache rule) would not apply. `routesToWorker` is Cloudflare's rule for `run_worker_first`: each pattern a case-sensitive whole-path match where `*` is any run
  // of characters (workers-shared asset-worker/src/utils/rules-engine.ts, generateGlobOnlyRuleRegExp, as bundled in
  // @cloudflare/vite-plugin's router worker), a `!` pattern wins over the rest, and the list's order means nothing.
  const globRegExp = glob => new RegExp(`^${glob.split('*').map(part => part.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')).join('.*')}$`)
  const routesToWorker = rules => {
    const assetFirst = rules.filter(r => r.startsWith('!')).map(r => globRegExp(r.slice(1)))
    const workerFirst = rules.filter(r => !r.startsWith('!')).map(globRegExp)
    return path => !assetFirst.some(r => r.test(path)) && workerFirst.some(r => r.test(path))
  }
  /** Every upper- and lower-case spelling of `path` (2^letters of them). */
  const spellings = path => [...path].reduce((acc, ch) => {
    const forms = ch.toLowerCase() === ch.toUpperCase() ? [ch] : [ch.toLowerCase(), ch.toUpperCase()]
    return acc.flatMap(a => forms.map(f => a + f))
  }, [''])
  const PRODUCT_CONFIGS = ['wrangler.product.jsonc', 'wrangler.test.jsonc', 'wrangler.eval.jsonc']
  // public/ is copied into every build; the product build adds the diagram frame's script and wrapper page
  // (build-support/diagram-frame.ts emits them at these paths) and Vite's hashed assets/. `_headers` is config, never served.
  const publicFiles = readdirSync(fileURLToPath(new URL('../public/', import.meta.url)), { withFileTypes: true, recursive: true })
    .filter(e => e.isFile() && !e.name.startsWith('_'))
    .map(e => `/${relative(fileURLToPath(new URL('../public/', import.meta.url)), join(e.parentPath, e.name)).split(sep).join('/')}`)
  const STATICS = new Set([...publicFiles, DIAGRAM_FRAME_SCRIPT, DIAGRAM_WRAPPER_PAGE, '/', '/assets/index-abc123.js', '/assets/index-abc123.css'])
  /**
   * Whether the Worker answers `path`: a rule sends it there, or no static file has it (the assets decode it and collapse
   * its slashes). True only of a config with the fallback off and no `!` rule, so that is checked first.
   */
  const workerAnswers = (name, config) => {
    expect(config.assets.not_found_handling, name).toBe('none')
    expect(config.assets.run_worker_first, name).toEqual(['/api/*'])
    const workerFirst = routesToWorker(config.assets.run_worker_first)
    return path => workerFirst(path) || !STATICS.has(decodeURIComponent(path).replace(/\/+/g, '/'))
  }
  const readConfig = name => JSON.parse(stripJsonc(readFileSync(fileURLToPath(new URL(`../${name}`, import.meta.url)), 'utf8')))

  test('the routing rules match Cloudflare\'s glob semantics on known cases', () => {
    const r = routesToWorker(['/api/*', '/*.*', '!/assets/*'])
    expect(r('/api/x')).toBe(true)
    expect(r('/API/x')).toBe(false)
    expect(r('/a.b')).toBe(true)
    expect(r('/assets/a.js')).toBe(false)
    expect(r('/Assets/a.js')).toBe(true)
    expect(r('/')).toBe(false)
    expect(globRegExp('/x[ab]').test('/xa'), 'a bracket is literal, not a class').toBe(false)
  })

  test('every product Worker config sends /api/*, the client ID page and every spelling of, or path under, both open paths to the Worker', () => {
    for (const name of PRODUCT_CONFIGS) {
      const toWorker = workerAnswers(name, readConfig(name))
      for (const path of ['/api/', '/api/brands', '/oauth/client.json']) expect(toWorker(path), `${name} ${path}`).toBe(true)
      for (const open of ['/oauth/client.json', '/diagram-frame.js']) {
        const all = spellings(open)
        expect(all.length, open).toBe(2 ** [...open].filter(ch => /[a-z]/.test(ch)).length)
        for (const spelling of all) {
          for (const suffix of ['/', '/x', '/x/index.html', '//']) expect(toWorker(spelling + suffix), `${name} ${spelling + suffix}`).toBe(true)
          // The diagram frame's script itself stays a static asset; every other spelling of it reaches the Worker.
          if (spelling !== '/diagram-frame.js') expect(toWorker(spelling), `${name} ${spelling}`).toBe(true)
        }
      }
    }
  })

  test('every static file and the app\'s page stay served before the Worker; a missing script or font reaches it', () => {
    expect(publicFiles.length).toBeGreaterThan(0)
    for (const name of PRODUCT_CONFIGS) {
      const toWorker = workerAnswers(name, readConfig(name))
      for (const path of STATICS) expect(toWorker(path), `${name} ${path}`).toBe(false)
      for (const path of ['/assets/index-gone.js', '/fonts/gone.woff2']) expect(toWorker(path), `${name} ${path}`).toBe(true)
    }
  })

  test('refuses wrangler.test.jsonc with exit 1, listing every reason', () => {
    const r = run(fileURLToPath(new URL('../wrangler.test.jsonc', import.meta.url)))
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('vars.INHOUSE_TEST_BUILD is set')
    expect(r.stderr).toContain('teamDomain must be')
    expect(r.stderr).toContain('must be a bare https:// origin')
  })

  // P3 (p3-design section 13): no gateway in the test config, whatever else refuses it.
  const testConfig = () => JSON.parse(stripJsonc(readFileSync(fileURLToPath(new URL('../wrangler.test.jsonc', import.meta.url)), 'utf8')))
  const GATEWAY = 'a test-build config has an AI binding or a gateway var or secret: tests never reach the gateway'
  test('wrangler.test.jsonc has the runner pool and no gateway; adding an AI binding, a gateway var or secret is named', () => {
    expect(checkPool(testConfig())).toEqual([])
    expect(checkPool({ ...testConfig(), ai: { binding: 'AI' } })).toEqual([GATEWAY])
    const c = testConfig()
    expect(checkPool({ ...c, vars: { ...c.vars, AI_GATEWAY_ID: 'gw' } })).toEqual([GATEWAY])
    expect(checkPool({ ...c, secrets: { required: ['AI_GATEWAY_TOKEN'] } })).toEqual([GATEWAY])
    // #240 review O-L3: only the sandbox's eval mode lifts it, and only for exactly `true` on both (an exported lock).
    const gw = { ...c, ai: { binding: 'AI' } }
    for (const o of [{ sandbox: true, evalMode: 'yes' }, { sandbox: 'yes', evalMode: true }, { sandbox: 1, evalMode: 1 }, { evalMode: true }, { sandbox: true }]) {
      expect(checkPool(gw, o), JSON.stringify(o)).toEqual([GATEWAY])
    }
    expect(checkPool(gw, { sandbox: true, evalMode: true })).toEqual([])
    // The product config may name the gateway: the rule is about the test build only.
    const product = JSON.parse(stripJsonc(readFileSync(template, 'utf8')))
    expect(checkPool(product)).toEqual([])
    expect(product.vars.AI_GATEWAY_ID).toBe('')
    expect(product.secrets.required).toEqual(['AUDIT_HASH_KEY', 'AI_GATEWAY_TOKEN', 'SHOPIFY_WEBHOOK_SECRETS'])
  })
  test('the two Worker configs carry the same pool: RUNNER_POOL 2, one Runner container of standard-4 with 6 instances from ./runner/Dockerfile', () => {
    for (const c of [testConfig(), JSON.parse(stripJsonc(readFileSync(template, 'utf8')))]) {
      expect(c.vars.RUNNER_POOL).toBe('2')
      expect(c.containers).toEqual([{ class_name: 'Runner', image: './runner/Dockerfile', image_build_context: '.', instance_type: 'standard-4', max_instances: 6 }])
      expect(c.durable_objects.bindings).toEqual([{ name: 'BRAND_AGENT', class_name: 'BrandAgent' }, { name: 'RUNNER', class_name: 'Runner' }])
      expect(c.migrations).toEqual([{ tag: 'p3-v1', new_sqlite_classes: ['BrandAgent', 'Runner'] }])
      expect(c.dev).toEqual({ enable_containers: false })
    }
  })

  // P4 (p4-h1.md OC 4), widened by P5 W1, P5 W4, and Stage 1 M2-C: HUB, HUB_CONNECT, HUB_DELIVERY, HUB_WRITE.
  const HUB = [
    { binding: 'HUB', service: 'inhouse-hub', entrypoint: 'ReadGateway' },
    { binding: 'HUB_CONNECT', service: 'inhouse-hub', entrypoint: 'ConnectGateway' },
    { binding: 'HUB_DELIVERY', service: 'inhouse-hub', entrypoint: 'DeliveryGateway' },
    { binding: 'HUB_WRITE', service: 'inhouse-hub', entrypoint: 'WriteGateway' },
  ]
  test('the two Worker configs bind HUB, HUB_CONNECT, HUB_DELIVERY and HUB_WRITE once each, and the hub rule passes both', () => {
    for (const c of [testConfig(), JSON.parse(stripJsonc(readFileSync(template, 'utf8')))]) {
      expect(c.services).toEqual(HUB)
      expect(checkHub(c)).toEqual([])
    }
  })
  test('the hub rule names a ServerGateway entry on any service, and a services value that is not a list', () => {
    expect(checkHub({ services: [...HUB, { binding: 'HUB_SERVER', service: 'inhouse-hub', entrypoint: 'ServerGateway' }] })).toEqual([
      "services[4] binds ServerGateway: the product Worker binds the hub's HUB → ReadGateway, HUB_CONNECT → ConnectGateway, HUB_DELIVERY → DeliveryGateway, HUB_WRITE → WriteGateway only",
    ])
    expect(checkHub({ services: [...HUB, { binding: 'OTHER', service: 'renamed-hub', entrypoint: 'ServerGateway' }] })).toEqual([
      "services[4] binds ServerGateway: the product Worker binds the hub's HUB → ReadGateway, HUB_CONNECT → ConnectGateway, HUB_DELIVERY → DeliveryGateway, HUB_WRITE → WriteGateway only",
    ])
    // Changed in the review fold (#237): another service is refused (was allowed).
    expect(checkHub({ services: [...HUB, { binding: 'OTHER', service: 'other-worker' }] })).toEqual([
      'services[4] binds "other-worker": the product Worker binds the hub (HUB → ReadGateway, HUB_CONNECT → ConnectGateway, HUB_DELIVERY → DeliveryGateway, HUB_WRITE → WriteGateway) only',
    ])
    expect(checkHub({ services: [{ ...HUB[0], props: { mode: 'server' } }, HUB[1], HUB[2], HUB[3]] })).toEqual([
      'services[0] has props: the hub entry is binding, service and entrypoint only',
    ])
    expect(checkHub({ services: { HUB: 'inhouse-hub' } })).toEqual(['services must be a list'])
  })
  test('P5 W1: each binding gets its own entrypoint, never the other one', () => {
    expect(checkHub({ services: [{ ...HUB[0], entrypoint: 'ConnectGateway' }, { ...HUB[1], entrypoint: 'ReadGateway' }, HUB[2], HUB[3]] })).toEqual([
      'services[0].entrypoint must be ReadGateway for HUB, not "ConnectGateway"',
      'services[1].entrypoint must be ConnectGateway for HUB_CONNECT, not "ReadGateway"',
    ])
    expect(checkHub({ services: [] })).toEqual([
      'services must bind HUB exactly once (found 0)',
      'services must bind HUB_CONNECT exactly once (found 0)',
      'services must bind HUB_DELIVERY exactly once (found 0)',
      'services must bind HUB_WRITE exactly once (found 0)',
    ])
    expect(checkHub({ services: [...HUB, HUB[1]] })).toEqual(['services must bind HUB_CONNECT exactly once (found 2)'])
  })
  test('P5 W4 & M2-C: HUB_DELIVERY and HUB_WRITE are each bound once with their own entrypoint', () => {
    expect(checkHub({ services: [...HUB, HUB[2]] })).toEqual(['services must bind HUB_DELIVERY exactly once (found 2)'])
    expect(checkHub({ services: [HUB[0], HUB[1], { ...HUB[2], entrypoint: 'ServerGateway' }, HUB[3]] })).toEqual([
      "services[2] binds ServerGateway: the product Worker binds the hub's HUB → ReadGateway, HUB_CONNECT → ConnectGateway, HUB_DELIVERY → DeliveryGateway, HUB_WRITE → WriteGateway only",
    ])
    expect(checkHub({ services: [HUB[0], HUB[1], { ...HUB[2], entrypoint: 'ReadGateway' }, HUB[3]] })).toEqual([
      'services[2].entrypoint must be DeliveryGateway for HUB_DELIVERY, not "ReadGateway"',
    ])
    expect(checkHub({ services: [...HUB, HUB[3]] })).toEqual(['services must bind HUB_WRITE exactly once (found 2)'])
    expect(checkHub({ services: [HUB[0], HUB[1], HUB[2], { ...HUB[3], entrypoint: 'ReadGateway' }] })).toEqual([
      'services[3].entrypoint must be WriteGateway for HUB_WRITE, not "ReadGateway"',
    ])
  })
  // EvalWriteGateway, the hub test build's write log, is the eval config's alone (check-product-config
  // --sandbox --eval); a product config binding it is refused like any other entrypoint for HUB_WRITE.
  test('M3-R: the product config never binds HUB_WRITE to EvalWriteGateway', () => {
    expect(checkHub({ services: [HUB[0], HUB[1], HUB[2], { ...HUB[3], entrypoint: 'EvalWriteGateway' }] })).toEqual([
      'services[3].entrypoint must be WriteGateway for HUB_WRITE, not "EvalWriteGateway"',
    ])
    const evalTemplate = JSON.parse(stripJsonc(readFileSync(fileURLToPath(new URL('../wrangler.eval.jsonc', import.meta.url)), 'utf8')))
    expect(checkHub(evalTemplate)).toEqual(expect.arrayContaining(['services[2].entrypoint must be WriteGateway for HUB_WRITE, not "EvalWriteGateway"']))
  })

  test('usage and an unreadable file exit 2', () => {
    expect(run().status).toBe(2)
    expect(run('a', 'b').status).toBe(2)
    expect(run(`${fixtures}does-not-exist.jsonc`).status).toBe(2)
  })
})
