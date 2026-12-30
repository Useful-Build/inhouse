// How we build and ship is written down in more than one place: what the runner imports and what its Dockerfile copies
// in, the product's config and the ones its tests and evals run on, the builds a guard reads and the ones its CI step
// makes. Each test here holds two of those together, so a change to one that forgets the other fails here, not after a
// deploy.
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { describe, expect, test } from 'vitest'
import { stripJsonc } from './check-product-config.mjs'
import { dockerfileInputs, matcher } from './runner-image-inputs.mjs'

const APP = resolve(import.meta.dirname, '..')
const read = file => readFileSync(join(APP, file), 'utf8')

describe('the runner image holds every shared file the runner imports', () => {
  const DOCKERFILE = read('runner/Dockerfile')
  const DOCKERIGNORE = read('runner/Dockerfile.dockerignore')

  /** The files a source imports when it runs. The bundler drops a whole `import type`, so the image doesn't need those. */
  const imported = source => [...source
    .replace(/\b(?:import|export)\s+type\s+(?:\{[^}]*\}|\*(?:\s+as\s+\w+)?|\w+)\s+from\s*['"][^'"]+['"]/g, '')
    .matchAll(/\b(?:from|import)\s*\(?\s*['"](\.[^'"]+)['"]/g)].map(m => m[1])

  /** Every file outside runner/ that the runner's code reaches, with the file that imports it. */
  const reached = () => {
    const outside = new Map()
    const files = readdirSync(join(APP, 'runner/src'), { recursive: true }).filter(f => /(?<!\.test)\.ts$/.test(f)).map(f => `runner/src/${f}`)
    // The list grows as it's read: a shared file's own imports count too.
    for (const file of files) {
      for (const specifier of imported(read(file))) {
        const target = relative(APP, resolve(APP, dirname(file), specifier))
        if (files.includes(target)) continue
        files.push(target)
        if (!target.startsWith('runner/')) outside.set(target, file)
      }
    }
    return outside
  }

  const missing = (dockerfile, dockerignore) => {
    const build = dockerfile.split(/^(?=FROM )/m).find(stage => /^FROM .* AS build$/m.test(stage))
    const copied = matcher(dockerfileInputs(build))
    const letIn = matcher(dockerignore.split('\n').filter(l => l.startsWith('!')).map(l => l.slice(1).replace(/\/$/, '')))
    return [...reached()].flatMap(([file, importer]) => [
      ...(copied(file) ? [] : [`${importer} imports ${file}: COPY it in the build stage of runner/Dockerfile`]),
      ...(letIn(file) ? [] : [`${importer} imports ${file}: runner/Dockerfile.dockerignore keeps it out`]),
    ])
  }

  test('a type import needs no copy, and an exported type hides no import under it', () => {
    expect(imported("import type { A } from './a.ts'\nexport type { B } from './b.ts'\nexport type C = { d: A }\nimport { e } from './e.ts'")).toEqual(['./e.ts'])
  })

  test('each one is copied in, and let into the build', () => {
    expect(reached().size).toBeGreaterThan(0)
    expect(missing(DOCKERFILE, DOCKERIGNORE)).toEqual([])
  })

  test.each(DOCKERFILE.split('\n').filter(l => l.startsWith('COPY shared/')))('says what is missing without: %s', line => {
    expect(missing(DOCKERFILE.replace(`${line}\n`, ''), DOCKERIGNORE)[0]).toContain(`imports ${line.split(' ')[1]}`)
  })

  test('says what is missing when the build lets nothing shared in', () => {
    expect(missing(DOCKERFILE, DOCKERIGNORE.replace('!shared/\n', ''))).toHaveLength(reached().size)
  })
})

