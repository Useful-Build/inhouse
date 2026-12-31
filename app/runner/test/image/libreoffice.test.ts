// LibreOffice for deck previews (src/files/convert.ts), checked from the repo; the container probe (deck-preview) runs it.
// Ways it could fail, written first:
//  1. the tarball isn't pinned by its hash, or comes from a URL that goes away when TDF ships the next release (or one
//     so slow the merge queue's image build runs out of time);
//  2. the folder the image installs isn't the one the runner starts soffice from (every deck would get no preview);
//  3. Writer, Calc, Base or the Java bridge come along, or a JRE does;
//  4. macros or Java can be turned back on by a profile: the image's own settings aren't locked (`finalized`).
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { SOFFICE } from '../../src/files/convert.ts'

const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), 'utf8')
const DOCKERFILE = read('Dockerfile')
const JOINED = DOCKERFILE.replace(/\\\n\s*/g, ' ')
const XCD = read('image/libreoffice/inhouse.xcd')

describe('LibreOffice in the runner image', () => {
  it("is TDF's tarball pinned by sha256, from the permanent archive (failure 1)", () => {
    const get = /^RUN node \/tmp\/fetch\.mjs\s+(\S+)\s+([0-9a-f]{64})\s+\/tmp\/lo\.tgz$/m.exec(JOINED)
    expect(get?.[1]).toBe('https://github.com/Useful-Build/inhouse/releases/download/runner-libreoffice-26.8.3.1/LibreOffice_26.8.3.1_Linux_x86-64_deb.tar.gz')
    expect(get?.[2]).toBe('e7cd3538e85818ff9dd9bb65386769fde927011242aace5a144989f4000dcabf')
    // The tarball comes in no other way: nothing else in the stage downloads, and the unpack reads that one file.
    expect(JOINED).toContain('COPY runner/image/libreoffice/fetch.mjs /tmp/fetch.mjs')
    expect(JOINED).not.toMatch(/^ADD\s/m)
    expect(JOINED).toContain('tar -xzf /tmp/lo.tgz -C /tmp/lo')
  })

  it('installs into the folder the runner starts soffice from, and checks it there (failure 2)', () => {
    const folder = /^\/opt\/(libreoffice[\d.]+)\/program\/soffice$/.exec(SOFFICE)?.[1]
    expect(folder).toBe('libreoffice26.8')
    expect(JOINED).toContain(`test -x ${SOFFICE}`)
    expect(JOINED).toContain(`/opt/${folder}/share/registry/inhouse.xcd`)
  })

  it('keeps only the Impress and Draw debs, with no Writer, Calc, Base or Java, and checks for no JRE (failure 3)', () => {
    const keep = /case "\$\(basename "\$d"\)" in (.*?)\) cp/.exec(JOINED)?.[1]?.replace(/\s+/g, '').split('|') ?? []
    expect(keep.sort()).toEqual([
      'libobasis26.8-core_*', 'libobasis26.8-draw_*', 'libobasis26.8-en-us_*', 'libobasis26.8-graphicfilter_*', 'libobasis26.8-images_*',
      'libobasis26.8-impress_*', 'libobasis26.8-ooofonts_*', 'libreoffice26.8-draw_*', 'libreoffice26.8-en-us_*', 'libreoffice26.8-impress_*',
      'libreoffice26.8-ure_*', 'libreoffice26.8_*',
    ])
    expect(JOINED).toContain('test "$(ls /debs | wc -l)" -eq 12')
    expect(JOINED).toContain('! command -v java && ! test -e /usr/lib/jvm')
    expect(JOINED).not.toMatch(/\b(default-jre|openjdk-\d+-jre|libreoffice-java-common)\b/)
  })

  it('locks macros off and Java off (failure 4)', () => {
    for (const [name, value] of [['MacroSecurityLevel', '3'], ['DisableMacrosExecution', 'true'], ['BlockUntrustedRefererLinks', 'true'], ['Enable', 'false']]) {
      expect(XCD, name).toMatch(new RegExp(`<prop oor:name="${name}" oor:finalized="true"><value>${value}</value></prop>`))
    }
    expect(XCD).toContain('<node oor:name="VirtualMachine">')
  })
})
