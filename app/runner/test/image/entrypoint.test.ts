// The image's entrypoint (image/bin/entrypoint.sh), run as a script with its paths pointed at temp folders. Ways it
// could fail, written first: with the intercept CA there, NODE_EXTRA_CA_CERTS isn't set for the root (and so not for
// the sessions), the CA isn't copied into the trust store folder, its hash link or its place in the bundle is missing,
// doubled, stale or unreadable to a session user, the bundle is left half written, or a failed step is ignored; without
// it, the runner doesn't start, or starts with a CA variable naming a missing file; the command it's given isn't the one run.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

const SCRIPT = fileURLToPath(new URL('../../image/bin/entrypoint.sh', import.meta.url))
const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'entrypoint-'))
  dirs.push(d)
  return d
}
/** Runs the entrypoint with `node -e` printing what the started process sees. */
function run(env: Record<string, string>) {
  const out = execFileSync('/bin/sh', [SCRIPT, process.execPath, '-e', 'console.log(JSON.stringify({ ca: process.env.NODE_EXTRA_CA_CERTS ?? null }))'], {
    env: { PATH: process.env.PATH!, INHOUSE_CA_WAIT_SECONDS: '0', ...env },
    encoding: 'utf8',
  })
  return out.trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
}

// Real CAs, made once, each with a server certificate it signed (`signed`, by the CA's text): the intercept's, another
// one, one with the first's name (so its hash) and its own key, and one that stands for the image's public CAs.
const made = mkdtempSync(join(tmpdir(), 'entrypoint-certs-'))
afterAll(() => rmSync(made, { recursive: true, force: true }))
const pem = { ca: '', other: '', sameName: '', publicCa: '' }
const signed = new Map<string, string>()
beforeAll(() => {
  const openssl = (...args: string[]) => execFileSync('openssl', args, { cwd: made, stdio: 'pipe' })
  const key = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes']
  openssl('req', ...key, '-keyout', 'leaf.key', '-subj', '/CN=shop.example', '-out', 'leaf.csr')
  const make = (cn: string) => {
    openssl('req', '-x509', ...key, '-keyout', 'ca.key', '-subj', `/CN=${cn}`, '-days', '2', '-out', 'ca.crt')
    openssl('x509', '-req', '-in', 'leaf.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-days', '2', '-out', 'leaf.crt')
    const ca = readFileSync(join(made, 'ca.crt'), 'utf8')
    signed.set(ca, readFileSync(join(made, 'leaf.crt'), 'utf8'))
    return ca
  }
  pem.ca = make('Intercept CA')
  pem.other = make('Another intercept CA')
  pem.sameName = make('Intercept CA')
  pem.publicCa = make('A public CA')
})

/** A container's disk as the image built it: one public CA in the bundle, and the intercept certificate at its path. */
function disk(cert: string) {
  const d = temp()
  const [certs, trust, bin] = [join(d, 'certs'), join(d, 'trust'), join(d, 'bin')]
  for (const p of [certs, bin]) mkdirSync(p)
  const [ca, base, bundle] = [join(d, 'ca.crt'), join(d, 'base.crt'), join(certs, 'ca-certificates.crt')]
  // Root-only at the source, as the container's file may be.
  writeFileSync(ca, cert, { mode: 0o600 })
  writeFileSync(base, pem.publicCa)
  writeFileSync(bundle, pem.publicCa)
  return {
    d,
    ca,
    certs,
    bin,
    bundle,
    copy: join(trust, 'cloudflare-containers-ca.crt'),
    boot: () => run({ INHOUSE_CA_FILE: ca, INHOUSE_CA_TRUST_DIR: trust, INHOUSE_CA_CERTS_DIR: certs, INHOUSE_CA_BASE_BUNDLE: base, PATH: `${bin}:${process.env.PATH}` }),
    /** The store's links, each with what it points at. */
    links: () => Object.fromEntries(readdirSync(certs).filter((f) => lstatSync(join(certs, f)).isSymbolicLink()).map((f) => [f, readlinkSync(join(certs, f))])),
  }
}
type Disk = ReturnType<typeof disk>
const hashOf = (cert: string) => execFileSync('openssl', ['x509', '-hash', '-noout'], { input: cert, encoding: 'utf8' }).trim()
/** Whether OpenSSL trusts what the CA signed through the hash links, and through the bundle. */
function trusted(on: Disk, ca: string) {
  const file = join(on.d, 'asked.crt')
  writeFileSync(file, signed.get(ca)!)
  const by = (...from: string[]) => {
    const r = spawnSync('openssl', ['verify', ...from, file], { encoding: 'utf8' })
    return r.status === 0 && r.stdout.trim() === `${file}: OK`
  }
  return { links: by('-CApath', on.certs), bundle: by('-CAfile', on.bundle) }
}
/** Puts a stand-in for a command first on the entrypoint's PATH. */
const standIn = (on: Disk, name: string, script: string) => writeFileSync(join(on.bin, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 })

