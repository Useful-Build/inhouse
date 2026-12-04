// S-02b: the diagram frame's script and its headers. Ways it could break, written first: the font's bytes are written so
// they could end the script or change what it does; the script is served somewhere other than where the frame's srcdoc
// page loads it; public/_headers serves it without revalidation (a release's new Mermaid never arrives) or with a
// Cross-Origin-Resource-Policy that stops the frame's opaque origin loading it; the old frame page's route is still
// served (round 3: the frame's pages are srcdoc, never an address).
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { DIAGRAM_FRAME_FILE, DIAGRAM_FRAME_SCRIPT_HEADERS, FONT_GLOBAL, fontBanner } from './diagram-frame.ts'
import { DIAGRAM_FRAME_SCRIPT } from '../shared/diagram-types.ts'

const headers = () => readFileSync(new URL('../public/_headers', import.meta.url), 'utf8').split('\n')

describe("the frame's script", () => {
  it('is served from /diagram-frame.js (the static file diagram-frame.js)', () => {
    expect([DIAGRAM_FRAME_SCRIPT, DIAGRAM_FRAME_FILE]).toEqual(['/diagram-frame.js', 'diagram-frame.js'])
  })

  it("starts with the font's bytes as one plain base64 string, which reads back as the same bytes", () => {
    const bytes = new Uint8Array([0, 1, 2, 250, 251, 252, 253, 254, 255, 60, 47, 115])
    const banner = fontBanner(bytes)
    expect(banner).toMatch(new RegExp(`^var ${FONT_GLOBAL}="[A-Za-z0-9+/=]*";$`))
    const read = runInNewContext(`${banner} ${FONT_GLOBAL}`) as string
    expect([...Buffer.from(read, 'base64')]).toEqual([...bytes])
  })
})

describe("the frame script's headers", () => {
  /** The lines of public/_headers' block for `path`, each as written (without its indent), or null without one. */
  const block = (path: string) => {
    const lines = headers()
    const start = lines.indexOf(path)
    if (start === -1) return null
    const out: string[] = []
    for (const line of lines.slice(start + 1)) {
      if (!/^\s/.test(line) || !line.trim()) break
      out.push(line.trim())
    }
    return out
  }

  it('public/_headers sends DIAGRAM_FRAME_SCRIPT_HEADERS with it, revalidated and with no resource policy', () => {
    expect(block(DIAGRAM_FRAME_SCRIPT)).toEqual(Object.entries(DIAGRAM_FRAME_SCRIPT_HEADERS).map(([name, value]) => `${name}: ${value}`))
    expect(DIAGRAM_FRAME_SCRIPT_HEADERS['Cache-Control']).toBe('public, max-age=0, must-revalidate')
    expect(Object.keys(DIAGRAM_FRAME_SCRIPT_HEADERS).map(k => k.toLowerCase())).not.toContain('cross-origin-resource-policy')
  })

  it('serves no frame page: the old /diagram-frame route is gone (round 3)', () => {
    expect(block('/diagram-frame')).toBeNull()
    expect(headers().join('\n')).not.toMatch(/diagram-frame\.html/)
  })
})
