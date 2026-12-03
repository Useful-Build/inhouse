// What S-09 adds to the runner image, checked from the repo (the container probe imports and runs each one offline).
// Ways it could fail, written first:
//  1. the vendored chart library is changed (or swapped) without its pinned hash changing with it, in the Dockerfile's
//     build check and the folder's README alike;
//  2. it isn't the reviewed Chart.js build, or it loads something from another address when an HTML file inlines it;
//  3. it ships without its licence;
//  4. a Debian package the image adds is unpinned, so a build quietly takes whatever Debian serves that day;
//  5. the PyPI wheel isn't pinned by version and hash, pip may pull a dependency of its own, or pip itself ends up in
//     the image.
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
    // The image's own install: the 10 it pinned before S-09 and the 6 S-09 adds. The pptx stage's: pip.
    expect(aptPackages).toHaveLength(10 + 6 + 1)
    const planted = aptPackagesOf('RUN apt-get update \\\n && apt-get install -y --no-install-recommends \\\n      tini=0.19.0-1+b3 \\\n      curl \\\n      netcat-openbsd \\\n && rm -rf /x\n')
    expect(planted.filter((p) => p.pin === undefined).map((p) => p.name)).toEqual(['curl', 'netcat-openbsd'])
  })

  it('every Debian package the image installs is pinned, the S-09 ones included (failure 4)', () => {
    const names = aptPackages.map((p) => p.name)
    for (const p of ['python3-matplotlib', 'python3-pandas', 'python3-numpy', 'python3-pil', 'python3-lxml', 'python3-typing-extensions', 'python3-pip']) {
      expect(names, p).toContain(p)
    }
    for (const p of aptPackages) expect(p.pin, p.name).toMatch(/^=\S+$/)
  })

  it('python-pptx comes from one hashed wheel, without its dependencies, and pip stays in its own stage (failure 5)', () => {
    const reqs = read('image/python/requirements.txt')
      .toString('utf8')
      .split('\n')
      .filter((l) => l.trim() !== '' && !l.startsWith('#'))
    expect(reqs).toEqual(['python-pptx==1.0.2 --hash=sha256:160838e0b8565a8b1f67947675886e9fea18aa5e795db7ae531606d68e785cba'])
    const pip = JOINED.split('\n').filter((l) => /\bpip install\b/.test(l))
    expect(pip).toHaveLength(1)
    for (const flag of ['--no-deps', '--require-hashes', '--only-binary=:all:', '-r /tmp/requirements.txt']) expect(pip[0], flag).toContain(flag)
    // The final stage (after the last FROM) installs no pip and takes only the site folder from the pptx stage.
    const final = DOCKERFILE.slice(DOCKERFILE.lastIndexOf('\nFROM '))
    expect(final).not.toContain('python3-pip')
    expect(final).not.toMatch(/\bpip install\b/)
    expect(final).toContain('COPY --from=pptx /usr/local/lib/python3.11/dist-packages /usr/local/lib/python3.11/dist-packages')
  })
})
