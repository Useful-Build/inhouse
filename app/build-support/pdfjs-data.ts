// PDF.js's character maps and standard fonts (shared/files/pdfjs-data.ts), from the installed pdfjs-dist so they always
// match its worker: emitted into the client output in every build, and served by the dev server.
import { createReadStream, existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve, sep } from 'node:path'
import type { Plugin } from 'vite'
import { PDFJS_DATA_DIRS } from '../shared/files/pdfjs-data.ts'

const pdfjsRoot = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))
const sources = Object.entries(PDFJS_DATA_DIRS).map(([dir, url]) => ({ from: join(pdfjsRoot, dir), url }))

export function pdfjsData(): Plugin[] {
  const emit: Plugin = {
    name: 'inhouse:pdfjs-data:emit',
    apply: 'build',
    applyToEnvironment: env => env.name === 'client',
    generateBundle() {
      for (const { from, url } of sources) {
        const files = readdirSync(from).filter(f => statSync(join(from, f)).isFile())
        if (files.length === 0) throw new Error(`pdfjs-data: ${from} is empty`)
        for (const f of files) this.emitFile({ type: 'asset', fileName: `${url.slice(1)}${f}`, source: readFileSync(join(from, f)) })
      }
    },
  }
  const serve: Plugin = {
    name: 'inhouse:pdfjs-data:serve',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') return next()
        const path = new URL(req.url ?? '/', 'http://localhost').pathname
        const src = sources.find(s => path.startsWith(s.url))
        if (!src) return next()
        const file = resolve(src.from, path.slice(src.url.length))
        if (!file.startsWith(src.from + sep) || !existsSync(file) || !statSync(file).isFile()) return next()
        res.setHeader('Content-Type', 'application/octet-stream')
        res.setHeader('Content-Length', statSync(file).size)
        if (req.method === 'HEAD') return res.end()
        createReadStream(file).pipe(res)
      })
    },
  }
  return [emit, serve]
}
