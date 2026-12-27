"""How often the any-order test (#2975) goes red: it plays the test's own stories from fixed seeds and counts the ones that
fail instead of stopping at the first. All nine lists, four at a time; one CI run plays 100 stories a list.
usage: count-any-order.py <tree> <stories per list> <first seed> [lists=chats,skills] [<patch> ...]
The tree is a throwaway checkout with app/node_modules in it. Without a patch nothing is put back and no story should
fail. Each patch (../old-bugs/2975/*, ../planted/*) is put in, counted and taken out; a list that isn't printed had none.
To compare two versions of the test, give each its own tree and both the same seed."""
import json, os, subprocess, sys, tempfile
tree, draws, seed = os.path.abspath(sys.argv[1]), int(sys.argv[2]), int(sys.argv[3])
only = next((a[6:].split(',') for a in sys.argv[4:] if a.startswith('lists=')), None)
patches = [os.path.abspath(a) for a in sys.argv[4:] if not a.startswith('lists=')]
here = f'{tree}/app/src/agent/http'
mine = f'{here}/count-any-order.test.ts'
test = open(f'{here}/answers-in-any-order.property.test.ts').read()
play = test[:min(i for i in (test.find('/** Stories that found a fault'), test.find("describe('whatever order")) if i >= 0)]
count = """
declare const process: { env: Record<string, string> }
const { LISTS_WANTED, DRAWS, SEED, OUT } = process.env
test.each(Object.entries<List>(LISTS).filter(([n]) => LISTS_WANTED!.split(',').includes(n)))('%s', async (name, list) => {
  const says: Record<string, number> = {}
  for (let batch = 0; batch * 500 < Number(DRAWS); batch++) for (const s of fc.sample(fc.noBias(story), { numRuns: 500, seed: Number(SEED) + batch })) {
    errors = []
    try { await play(list, s) } catch (e) { const why = (e as Error).message.split('\\n')[0]!; says[why] = (says[why] ?? 0) + 1 }
  }
  ;(await import('node:fs')).appendFileSync(OUT!, JSON.stringify({ name, says }) + '\\n')
}, 900_000)
"""
parts = [['memory', 'settings'], ['chats', 'tools'], ['library', 'members'], ['notifications', 'routines', 'skills']]
if only: parts = [[n] for n in only]

def tally(out):
    runs = [subprocess.Popen([os.path.expanduser('~/.agents/tools/light-lock.sh'), 'npx', 'vitest', 'run', '--project', 'node', os.path.relpath(mine, f'{tree}/app')],
        cwd=f'{tree}/app', stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        env={**os.environ, 'LISTS_WANTED': ','.join(p), 'DRAWS': str(draws), 'SEED': str(seed), 'OUT': out}) for p in parts]
    for p, r in zip(parts, runs):
        if r.wait() != 0: sys.exit(f'did not finish: {p}')
    return [json.loads(l) for l in open(out)]

print('put back', 'list', 'first seed', 'stories', 'failed', 'most often', sep='\t')
open(mine, 'w').write(play + count)
try:
    for patch in patches or [None]:
        if patch: subprocess.run(['git', '-C', tree, 'apply', patch], check=True)
        try:
            with tempfile.TemporaryDirectory() as folder: told = tally(f'{folder}/told.jsonl')
        finally:
            if patch: subprocess.run(['git', '-C', tree, 'apply', '-R', patch], check=True)
        for d in sorted(told, key=lambda d: d['name']):
            failed = sum(d['says'].values())
            if failed or not patch: print(os.path.basename(patch)[:-6] if patch else 'nothing', d['name'], seed, draws, failed, max(d['says'], key=d['says'].get, default=''), sep='\t', flush=True)
finally: os.remove(mine)
