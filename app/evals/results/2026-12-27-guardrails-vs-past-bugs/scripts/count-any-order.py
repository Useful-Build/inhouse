"""How often the any-order test (#2975) goes red: it plays the test's own stories from fixed seeds and counts the ones that
fail instead of stopping at the first. All nine lists, four at a time; one CI run plays 100 stories a list.
usage: count-any-order.py <tree> <stories per list> <first seed> [lists=chats,skills] [harsh] [against=<tree>] [<patch> ...]
A tree is a throwaway checkout with app/node_modules in it. Without a patch nothing is put back and no story should fail.
Each patch (../old-bugs/2975/*, ../planted/*) is put in, counted and taken out; a list that isn't printed had none.
harsh: longer stories where half the requests fail, so what is rare in the test's own comes up far more often.
against: a second tree with another version of the test, to hold a change to it. Both play the same stories, and the last
two columns say how many fail there, and how many of those pass here."""
import json, os, subprocess, sys, tempfile
tree, draws, seed = os.path.abspath(sys.argv[1]), int(sys.argv[2]), int(sys.argv[3])
option = lambda name: next((a[len(name) + 1:] for a in sys.argv[4:] if a.startswith(name + '=')), None)
trees = [tree] + ([os.path.abspath(option('against'))] if option('against') else [])
patches = [os.path.abspath(a) for a in sys.argv[4:] if a.endswith('.patch')]
mine = f'src/agent/http/count-any-order-{os.getpid()}.test.ts'
count = """
declare const process: { env: Record<string, string> }
const { LISTS_WANTED, DRAWS, SEED, OUT, HARSH } = process.env
const fates = fc.constantFrom<Fate>('answered', 'answered', 'answered', 'fails', 'lost on the way there', 'lost on the way back')
const hardStep = fc.tuple(step, fates).map(([s, fate]) => ('fate' in s ? { ...s, fate } : s))
const hardRound = fc.record({ steps: fc.array(hardStep, { minLength: 8, maxLength: 40, size: 'max' }), newestFirst: fc.boolean() })
const hard = fc.record({ booting: oneIn(2), readsFail: oneIn(2), drops: oneIn(2), rounds: fc.array(hardRound, { minLength: 4, maxLength: 12, size: 'max' }) })
test.each(Object.entries<List>(LISTS).filter(([n]) => LISTS_WANTED!.split(',').includes(n)))('%s', async (name, list) => {
  const failed: Record<number, string> = {}
  for (let at = 0; at < Number(DRAWS); at += 500) for (const [i, s] of fc.sample(HARSH ? hard : fc.noBias(story), { numRuns: Math.min(500, Number(DRAWS) - at), seed: Number(SEED) + at / 500 }).entries()) {
    errors = []
    try { await play(list, s) } catch (e) { failed[at + i] = (e as Error).message.split('\\n')[0]! }
  }
  ;(await import('node:fs')).appendFileSync(OUT!, JSON.stringify([name, failed]) + '\\n')
}, 900_000)
"""
parts = [[n] for n in option('lists').split(',')] if option('lists') else [['memory', 'settings'], ['chats', 'tools'], ['library', 'members'], ['notifications', 'routines', 'skills']]

def tally():
    """For each tree, each list's failed stories: their number and the first line of why."""
    with tempfile.TemporaryDirectory() as folder:
        outs = [f'{folder}/{i}' for i in range(len(trees))]
        runs = [(p, subprocess.Popen([os.path.expanduser('~/.agents/tools/light-lock.sh'), 'npx', 'vitest', 'run', '--project', 'node', mine],
            cwd=f'{t}/app', stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            env={**os.environ, 'LISTS_WANTED': ','.join(p), 'DRAWS': str(draws), 'SEED': str(seed), 'OUT': out, 'HARSH': '1' if 'harsh' in sys.argv[4:] else ''})) for t, out in zip(trees, outs) for p in parts]
        for p, r in runs:
            if r.wait() != 0: sys.exit(f'did not finish: {p}')
        return [dict(json.loads(l) for l in open(out)) for out in outs]

print('put back', 'list', 'first seed', 'stories', 'failed', 'most often', *(['failed against', 'of those, pass here'] if len(trees) > 1 else []), sep='\t')
for t in trees:
    test = open(f'{t}/app/src/agent/http/answers-in-any-order.property.test.ts').read()
    ends = [test.find(s) for s in ('const PASSES', '/** Stories that found a fault', "describe('whatever order")]
    open(f'{t}/app/{mine}', 'w').write(test[:min(i for i in ends if i >= 0)] + count)
try:
    for patch in patches or [None]:
        done = []
        try:
            if patch:
                for t in trees: subprocess.run(['git', '-C', t, 'apply', patch], check=True); done.append(t)
            here, *there = tally()
        finally:
            for t in done: subprocess.run(['git', '-C', t, 'apply', '-R', patch], check=True)
        for name in sorted(here):
            why = [*here[name].values()]
            other = [[len(o[name]), len(o[name].keys() - here[name].keys())] for o in there]
            if why or not patch or any(n for n, _ in other):
                print(os.path.basename(patch)[:-6] if patch else 'nothing', name, seed, draws, len(why), max(why, key=why.count, default=''), *sum(other, []), sep='\t', flush=True)
finally:
    for t in trees: os.remove(f'{t}/app/{mine}')
