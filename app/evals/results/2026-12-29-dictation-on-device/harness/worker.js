// Runs one setup (runtime + model set) over a list of clips and posts each text and time back.
import { readTables } from '/src/features.ts'; import { readTokenizer } from '/src/tokens.ts'; import { unpack } from '/src/unpack.ts'; import { transcribe } from '/src/transcribe.ts'
const get = async u => { const r = await fetch(u); if (!r.ok) throw new Error(`${u}: ${r.status}`); return r }
const bytes = async u => new Uint8Array(await (await get(u)).arrayBuffer())
const violations = []; self.addEventListener('securitypolicyviolation', e => violations.push(`${e.violatedDirective} ${e.blockedURI}`))
onmessage = async ({ data: { gpu, threads, set, clips } }) => {
  try {
    const t0 = performance.now(); const file = gpu ? 'ort.webgpu.min.mjs' : 'ort.wasm.min.mjs'
    const ort = await import(`/ort/${file}`); ort.env.wasm.numThreads = threads; ort.env.wasm.wasmPaths = '/ort/'
    const wasm = { executionProviders: ['wasm'] }, fast = { executionProviders: [gpu ? 'webgpu' : 'wasm'] }
    const tensor = (t, d, dims) => new ort.Tensor(t, d, dims)
    const text = readTokenizer(await (await get('/model/whisperian/tokenizer.json')).json()), tables = readTables((await bytes('/model/whisperian/frontend.f32')).buffer)
    let model
    if (set === 'whisperian') {
      const files = (await (await get('/model/whisperian/config.json')).json()).onnx_bundle.files
      const load = async (n, o) => { const f = `${n}/model.onnx.data`; const data = await unpack((await get(`/model/whisperian/${f}.bsgz`)).body, files[f].bytes)
        return ort.InferenceSession.create(await bytes(`/model/whisperian/${n}/model.onnx`), { ...o, externalData: [{ path: 'model.onnx.data', data }] }) }
      model = { encoder: await load('encoder', fast), bridge: await load('cache_init', wasm), decoder: await load('decoder', wasm), tensor, tables, text }
    } else { // ryusei: one encoder graph gives the cross keys and values itself, and names differ. Wrapped to look the same.
      const enc = await ort.InferenceSession.create(await bytes('/model/ryusei/onnx/encoder_q4.onnx'), fast), dec = await ort.InferenceSession.create(await bytes('/model/ryusei/onnx/decoder_int8.onnx'), wasm)
      let cross; const kv = ['key', 'value'], L = [0, 1, 2, 3]; const want = L.flatMap(i => [`cross_k_${i}`, `cross_v_${i}`])
      const encoder = { run: async f => { cross = await enc.run({ input_features: f.input_features }, want); const S = cross.cross_k_0.dims[2]
        return { last_hidden_state: tensor('float32', new Float32Array(1), [1]), 'output.attention_mask': tensor('int32', new Int32Array(S).fill(1), [1, S]) } } }
      const bridge = { run: async () => Object.fromEntries(L.flatMap(i => kv.map(p => [`cross_attn.${i}.encoder.${p}`, cross[`cross_${p[0]}_${i}`]]))) }
      const decoder = { run: async f => { const o = await dec.run({ input_ids: f.input_ids, ...Object.fromEntries(L.flatMap(i => kv.flatMap(p => [[`cross_${p[0]}_${i}`, f[`cross_attn.${i}.encoder.${p}`]], [`past_${p[0]}_${i}`, f[`past_key_values.${i}.decoder.${p}`]]]))) })
        return { logits: o.logits, ...Object.fromEntries(L.flatMap(i => kv.map(p => [`present.${i}.decoder.${p}`, o[`present_${p[0]}_${i}`]]))) } } }
      model = { encoder, bridge, decoder, tensor, tables, text }
    }
    const audioOf = async u => Float32Array.from(new Int16Array((await bytes(u)).buffer.slice(44)), x => x / 32768)
    const adapter = gpu ? await navigator.gpu?.requestAdapter() : null
    postMessage({ ready: { loadMs: Math.round(performance.now() - t0), isolated: self.crossOriginIsolated, gpu: adapter ? `${adapter.info.vendor} ${adapter.info.architecture}` : null } })
    await transcribe(model, await audioOf(clips[0].urls[0])) // warm-up, not counted
    for (const c of clips) {
      const parts = []; for (const u of c.urls) parts.push(await audioOf(u))
      let audio = new Float32Array(parts.reduce((n, p) => n + p.length, 0)), at = 0; for (const p of parts) { audio.set(p, at); at += p.length }
      if (c.seconds) audio = audio.slice(0, c.seconds * 16000)
      const t = performance.now(); const texts = []; let error
      try { for (let i = 0; i < audio.length; i += 30 * 16000) texts.push(await transcribe(model, audio.subarray(i, i + 30 * 16000))) } catch (e) { error = String(e) }
      postMessage({ clip: { file: c.file, seconds: audio.length / 16000, ms: Math.round(performance.now() - t), text: texts.join(' '), error } })
    }
    postMessage({ done: true, violations })
  } catch (e) { postMessage({ done: true, failed: String(e?.stack ?? e), violations }) }
}
