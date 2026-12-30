// Local static server for the browser bench: cross-origin isolated (COOP/COEP) so the threaded WASM build gets
// SharedArrayBuffer, serving the package, the model files and the clips, and taking the results by POST.
import http from 'node:http'; import { createReadStream, statSync, writeFileSync } from 'node:fs'; import { join, extname, normalize } from 'node:path'
const [ROOT, OUT, PORT] = process.argv.slice(2)
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json', '.wav': 'audio/wav' }
const MOUNTS = { '/pkg/': join(ROOT, 'web/pkg/package/dist'), '/models/': join(ROOT, 'models'), '/clips/': join(ROOT, 'clips'), '/out/': join(ROOT, 'out'), '/': join(ROOT, 'web') }
http.createServer((req, res) => {
  const h = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin', 'Cache-Control': 'no-store' }
  if (req.method === 'POST' && req.url === '/result') { let b = ''; req.on('data', d => b += d); req.on('end', () => { writeFileSync(OUT, b); res.writeHead(200, h).end('ok') }); return }
  const url = decodeURIComponent(req.url.split('?')[0]); const [m, dir] = Object.entries(MOUNTS).find(([p]) => url.startsWith(p))
  const file = normalize(join(dir, url.slice(m.length) || 'bench.html')); if (!file.startsWith(dir)) { res.writeHead(403).end(); return }
  try { const st = statSync(file); res.writeHead(200, { ...h, 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Content-Length': st.size }); createReadStream(file).pipe(res) }
  catch { res.writeHead(404, h).end() }
}).listen(Number(PORT), '127.0.0.1')