describe('the entrypoint', () => {
  it('a CA file there but not a whole certificate (still being written): the runner does not start', () => {
    const d = temp()
    const ca = join(d, 'ca.crt')
    writeFileSync(ca, '-----BEGIN CERTIFICATE-----\nMII')
    expect(() => run({ INHOUSE_CA_FILE: ca, INHOUSE_CA_TRUST_DIR: join(d, 'trust') })).toThrow()
  })

  it('with the CA: copied into the trust store and the store updated; NODE_EXTRA_CA_CERTS names it for the command', () => {
    const on = disk(pem.ca)
    expect(trusted(on, pem.ca)).toEqual({ links: false, bundle: false })
    const lines = on.boot()
    expect(lines).toEqual([{ type: 'intercept_ca', found: true, systemStore: 'system' }, { ca: on.copy }])
    expect(readFileSync(on.copy, 'utf8')).toBe(pem.ca)
    expect(readFileSync(on.bundle, 'utf8')).toBe(pem.publicCa + pem.ca)
    expect(on.links()).toEqual({ 'cloudflare-containers-ca.pem': on.copy, [`${hashOf(pem.ca)}.0`]: 'cloudflare-containers-ca.pem' })
    expect(trusted(on, pem.ca)).toEqual({ links: true, bundle: true })
    // Readable by the non-root session users, whatever the source's mode.
    expect(statSync(on.copy).mode & 0o777).toBe(0o644)
    expect(statSync(on.bundle).mode & 0o777).toBe(0o644)
    expect(existsSync(`${on.bundle}.new`)).toBe(false)
  })

  it('reads one certificate, not the whole store: openssl runs once and update-ca-certificates never', () => {
    const on = disk(pem.ca)
    const log = join(on.d, 'calls')
    const openssl = execFileSync('/bin/sh', ['-c', 'command -v openssl'], { encoding: 'utf8' }).trim()
    standIn(on, 'openssl', `echo openssl >> '${log}'; exec '${openssl}' "$@"`)
    standIn(on, 'update-ca-certificates', `echo update-ca-certificates >> '${log}'`)
    on.boot()
    expect(readFileSync(log, 'utf8')).toBe('openssl\n')
  })

  it('a certificate without a last newline: the bundle still ends in one', () => {
    const on = disk(pem.ca.trimEnd())
    on.boot()
    expect(readFileSync(on.bundle, 'utf8')).toBe(pem.publicCa + pem.ca)
    expect(trusted(on, pem.ca)).toEqual({ links: true, bundle: true })
  })

  it('another CA already has the hash: the certificate takes the next number and both stay trusted', () => {
    const on = disk(pem.ca)
    const hash = hashOf(pem.ca)
    expect(hashOf(pem.sameName)).toBe(hash)
    writeFileSync(join(on.certs, 'public.pem'), pem.sameName)
    symlinkSync('public.pem', join(on.certs, `${hash}.0`))
    const links = { [`${hash}.0`]: 'public.pem', 'cloudflare-containers-ca.pem': on.copy, [`${hash}.1`]: 'cloudflare-containers-ca.pem' }
    on.boot()
    expect(on.links()).toEqual(links)
    expect([trusted(on, pem.ca).links, trusted(on, pem.sameName).links]).toEqual([true, true])
    // A restart finds its own link gone from .1 and takes the same number, not .2.
    on.boot()
    expect(on.links()).toEqual(links)
  })

  it('a restart on the same disk: the same store, the certificate in it once', () => {
    const on = disk(pem.ca)
    on.boot()
    const first = { bundle: readFileSync(on.bundle, 'utf8'), links: on.links() }
    on.boot()
    expect({ bundle: readFileSync(on.bundle, 'utf8'), links: on.links() }).toEqual(first)
  })

  it('a restart with a different certificate: the new one is trusted, the old one no longer', () => {
    const on = disk(pem.ca)
    on.boot()
    writeFileSync(on.ca, pem.other)
    on.boot()
    expect(trusted(on, pem.other)).toEqual({ links: true, bundle: true })
    expect(trusted(on, pem.ca)).toEqual({ links: false, bundle: false })
    expect(readFileSync(on.bundle, 'utf8')).toBe(pem.publicCa + pem.other)
    expect(on.links()).toEqual({ 'cloudflare-containers-ca.pem': on.copy, [`${hashOf(pem.other)}.0`]: 'cloudflare-containers-ca.pem' })
  })

  it('with the CA but a failing trust store update: the runner does not start (no intercept only Node trusts)', () => {
    for (const step of ['install', 'openssl', 'find', 'ln', 'awk', 'chmod', 'mv']) {
      const on = disk(pem.ca)
      standIn(on, step, 'exit 1')
      expect(() => on.boot(), step).toThrow()
      expect(readFileSync(on.bundle, 'utf8'), step).toBe(pem.publicCa)
    }
  })

  it('stopped halfway through writing the bundle: the old bundle stands, and the next start on that disk is whole', () => {
    const on = disk(pem.ca)
    standIn(on, 'awk', 'echo "-----BEGIN CERTIFICATE-----"; kill -9 $PPID')
    expect(() => on.boot()).toThrow()
    expect(readFileSync(on.bundle, 'utf8')).toBe(pem.publicCa)
    rmSync(join(on.bin, 'awk'))
    on.boot()
    expect(readFileSync(on.bundle, 'utf8')).toBe(pem.publicCa + pem.ca)
    expect(trusted(on, pem.ca)).toEqual({ links: true, bundle: true })
    expect(readdirSync(on.certs)).toHaveLength(3)
  })

  it('a whole-looking file that is no certificate: the runner does not start', () => {
    const on = disk('-----BEGIN CERTIFICATE-----\nMIIBfake\n-----END CERTIFICATE-----\n')
    expect(() => on.boot()).toThrow()
    expect(readFileSync(on.bundle, 'utf8')).toBe(pem.publicCa)
  })

  it('stamps when it began and when its certificate step ended, for the root\'s GET /boot', () => {
    const d = temp()
    const out = execFileSync('/bin/sh', [SCRIPT, process.execPath, '-e', 'console.log(JSON.stringify({ at: process.env.INHOUSE_BOOT_AT_MS, ca: process.env.INHOUSE_BOOT_CA_MS }))'], {
      env: { PATH: process.env.PATH!, INHOUSE_CA_WAIT_SECONDS: '0', INHOUSE_CA_FILE: join(d, 'absent.crt'), INHOUSE_CA_TRUST_DIR: join(d, 'trust') },
      encoding: 'utf8',
    })
    const stamps = JSON.parse(out.trim().split('\n').at(-1)!) as { at?: string; ca?: string }
    // Whole seconds at least on any date(1); the image's GNU date adds the milliseconds (src/server/boot-marks.ts reads them).
    expect(stamps.at).toMatch(/^[0-9]{10}/)
    expect(stamps.ca).toMatch(/^[0-9]{10}/)
  })

  it('without the CA: logged once, no CA variable, and the command still runs', () => {
    const d = temp()
    const lines = run({ INHOUSE_CA_FILE: join(d, 'absent.crt'), INHOUSE_CA_TRUST_DIR: join(d, 'trust') })
    expect(lines).toEqual([{ type: 'intercept_ca', found: false }, { ca: null }])
  })
})