describe('a config that stands in for another says where it differs', () => {
  /**
   * Which config stands in for which, and all that may differ, with why. A new difference fails until it's made the same
   * or given a line here, so a new binding or flag is a question for every config at once. A line that no longer differs
   * fails too.
   */
  const STAND_INS = [
    ['wrangler.test.jsonc', 'wrangler.product.jsonc', {
      placement: 'it runs beside its tests',
      'd1_databases.DB.database_name': 'its own database',
      'd1_databases.DB.database_id': 'its own database',
      'r2_buckets.FILES.bucket_name': 'its own bucket',
      ai: 'tests play a scripted model, and the config check refuses a real one',
      vpc_networks: 'tests play a scripted model, which needs no way out',
      images: 'the Library draws the originals without it',
      'secrets.required.AUDIT_HASH_KEY': 'an invented one, in vars',
      'secrets.required.SHOPIFY_WEBHOOK_SECRETS': 'invented ones, in vars',
      'secrets.required.AI_GATEWAY_TOKEN': 'it has no gateway',
      'vars.AUDIT_HASH_KEY': 'an invented key',
      'vars.SHOPIFY_WEBHOOK_SECRETS': 'invented keys',
      'vars.SLACK_SIGNING_SECRET': 'an invented key',
      'vars.INHOUSE_ACCESS': 'an invented sign-in',
      'vars.INHOUSE_TEST_BUILD': "the test issuer's switch",
      'vars.AI_GATEWAY_ID': 'it has no gateway',
      'vars.RUNNER_KEEP_WARM': 'it has no container to keep up',
      upload_source_maps: 'nobody reads its errors in a dashboard',
    }],
    ['wrangler.eval.jsonc', 'wrangler.product.jsonc', {
      name: 'a placeholder of its own, so a stray deploy never lands on the product',
      placement: 'nobody waits for it',
      'd1_databases.DB.database_name': 'its own database',
      'r2_buckets.FILES.bucket_name': 'its own bucket',
      vpc_networks: 'the sandbox lock takes no network binding, so the one model that needs it is refused there',
      images: 'the Library draws the originals without it',
      'services.HUB_WRITE.entrypoint': 'its writes go to a log, never to a shop',
      'services.HUB_DELIVERY': 'its brand only watches, so it delivers nothing',
      'secrets.required.SHOPIFY_WEBHOOK_SECRETS': 'no shop sends it webhooks',
      'vars.INHOUSE_TEST_BUILD': "the test issuer's switch",
      'vars.INHOUSE_EVAL_BRAND': "the eval brand's mark",
      'vars.RUNNER_KEEP_WARM': "unset means the product's own `always`",
    }],
    ['wrangler.hub.test.jsonc', 'wrangler.hub.jsonc', {
      main: 'the test hub adds invented upstreams',
      define: 'the mark the build check looks for',
      secrets: 'its keys are invented and sit in vars',
      vars: 'invented values',
    }],
  ]
  const config = file => JSON.parse(stripJsonc(read(file)))

  /** A config as `[path, value]` pairs. What's in a list goes by its name, so its order doesn't count. */
  const facts = (value, at = '') => (value === null || typeof value !== 'object' ? [[at, value]] : Object.entries(value).flatMap(([key, v]) => {
    const inList = Array.isArray(value)
    const name = !inList ? key : typeof v === 'object' ? (v.binding ?? v.name ?? key) : v
    return facts(inList && typeof v !== 'object' ? 'listed' : v, at ? `${at}.${name}` : name)
  }))
  const differences = (a, b) => {
    const [left, right] = [new Map(facts(a)), new Map(facts(b))]
    return [...new Set([...left.keys(), ...right.keys()])].filter(path => left.get(path) !== right.get(path))
  }
  const under = (name, path) => path === name || path.startsWith(`${name}.`)

  test.each(STAND_INS)('%s is %s but for what is named', (file, like, named) => {
    const differ = differences(config(file), config(like))
    const names = Object.keys(named)
    expect(differ.filter(path => !names.some(n => under(n, path))), `${file} and ${like} differ here. Make them the same, or say why not in STAND_INS`).toEqual([])
    expect(names.filter(n => !differ.some(path => under(n, path))), 'these no longer differ: take them out of STAND_INS').toEqual([])
  })

  test('tells the two that got away once: an eval build with no hub, and a test hub without the public-fetch flag', () => {
    const evals = config('wrangler.eval.jsonc')
    const hub = config('wrangler.hub.test.jsonc')
    expect(differences({ ...evals, services: evals.services.filter(s => s.binding !== 'HUB') }, evals)).toEqual(['services.HUB.binding', 'services.HUB.service', 'services.HUB.entrypoint'])
    expect(differences({ ...hub, compatibility_flags: [] }, hub)).toEqual(['compatibility_flags.global_fetch_strictly_public'])
  })
})

describe('a CI step that checks the product builds makes them all first', () => {
  const BUILDS = Object.keys(JSON.parse(read('package.json')).scripts).filter(name => name.startsWith('build:product'))
  const steps = workflow => workflow.split('\n').filter(l => /^[^#]*\bcheck-product-build\.mjs/.test(l))
  const unbuilt = step => BUILDS.filter(name => !new RegExp(`npm run ${name}(?![\\w-])`).test(step.split('check-product-build.mjs')[0]))

  test('every one of them', () => {
    const found = steps(read('../.github/workflows/ci.yml'))
    expect(found.length, 'ci.yml no longer runs check-product-build.mjs: point this test at the file that does').toBeGreaterThan(0)
    expect(found.map(step => [step.trim(), unbuilt(step)]).filter(([, left]) => left.length > 0), 'put `npm run <build>` for each of these before check-product-build.mjs, on its line in .github/workflows/ci.yml').toEqual([])
  })

  test('names the build a step forgot', () => {
    expect(unbuilt('run: npm run build:product && npm run build:product-test && node scripts/check-product-build.mjs')).toEqual(['build:product-eval'])
  })
})
