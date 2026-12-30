# Pull a fixed random sample of real English speech clips (3-20 s) from the Open ASR Leaderboard's test sets via the HF datasets-server API.
# Rows come in pages of 50 from random offsets; eligible rows in a page are shuffled with a fixed seed.
import json, random, sys, urllib.request, urllib.error, pathlib, time
OUT = pathlib.Path(sys.argv[1]); OUT.mkdir(parents=True, exist_ok=True)
D = 'hf-audio/open-asr-leaderboard'
SETS = ['earnings22', 'voxpopuli', 'ami']  # tedlium's rows endpoint answers 501
PER = 40
rng = random.Random(20261229)
def get(url):
    for i in range(8):
        try:
            with urllib.request.urlopen(url, timeout=60) as r: return r.read()
        except urllib.error.HTTPError as e:
            if i == 7 or e.code not in (429, 500, 502, 503): raise
            time.sleep(5 * (i + 1))
manifest = []
for cfg in SETS:
    info = json.loads(get(f'https://datasets-server.huggingface.co/info?dataset={D}&config={cfg}'))
    n = info['dataset_info']['splits']['test']['num_examples']
    picked = 0
    while picked < PER:
        off = rng.randrange(max(1, n - 50))
        rows = json.loads(get(f'https://datasets-server.huggingface.co/rows?dataset={D}&config={cfg}&split=test&offset={off}&length=50'))['rows']
        ok = [r for r in rows if 3 <= r['row']['audio_length_s'] <= 20 and r['row']['text'].strip()]
        rng.shuffle(ok)
        for r in ok[:8]:
            if picked >= PER: break
            row = r['row']; idx = r['row_idx']; name = f'{cfg}-{idx}.wav'
            if (OUT / name).exists(): continue
            (OUT / name).write_bytes(get(row['audio'][0]['src'])); time.sleep(0.3)
            manifest.append({'file': name, 'set': cfg, 'row': idx, 'id': row['id'], 'seconds': row['audio_length_s'], 'reference': row['text']})
            picked += 1
        time.sleep(1)
    print(cfg, n, 'picked', picked, flush=True)
(OUT / 'manifest.json').write_text(json.dumps(manifest, indent=1))
