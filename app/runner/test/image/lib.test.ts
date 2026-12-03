// What S-09 adds to the runner image, checked from the repo (the container probe imports and runs each one offline).
// Ways it could fail, written first:
//  1. the vendored chart library is changed (or swapped) without its pinned hash changing with it, in the Dockerfile's
//     build check and the folder's README alike;
//  2. it isn't the reviewed Chart.js build, or it loads something from another address when an HTML file inlines it;
//  3. it ships without its licence;
//  4. a Debian package the image adds is unpinned, so a build quietly takes whatever Debian serves that day;
//  5. a PyPI wheel isn't pinned by version and hash, the set changes without review, pip may pull a dependency of its
//     own or build from source, or pip itself ends up in the image;
//  6. Debian's matplotlib comes back, and with it scipy, sympy, pythran and a C/C++ compiler (+923 MB, PR #907).
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)))
const DOCKERFILE = read('Dockerfile').toString('utf8')
/** The Dockerfile with its backslash lines joined, as the shell sees each RUN. */
const JOINED = DOCKERFILE.replace(/\\\n\s*/g, ' ')
const CHART = read('image/lib/chart.umd.min.js')
const CHART_SHA256 = '87364cc2b2a76a6684929e7d6b80b18a897794db38400caff1fcf1791c6925d2'

/**
 * Every package a Dockerfile's apt-get installs name, with its pin (or none): each token after the install's options up
 * to the command's end (`&&`, `;`, `||` or the line's end), so an unpinned `curl` among them is seen as one.
 */
function aptPackagesOf(dockerfile: string): { name: string; pin: string | undefined }[] {
  return dockerfile
    .replace(/\\\n\s*/g, ' ')
    .split('\n')
    .filter((l) => l.startsWith('RUN ') && l.includes('apt-get install'))
    .flatMap((l) =>
      l
        .slice(l.indexOf('apt-get install') + 'apt-get install'.length)
        .split(/&&|;|\|\|/)[0]!
        .trim()
        .split(/\s+/)
        .filter((t) => t !== '' && !t.startsWith('-'))
        .map((t) => ({ name: t.split('=')[0]!, pin: t.includes('=') ? t.slice(t.indexOf('=')) : undefined })),
    )
}
const aptPackages = aptPackagesOf(DOCKERFILE)

