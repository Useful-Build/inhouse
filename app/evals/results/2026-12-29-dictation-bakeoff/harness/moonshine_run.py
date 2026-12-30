# Bake-off harness, part 2: one Moonshine v2 streaming model (official moonshine-voice runtime, C++ and ONNX Runtime on CPU)
# over every clip, streamed in 100 ms chunks the way a browser audio worklet would deliver them.
# Per clip it records each streaming pass (the audio time it covered, its compute time and the text so far), the final
# pass after the end of audio (the time from "stop" to the final text), and the total compute against the audio length.
# Arms on the e-commerce set: plain, keyterms (the set's product names), keyterms+spelling (the spelling fusion model).
# Real speech: plain only. Usage: moonshine_run.py <tiny|small|medium> <clips dir> <whisper.json> <keyterms.json> <out.json>
import json, sys, time, resource, pathlib, soundfile as sf
import moonshine_voice as mv
from moonshine_voice import ModelArch, Transcriber
from moonshine_voice.transcriber import MOONSHINE_FLAG_SPELLING_MODE
size, clips, whisper_json, keyterms_json, out = sys.argv[1:6]
# Optional 6th argument: seconds of silence put before each clip, the way a person presses the mic and then speaks
# (the test sets' clips start on the first word). With it, the spelling arm is skipped.
PAD = float(sys.argv[6]) if len(sys.argv) > 6 else 0.0
import numpy as np
arch = {'tiny': ModelArch.TINY_STREAMING, 'small': ModelArch.SMALL_STREAMING, 'medium': ModelArch.MEDIUM_STREAMING}[size]
cache = pathlib.Path(__file__).resolve().parent.parent / 'models'
CHUNK, UPDATE = 0.1, 0.25
t = time.monotonic(); path, arch = mv.get_model_for_language('en', arch, cache_root=cache); spelling = mv.get_spelling_model_path('en')
tr = Transcriber(model_path=path, model_arch=arch, update_interval=UPDATE, spelling_model_path=spelling)
load_ms = round((time.monotonic() - t) * 1000)
keyterms = json.load(open(keyterms_json))
rows = json.load(open(whisper_json))['rows']

def run(audio, sr, flags):
    st = tr.create_stream(update_interval=UPDATE, transcribe_flags=flags); passes = []
    orig = st.update_transcription
    def timed(f=0):
        t0 = time.monotonic(); res = orig(f); ms = (time.monotonic() - t0) * 1000
        passes.append({'at': round(st._stream_time, 2), 'ms': round(ms, 1), 'text': ' '.join(l.text for l in res.lines).strip()})
        return res
    st.update_transcription = timed
    st.start(); n = int(CHUNK * sr); c0 = time.monotonic()
    for i in range(0, len(audio), n): st.add_audio(audio[i:i + n].tolist(), sr)
    t0 = time.monotonic(); final = st.stop(); stop_ms = (time.monotonic() - t0) * 1000
    compute_ms = (time.monotonic() - c0) * 1000; st.close()
    text = ' '.join(l.text for l in final.lines).strip() if final else ''
    secs = len(audio) / sr
    return {'text': text, 'stopMs': round(stop_ms, 1), 'computeMs': round(compute_ms, 1), 'rtf': round(compute_ms / 1000 / secs, 4), 'audioSeconds': round(secs, 2), 'passes': passes}

# Warm the model once (first-run allocations), untimed.
a, sr = sf.read(str(pathlib.Path(clips) / rows[0]['file']), dtype='float32'); run(a, sr, 0)
results = []
for r in rows:
    a, sr = sf.read(str(pathlib.Path(clips) / r['file']), dtype='float32')
    if PAD: a = np.concatenate([np.zeros(int(PAD * sr), dtype='float32'), a])
    arms = {}
    if r['set'] == 'ecommerce':
        tr.set_keyterms(None); arms['plain'] = run(a, sr, 0)
        tr.set_keyterms(keyterms); arms['keyterms'] = run(a, sr, 0)
        if not PAD: arms['keyterms+spelling'] = run(a, sr, MOONSHINE_FLAG_SPELLING_MODE)
        tr.set_keyterms(None)
    else:
        arms['plain'] = run(a, sr, 0)
    results.append({'file': r['file'], 'set': r['set'], 'arms': arms})
    print(size, r['file'], arms['plain']['stopMs'], 'ms', repr(arms['plain']['text'][:70]), flush=True)
rss_mb = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1e6  # bytes on macOS
files = [f for f in pathlib.Path(path).rglob('*') if f.is_file()]
json.dump({'model': f'moonshine-{size}-streaming-en', 'path': str(pathlib.Path(path).relative_to(cache)), 'bytes': sum(f.stat().st_size for f in files),
           'loadMs': load_ms, 'peakRssMb': round(rss_mb), 'chunkSeconds': CHUNK, 'updateInterval': UPDATE, 'leadingSilence': PAD, 'runtime': f'moonshine-voice {getattr(mv, "__version__", "0.1.6")}, CPU',
           'at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'results': results}, open(out, 'w'), indent=1)
print('done', size, len(results), 'load', load_ms, 'ms rss', round(rss_mb), 'MB')
