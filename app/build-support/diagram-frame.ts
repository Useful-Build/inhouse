// The diagram frame's script (S-02b): Mermaid and the frame's own code (src/diagram-frame/main.ts) as one classic script,
// with the app's Geist font in it as bytes (the frame makes it a FontFace from them: no font fetch, which the app's
// inherited `font-src 'self'` would not allow from data: anyway). Served at DIAGRAM_FRAME_SCRIPT (`/diagram-frame.js`).
// There is no frame page to serve (round 3): the app writes the frame's document itself, as a `srcdoc`, so no navigation
// of the frame can be to an address the app's frame policy allows (src/screens/chat/markdown/diagram-frame.ts). Both the
// demo and the product build emit the script (vite.config.ts), and the dev server builds it on the first request.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { rolldown } from 'rolldown'
import type { Plugin } from 'vite'
import { DIAGRAM_FRAME_SCRIPT } from '../shared/diagram-types.ts'

const ENTRY = fileURLToPath(new URL('../src/diagram-frame/main.ts', import.meta.url))
const GEIST = fileURLToPath(new URL('../public/fonts/geist-variable.woff2', import.meta.url))
/** The file in the client output, served at DIAGRAM_FRAME_SCRIPT. */
export const DIAGRAM_FRAME_FILE = DIAGRAM_FRAME_SCRIPT.slice(1)
/** The global the script's first line sets to Geist's bytes (base64), for src/diagram-frame/main.ts. */
export const FONT_GLOBAL = '__INHOUSE_DIAGRAM_FONT__'

/**
 * The headers the script is served with (public/_headers' DIAGRAM_FRAME_SCRIPT block, which a unit test pins to this):
 * revalidated on each load, so a release's new Mermaid reaches the next page load. No Cross-Origin-Resource-Policy: the
 * frame's origin is opaque, so to it this is a cross-origin script.
 */
export const DIAGRAM_FRAME_SCRIPT_HEADERS: Readonly<Record<string, string>> = {
  'Cache-Control': 'public, max-age=0, must-revalidate',
}

/** The script's first line: Geist's bytes, as base64 (letters, digits, `+`, `/` and `=`: nothing that needs escaping). */
export const fontBanner = (font: Uint8Array) => `var ${FONT_GLOBAL}=${JSON.stringify(Buffer.from(font).toString('base64'))};`

/** src/diagram-frame/main.ts with Mermaid, as one classic script (no chunks: the frame can fetch nothing else). */
export async function buildFrameScript(font: Uint8Array = readFileSync(GEIST)): Promise<string> {
  const bundle = await rolldown({
    input: ENTRY,
    platform: 'browser',
    transform: { define: { 'process.env.NODE_ENV': '"production"' } },
  })
  try {
    const { output } = await bundle.generate({ format: 'iife', codeSplitting: false, minify: true, banner: fontBanner(font) })
    if (output.length !== 1 || output[0].type !== 'chunk') throw new Error(`diagram frame: expected one script, got ${output.length} files`)
    return output[0].code
  } finally {
    await bundle.close()
  }
}

/** Emits the script in every build (demo and product), and serves it from the dev server with its headers. */
export function diagramFrame(): Plugin[] {
  const emit: Plugin = {
    name: 'inhouse:diagram-frame:emit',
    apply: 'build',
    applyToEnvironment: env => env.name === 'client',
    async generateBundle() {
      this.emitFile({ type: 'asset', fileName: DIAGRAM_FRAME_FILE, source: await buildFrameScript() })
    },
  }
  let script: Promise<string> | undefined
  const serve: Plugin = {
    name: 'inhouse:diagram-frame:serve',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (new URL(req.url ?? '/', 'http://localhost').pathname !== DIAGRAM_FRAME_SCRIPT) return next()
        // Built once per dev server (restart it to pick up a change to the frame's script).
        ;(script ??= buildFrameScript()).then(code => {
          for (const [name, value] of Object.entries(DIAGRAM_FRAME_SCRIPT_HEADERS)) res.setHeader(name, value)
          res.setHeader('Content-Type', 'text/javascript; charset=utf-8')
          res.end(code)
        }, err => { script = undefined; next(err) })
      })
    },
  }
  return [emit, serve]
}
