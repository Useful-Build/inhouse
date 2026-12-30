# Bake-off harness, part 3: batch (non-streaming) models run natively on this Mac, each clip transcribed whole after the
# speaker stops, as dictation would use them. Times each clip from audio-in to text-out (the wait after "stop").
# Usage: hf_run.py <model key> <clips dir> <whisper.json> <out.json>
#   cohere-2-nano / cohere-2: CohereLabs/cohere-transcribe-2.0(-nano), transformers, Apple GPU (MPS), bf16, English, clean mode
#   parakeet-0.6b-v2: nvidia parakeet-tdt-0.6b-v2 via onnx-asr (istupakov ONNX export), CPU
import json, sys, time, resource, pathlib, soundfile as sf
key, clips, whisper_json, out = sys.argv[1:5]
rows = json.load(open(whisper_json))['rows']
t = time.monotonic()
if key.startswith('cohere'):
    import torch
    from transformers import AutoModelForSpeechSeq2Seq, AutoProcessor
    mid = {'cohere-2-nano': 'CohereLabs/cohere-transcribe-2.0-nano', 'cohere-2-nano-cpu': 'CohereLabs/cohere-transcribe-2.0-nano', 'cohere-2': 'CohereLabs/cohere-transcribe-2.0'}[key]
    # cohere-2-nano-cpu: the same model on the CPU in float32, closer to what a browser's WebAssembly build gets.
    dev, dt = ('cpu', torch.float32) if key.endswith('-cpu') else ('mps', torch.bfloat16)
    proc = AutoProcessor.from_pretrained(mid); model = AutoModelForSpeechSeq2Seq.from_pretrained(mid, dtype=dt).to(dev).eval()
    device = 'CPU, float32' if dev == 'cpu' else 'Apple GPU (MPS), bf16'
    def transcribe(a):
        inputs = proc.apply_transcription_request(a, language='en', transcript_mode='clean').to(dev, dtype=dt)
        with torch.inference_mode(): o = model.generate(**inputs)
        txt = proc.decode(o, skip_special_tokens=True, audio_chunk_index=inputs.get('audio_chunk_index'))[0]
        if dev == 'mps': torch.mps.synchronize()
        return txt
else:
    import onnx_asr
    mid = 'nemo-parakeet-tdt-0.6b-v2'; model = onnx_asr.load_model(mid); device = 'CPU, ONNX Runtime'
    def transcribe(a): return model.recognize(a, sample_rate=16000)
load_ms = round((time.monotonic() - t) * 1000)
a0, _ = sf.read(str(pathlib.Path(clips) / rows[0]['file']), dtype='float32'); transcribe(a0); transcribe(a0)
results = []
for r in rows:
    a, sr = sf.read(str(pathlib.Path(clips) / r['file']), dtype='float32')
    t0 = time.monotonic(); text = transcribe(a); ms = (time.monotonic() - t0) * 1000
    results.append({'file': r['file'], 'set': r['set'], 'arms': {'plain': {'text': text.strip(), 'stopMs': round(ms, 1), 'audioSeconds': round(len(a) / sr, 2), 'rtf': round(ms / 1000 / (len(a) / sr), 4), 'passes': []}}})
    print(key, r['file'], round(ms), 'ms', repr(text[:70]), flush=True)
rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1e6
json.dump({'model': mid, 'device': device, 'loadMs': load_ms, 'peakRssMb': round(rss), 'at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'results': results}, open(out, 'w'), indent=1)
print('done', key, len(results), 'load', load_ms, 'rss', round(rss))
