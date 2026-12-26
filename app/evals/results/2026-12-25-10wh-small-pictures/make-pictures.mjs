// Makes the invented pictures measure.mjs reads: node make-pictures.mjs <folder>. Soft shapes with film grain, 0.1 to
// 16.5 MB (near the hunt's assumed mix). Grain compresses badly, so the small copies here are, if
// anything, larger than a real photo's. Also prints what other widths would weigh.
import { mkdirSync, writeFileSync } from 'node:fs'
import sharp from 'sharp'

const out = process.argv[2]
mkdirSync(out, { recursive: true })
sharp.concurrency(1)
let s = 7
const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
async function photo(w, h, grain) {
  const [tw, th] = [Math.round(w / 90), Math.round(h / 90)]
  const soft = Buffer.from(Array.from({ length: tw * th * 3 }, () => 40 + rnd() * 180))
  const base = await sharp(soft, { raw: { width: tw, height: th, channels: 3 } }).resize(w, h, { kernel: 'cubic', fit: 'fill' }).raw().toBuffer()
  for (let i = 0; i < base.length; i++) base[i] = Math.max(0, Math.min(255, base[i] + (rnd() - 0.5) * grain))
  return sharp(base, { raw: { width: w, height: h, channels: 3 } })
}
// Name, width, height, grain, format and JPEG quality.
const MADE = [
  ['a', 1200, 900, 14, 'jpeg', 82], ['b', 1600, 1200, 16, 'jpeg', 84], ['c', 2048, 1536, 18, 'jpeg', 87], ['d', 1024, 1024, 24, 'png'],
  ['e', 3264, 2448, 22, 'jpeg', 91], ['f', 4032, 3024, 26, 'jpeg', 93], ['g', 2800, 2100, 30, 'png'], ['h', 5400, 4050, 34, 'jpeg', 96],
]
for (const [name, w, h, grain, format, quality] of MADE) {
  const pic = await photo(w, h, grain)
  const bytes = await (format === 'png' ? pic.png() : pic.jpeg({ quality })).toBuffer()
  writeFileSync(`${out}/${name}.${format === 'png' ? 'png' : 'jpg'}`, bytes)
  const kb = {}
  for (const width of [640, 960, 1280]) kb[width] = Math.round((await sharp(bytes).resize({ width, withoutEnlargement: true }).webp({ quality: 85 }).toBuffer()).length / 1000)
  console.log(JSON.stringify({ name, px: `${w}x${h}`, MB: +(bytes.length / 1e6).toFixed(2), webpKB: kb }))
}
