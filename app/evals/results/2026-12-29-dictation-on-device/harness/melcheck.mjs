import { readFileSync } from 'node:fs'
const { readTables, logMel } = await import('../../app/src/dictation/features.ts')
const ab = f => { const b = readFileSync(f); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) }
const audio = Float32Array.from(new Int16Array(ab(process.argv[2]).slice(44)), x => x / 32768)
const t = performance.now(); const { data, frames } = logMel(audio, readTables(ab(process.argv[3])), ...(process.argv[4] ? [0] : [])); const ms = performance.now() - t
const ref = new Float32Array(ab('ref.f32')); let max = 0, sum = 0
for (let i = 0; i < data.length; i++) { const d = Math.abs(data[i] - ref[i]); max = Math.max(max, d); sum += d }
console.log({ frames, ref: ref.length / 128, max, mean: sum / data.length, ms })
const byM = Array(128).fill(0), byF = Array(frames).fill(0)
for (let f = 0; f < frames; f++) for (let m = 0; m < 128; m++) { const d = Math.abs(data[f*128+m] - ref[f*128+m]); byM[m] += d / frames; byF[f] += d / 128 }
console.log('by mel', byM.map(x => x.toFixed(2)).join(' ')); console.log('worst frames', byF.map((x, i) => [i, x]).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([i, x]) => `${i}:${x.toFixed(2)}`).join(' '))
let zeros = 0; for (const x of audio) if (x === 0) zeros++; console.log('zero samples', zeros, 'of', audio.length)
