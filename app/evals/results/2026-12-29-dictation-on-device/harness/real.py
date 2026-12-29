import json,sys,jiwer
from whisper_normalizer.english import EnglishTextNormalizer
N=EnglishTextNormalizer();W={r['file']:r for r in json.load(open(sys.argv[2]))['rows']}
nat={r['file']:r['arms']['plain']['text'] for r in json.load(open(sys.argv[3]))['results']}
def w(get,fs):
    p=[(N(W[f]['reference']),N(get[f])) for f in fs];p=[(a,b or '<empty>') for a,b in p if a.strip()];return jiwer.wer([a for a,b in p],[b for a,b in p])*100
for name,r in json.load(open(sys.argv[1])).items():
    c={x['file']:x['text'] for x in r['clips'] if x['file'].startswith('real/')}
    if not c: continue
    ms=sorted(x['ms'] for x in r['clips'] if x['file'] in c)
    print(name,'real WER %.1f native %.1f n %d'%(w(c,c),w(nat,c),len(c)),'lowercase start',sum(t[:1].islower() for t in c.values()),'native',sum(nat[f][:1].islower() for f in c),'p50',ms[len(ms)//2],'p95',ms[int(.95*(len(ms)-1))])
    print('   924:',c.get('real/route-earnings22-924.wav'))