describe('the chart library under /opt/inhouse/lib', () => {
  it('is the pinned file, and the Dockerfile and the README pin the same hash (failure 1)', () => {
    expect(createHash('sha256').update(CHART).digest('hex')).toBe(CHART_SHA256)
    expect(DOCKERFILE).toContain(`echo "${CHART_SHA256}  /opt/inhouse/lib/chart.umd.min.js" | sha256sum -c -`)
    expect(DOCKERFILE).toContain('COPY runner/image/lib /opt/inhouse/lib')
    expect(read('image/lib/README.md').toString('utf8')).toContain(`| \`${CHART_SHA256}\` |`)
  })

  it("is Chart.js 4.6.1's UMD build, and names no address but its two licence comments' (failure 2)", () => {
    const js = CHART.toString('utf8')
    expect(js.startsWith('/*!\n * Chart.js v4.6.1\n * https://www.chartjs.org\n')).toBe(true)
    expect(js).toContain('window.Chart=')
    expect([...new Set(js.match(/https?:\/\/[^\s"'`)]+/g))].sort()).toEqual(['https://github.com/kurkle/color#readme', 'https://www.chartjs.org'])
    for (const call of ['fetch(', 'XMLHttpRequest', 'import(', 'importScripts', 'WebSocket', 'sendBeacon', 'EventSource']) expect(js, call).not.toContain(call)
  })

  it('ships with its MIT licence, and nothing else is in the folder (failure 3)', () => {
    expect(readdirSync(fileURLToPath(new URL('../../image/lib/', import.meta.url))).sort()).toEqual(['README.md', 'chart.js-LICENSE.md', 'chart.umd.min.js'])
    expect(read('image/lib/chart.js-LICENSE.md').toString('utf8')).toMatch(/^The MIT License \(MIT\)\n\nCopyright \(c\) 2014-2024 Chart\.js Contributors/)
  })
})

describe('the Python libraries', () => {
  it('reads every package of every install, so an unpinned one among them is caught (failure 4)', () => {
    expect(JOINED.split('\n').filter((l) => l.startsWith('RUN ') && l.includes('apt-get install'))).toHaveLength(2)
    // The image's own install: the 10 it pinned before S-09, plus Pillow and lxml pinned for S-09. The wheels stage's: pip.
    expect(aptPackages).toHaveLength(10 + 2 + 1)
    const planted = aptPackagesOf('RUN apt-get update \\\n && apt-get install -y --no-install-recommends \\\n      tini=0.19.0-1+b3 \\\n      curl \\\n      netcat-openbsd \\\n && rm -rf /x\n')
    expect(planted.filter((p) => p.pin === undefined).map((p) => p.name)).toEqual(['curl', 'netcat-openbsd'])
  })

  it("every Debian package the image installs is pinned, and Debian's matplotlib chain (scipy, pythran, a compiler) is not one of them (failures 4, 6)", () => {
    const names = aptPackages.map((p) => p.name)
    for (const p of ['python3-pil', 'python3-lxml', 'python3-pip']) expect(names, p).toContain(p)
    for (const p of ['python3-matplotlib', 'python3-pandas', 'python3-numpy', 'python3-scipy', 'python3-sympy', 'python3-fonttools', 'python3-pythran', 'gcc', 'g++', 'build-essential']) {
      expect(names, p).not.toContain(p)
    }
    for (const p of aptPackages) expect(p.pin, p.name).toMatch(/^=\S+$/)
  })

  /** The wheel list (image/python/requirements.txt): each requirement line as name, version and hashes. */
  const wheels = read('image/python/requirements.txt')
    .toString('utf8')
    .split('\n')
    .filter((l) => l.trim() !== '' && !l.startsWith('#'))
    .map((l) => {
      const m = /^([a-z0-9-]+)==(\S+)((?: --hash=sha256:[0-9a-f]{64})+)$/.exec(l)
      if (!m) throw new Error(`not a pinned, hashed requirement: ${l}`)
      return { name: m[1]!, version: m[2]!, hashes: m[3]!.trim().split(' ').map((h) => h.slice('--hash=sha256:'.length)) }
    })

  it('the wheels are exactly the reviewed set, each pinned to one version and its sha256 (one per wheel: x86_64 and aarch64 for a platform wheel) (failure 5)', () => {
    expect(Object.fromEntries(wheels.map((w) => [w.name, w.version]))).toEqual({
      numpy: '2.4.6',
      pandas: '3.1.1',
      matplotlib: '3.11.2',
      contourpy: '1.3.3',
      cycler: '0.12.1',
      fonttools: '4.68.0',
      kiwisolver: '1.5.1',
      pyparsing: '3.3.3',
      'python-dateutil': '2.9.0.post0',
      six: '1.17.0',
      tzdata: '2026.6',
      packaging: '26.3',
      'python-pptx': '1.0.2',
      'typing-extensions': '4.12.2',
    })
    const PLATFORM = ['numpy', 'pandas', 'matplotlib', 'contourpy', 'kiwisolver']
    for (const w of wheels) expect(w.hashes, w.name).toHaveLength(PLATFORM.includes(w.name) ? 2 : 1)
    expect(new Set(wheels.flatMap((w) => w.hashes)).size).toBe(wheels.flatMap((w) => w.hashes).length)
    // What stays out: python-pptx's native-chart writer, and the heavy chain Debian's matplotlib brought.
    for (const out of ['xlsxwriter', 'scipy', 'sympy', 'pythran', 'pip', 'setuptools']) expect(wheels.map((w) => w.name), out).not.toContain(out)
    // python-pptx's own pin, as reviewed in the first round.
    expect(wheels.find((w) => w.name === 'python-pptx')!.hashes).toEqual(['160838e0b8565a8b1f67947675886e9fea18aa5e795db7ae531606d68e785cba'])
  })

  it('pip installs only those, without dependencies or builds, in its own stage; the image takes the site folder alone (failure 5)', () => {
    const pip = JOINED.split('\n').filter((l) => /\bpip install\b/.test(l))
    expect(pip).toHaveLength(1)
    for (const flag of ['--no-deps', '--require-hashes', '--only-binary=:all:', '-r /tmp/requirements.txt']) expect(pip[0], flag).toContain(flag)
    expect(DOCKERFILE).toContain('COPY runner/image/python/requirements.txt /tmp/requirements.txt')
    // The final stage (after the last FROM) installs no pip and takes only the site folder from the wheels stage.
    const final = DOCKERFILE.slice(DOCKERFILE.lastIndexOf('\nFROM '))
    expect(final).not.toContain('python3-pip')
    expect(final).not.toMatch(/\bpip install\b/)
    expect(final.match(/COPY --from=wheels .*/g)).toEqual(['COPY --from=wheels /usr/local/lib/python3.11/dist-packages /usr/local/lib/python3.11/dist-packages'])
  })
})
