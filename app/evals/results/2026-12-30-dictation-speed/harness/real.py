# Real speech, scored as the Open ASR leaderboard does: Whisper's English normaliser on both sides, then errors over words.
# Usage: python -I real.py <raw/out.json> <2026-12-29-dictation-on-device/clips.json>. Needs jiwer and whisper-normalizer.
import collections, json, sys
import jiwer
from whisper_normalizer.english import EnglishTextNormalizer

normal = EnglishTextNormalizer()
texts = json.load(open(sys.argv[1]))['texts']
rows = json.load(open(sys.argv[2]))['rows']
said = {r['file']: r['reference'] for r in rows}


def wer(pairs):
    pairs = [(normal(a), normal(b)) for a, b in pairs]
    pairs = [(a, b or '<empty>') for a, b in pairs if a.strip()]
    return 100 * jiwer.wer([a for a, _ in pairs], [b for _, b in pairs])


by = {t['name']: t.get('text', '') for t in texts if not t['whole']}
real = [r for r in rows if r['set'] != 'ecommerce']
print(f"real speech: {wer([(r['reference'], by[r['file']]) for r in real]):.2f}% over {len(real)} clips")
for name in sorted({r['set'] for r in real}):
    print(f"  {name}: {wer([(r['reference'], by[r['file']]) for r in real if r['set'] == name]):.2f}%")
