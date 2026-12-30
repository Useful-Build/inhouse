# Real speech, scored as the Open ASR leaderboard does: Whisper's English normaliser on both sides, then errors over words.
# Usage: python -I real.py <raw/out.json> <2026-12-29-dictation-on-device/clips.json>. Needs jiwer and whisper-normalizer.
import json, sys
import jiwer
from whisper_normalizer.english import EnglishTextNormalizer

normal = EnglishTextNormalizer()
run = json.load(open(sys.argv[1]))
# The first two runs scored one side, and kept its rows bare.
sides = [{'side': run['sides'][-1]['label'], 'rows': run['texts']}] if 'name' in run['texts'][0] else run['texts']
rows = json.load(open(sys.argv[2]))['rows']


def wer(pairs):
    pairs = [(normal(a), normal(b)) for a, b in pairs]
    pairs = [(a, b or '<empty>') for a, b in pairs if a.strip()]
    return 100 * jiwer.wer([a for a, _ in pairs], [b for _, b in pairs])


real = [r for r in rows if r['set'] != 'ecommerce']
for side in sides:
    by = {t['name']: t.get('text', '') for t in side['rows'] if not t['whole']}
    parts = [f"{name} {wer([(r['reference'], by[r['file']]) for r in real if r['set'] == name]):.2f}%" for name in sorted({r['set'] for r in real})]
    print(f"{side['side']}: real speech {wer([(r['reference'], by[r['file']]) for r in real]):.2f}% over {len(real)} clips ({', '.join(parts)})")
