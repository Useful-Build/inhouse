// One clip through the app's own engine code on onnxruntime-web's WASM build, one thread, in plain Node.
import { readFileSync, createReadStream } from 'node:fs'
import { Readable } from 'node:stream'
const [ORT, MODEL, CLIP] = process.argv.slice(2)
const SRC = new URL('../../app/src/dictation/', import.meta.url)
const { readTables } = await import(new URL('features.ts', SRC)); const { readTokenizer } = await import(new URL('tokens.ts', SRC))
const { unpack } = await import(new URL('unpack.ts', SRC)); const { transcribe } = await import(new URL('transcribe.ts', SRC))
const ort = await import(`${ORT}/ort.wasm.min.mjs`)
ort.env.wasm.numThreads = 1; ort.env.wasm.wasmPaths = { mjs: `file://${ORT}/ort-wasm-simd-threaded.mjs` }; ort.env.wasm.wasmBinary = readFileSync(`${ORT}/ort-wasm-simd-threaded.wasm`)
const t0 = performance.now(); const files = JSON.parse(readFileSync(`${MODEL}/config.json`)).onnx_bundle.files
const load = async n => { const f = `${n}/model.onnx.data`; const data = await unpack(Readable.toWeb(createReadStream(`${MODEL}/${f}.bsgz`)), files[f].bytes)
  return ort.InferenceSession.create(readFileSync(`${MODEL}/${n}/model.onnx`), { executionProviders: ['wasm'], externalData: [{ path: 'model.onnx.data', data }] }) }
const frontend = readFileSync(`${MODEL}/frontend.f32`)
const model = { encoder: await load('encoder'), bridge: await load('cache_init'), decoder: await load('decoder'), tensor: (t, d, dims) => new ort.Tensor(t, d, dims),
  tables: readTables(frontend.buffer.slice(frontend.byteOffset, frontend.byteOffset + frontend.byteLength)), text: readTokenizer(JSON.parse(readFileSync(`${MODEL}/tokenizer.json`))) }
console.log('load ms', Math.round(performance.now() - t0))
const wav = readFileSync(CLIP); const pcm = new Int16Array(wav.buffer.slice(wav.byteOffset + 44)); const audio = Float32Array.from(pcm, x => x / 32768)
for (let i = 0; i < 2; i++) { const t = performance.now(); const text = await transcribe(model, audio); console.log((audio.length / 16000).toFixed(1) + ' s audio,', Math.round(performance.now() - t), 'ms:', text) }
console.log('peak MB', Math.round(process.resourceUsage().maxRSS / 1024)); process.exit(0)
