# Real-speech WER (Open ASR Leaderboard practice: Whisper's English normalizer on both sides, corpus WER via jiwer) and the
# speed numbers for every system. Usage: score_real.py <out dir>
import json, sys, pathlib, statistics as st
import jiwer
from whisper_normalizer.english import EnglishTextNormalizer
N = EnglishTextNormalizer(); out = pathlib.Path(sys.argv[1])
W = json.load(open(out / 'whisper.json')); rows = W['rows']
def pct(xs, q): xs = sorted(xs); return xs[min(len(xs) - 1, int(round(q * (len(xs) - 1))))] if xs else None
def corpus_wer(pairs):
    refs = [N(r) for r, h in pairs]; hyps = [N(h) for r, h in pairs]
    keep = [(r, h) for r, h in zip(refs, hyps) if r.strip()]
    return jiwer.wer([r for r, h in keep], [h if h.strip() else '<empty>' for r, h in keep])
real = [r for r in rows if r['set'] != 'ecommerce']; sets = sorted({r['set'] for r in real})
systems = {'whisper-turbo': {r['file']: r['whisper']['route'].get('text', '') for r in real}}
speed = {'whisper-turbo': {'stopMs': [r['whisper'][a]['ms'] for r in rows for a in r['whisper'] if a == 'route' and 'ms' in r['whisper'][a]]}}
def load_moon(tag, size, M):
    name = f'{tag}moonshine-{size}' if size.split('-')[0] in ('tiny', 'small', 'medium') else size
    by = {x['file']: x for x in M['results']}
    systems[name] = {r['file']: by[r['file']]['arms']['plain']['text'] for r in real}
    plains = [by[r['file']]['arms']['plain'] for r in rows]
    first = []
    for p in plains:
        hit = next((x for x in p['passes'] if x['text']), None)
        if hit: first.append(hit['at'])
    speed[name] = {'stopMs': [p['stopMs'] for p in plains], 'passMs': [x['ms'] for p in plains for x in p['passes']],
        'rtf': [p['rtf'] for p in plains], 'firstTextAt': first, 'loadMs': M.get('loadMs'), 'peakRssMb': M.get('peakRssMb'), 'bytes': M.get('bytes')}
for size in ['tiny', 'small', 'medium']:
    for suffix in ['', '-pad']:
        f = out / f'moonshine-{size}{suffix}.json'
        if f.exists(): load_moon('', size + suffix, json.load(open(f)))
for key in ['parakeet-0.6b-v2', 'cohere-2-nano', 'cohere-2-nano-cpu', 'cohere-2']:
    f = out / f'hf-{key}.json'
    if f.exists(): load_moon('', key, json.load(open(f)))
if (out / 'browser.json').exists():
    B = json.load(open(out / 'browser.json'))
    for size, M in B['models'].items(): load_moon('browser-', size, M)
res = {}
for sysname, texts in systems.items():
    by_set = {s: corpus_wer([(r['reference'], texts[r['file']]) for r in real if r['set'] == s]) for s in sets}
    allw = corpus_wer([(r['reference'], texts[r['file']]) for r in real])
    res[sysname] = {'realWer': {**by_set, 'all': allw}}
for sysname, sp in speed.items():
    d = res.setdefault(sysname, {})
    d['speed'] = {k: ({'p50': pct(v, .5), 'p95': pct(v, .95), 'mean': round(st.mean(v), 4) if v else None, 'n': len(v)} if isinstance(v, list) else v) for k, v in sp.items()}
for k, v in res.items():
    rw = v.get('realWer', {}); s = v.get('speed', {})
    print(f"{k:28} realWER " + ' '.join(f"{a}={b*100:.1f}%" for a, b in rw.items()) + f"  stop p50={s.get('stopMs',{}).get('p50')} p95={s.get('stopMs',{}).get('p95')}  pass p95={s.get('passMs',{}).get('p95') if 'passMs' in s else '-'}  rtf={s.get('rtf',{}).get('mean') if 'rtf' in s else '-'}")
json.dump(res, open(out / 'real-and-speed.json', 'w'), indent=1)
