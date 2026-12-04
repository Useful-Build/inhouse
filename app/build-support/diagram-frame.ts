// The diagram frame's page (S-02b): one self-contained HTML document, served at /diagram-frame, that holds Mermaid and the
// frame's own script (src/diagram-frame/main.ts) as one inline script, and the app's Geist font as a data: font. It loads
// nothing: its first tag is the same no-network stamp an HTML file gets (shared/files/safe-markup.ts HTML_STAMP: the CSP,
// DNS prefetch off, WebRTC taken away), and public/_headers serves it with that CSP plus `sandbox allow-scripts` and
// `frame-ancestors 'self'` (DIAGRAM_FRAME_HEADERS, which build-support/diagram-frame.test.ts pins against the file).
// Both the demo and the product build emit it (vite.config.ts), and the dev server builds it on the first request.
import { readFileSync } from 'node:fs'
import { Script } from 'node:vm'
import { fileURLToPath } from 'node:url'
import { rolldown } from 'rolldown'
import type { Plugin } from 'vite'
import { HTML_FILE_CSP, HTML_STAMP } from '../shared/files/safe-markup.ts'
import { DIAGRAM_FRAME_URL } from '../shared/diagram-types.ts'

const ENTRY = fileURLToPath(new URL('../src/diagram-frame/main.ts', import.meta.url))
const GEIST = fileURLToPath(new URL('../public/fonts/geist-variable.woff2', import.meta.url))
/** The file in the client output; static assets serve `/diagram-frame.html` at DIAGRAM_FRAME_URL (`/diagram-frame`). */
export const DIAGRAM_FRAME_FILE = `${DIAGRAM_FRAME_URL.slice(1)}.html`

/**
 * The headers the page is served with (public/_headers' DIAGRAM_FRAME_URL block replaces the site's CSP with this one).
 * The HTML file policy (no network: inline script and style, data: fonts and images, nothing else), plus what only a
 * header can carry: framed only by the app, and sandboxed even when opened on its own. Revalidated on each load (it has
 * no hash in its name), so a release's new Mermaid reaches the next page load.
 */
export const DIAGRAM_FRAME_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy': `${HTML_FILE_CSP}; frame-ancestors 'self'; sandbox allow-scripts`,
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-DNS-Prefetch-Control': 'off',
  'Cache-Control': 'public, max-age=0, must-revalidate',
}

/**
 * `code` as an inline script. The HTML parser ends a script at `</script` and reads `<!--` then `<script` inside one as a
 * nested script, so every `<` that starts one of those becomes `\x3C`, which reads as `<` inside a JS string, template or
 * regular expression and is inert in a comment. Anywhere else it would be a syntax error, so the result is compiled (not
 * run) to prove it still parses: a bundle the escape broke fails the build instead of the page.
 */
export function inlineScript(code: string): string {
  const safe = code.replace(/<(?=\/script|!--|script)/gi, '\\x3C')
  new Script(safe, { filename: 'diagram-frame.js' })
  return `<script>${safe}</script>`
}

/** The page around the bundled script, with the font as data (the CSP allows `data:` fonts and nothing else). */
export function framePage(code: string, font: Uint8Array): string {
  const css = '@font-face{font-family:"Geist";src:url(data:font/woff2;base64,' + Buffer.from(font).toString('base64') + ') format("woff2");font-weight:100 900}' +
    // As index.css: SVG text shows `-->` as typed. Mermaid measures some labels in a throwaway <svg> on <body>.
    'html,body{margin:0}svg text{font-variant-ligatures:none}'
  return `<!DOCTYPE html>${HTML_STAMP}<meta charset="utf-8"><title>Diagram</title><style>${css}</style>${inlineScript(code)}`
}

/** src/diagram-frame/main.ts with Mermaid, as one classic script (no chunks: the frame can't fetch any). */
export async function bundleFrameScript(): Promise<string> {
  const bundle = await rolldown({
    input: ENTRY,
    platform: 'browser',
    transform: { define: { 'process.env.NODE_ENV': '"production"' } },
  })
  try {
    const { output } = await bundle.generate({ format: 'iife', codeSplitting: false, minify: true })
    if (output.length !== 1 || output[0].type !== 'chunk') throw new Error(`diagram frame: expected one script, got ${output.length} files`)
    return output[0].code
  } finally {
    await bundle.close()
  }
}

export const buildFramePage = async () => framePage(await bundleFrameScript(), readFileSync(GEIST))

/** Emits the page in every build (demo and product), and serves it from the dev server with its headers. */
export function diagramFrame(): Plugin[] {
  const emit: Plugin = {
    name: 'inhouse:diagram-frame:emit',
    apply: 'build',
    applyToEnvironment: env => env.name === 'client',
    async generateBundle() {
      this.emitFile({ type: 'asset', fileName: DIAGRAM_FRAME_FILE, source: await buildFramePage() })
    },
  }
  let page: Promise<string> | undefined
  const serve: Plugin = {
    name: 'inhouse:diagram-frame:serve',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = new URL(req.url ?? '/', 'http://localhost').pathname
        if (path !== DIAGRAM_FRAME_URL && path !== `/${DIAGRAM_FRAME_FILE}`) return next()
        // Built once per dev server (restart it to pick up a change to the frame's script).
        ;(page ??= buildFramePage()).then(html => {
          for (const [name, value] of Object.entries(DIAGRAM_FRAME_HEADERS)) res.setHeader(name, value)
          res.setHeader('Content-Type', 'text/html; charset=utf-8')
          res.end(html)
        }, err => { page = undefined; next(err) })
      })
    },
  }
  return [emit, serve]
}
