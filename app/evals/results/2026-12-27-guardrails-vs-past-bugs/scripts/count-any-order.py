"""How often the any-order test (#2975) fails by itself: draws its stories with fixed seeds and counts the failures instead
of stopping at the first, all nine lists, four at a time.
usage: count-any-order.py <tree> <stories per list> <first seed>    (the tree is a throwaway checkout with app/node_modules)
With an old bug put back first (../old-bugs/2975), the same count says how surely one CI run of 100 stories stops it."""
import json, os, subprocess, sys, tempfile
tree, draws, seed = os.path.abspath(sys.argv[1]), int(sys.argv[2]), int(sys.argv[3])
here = f'{tree}/app/src/agent/http'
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
mine, out = f'{here}/count-any-order.test.ts', tempfile.mktemp()
open(mine, 'w').write(play + count)
try:
    parts = ['memory,settings', 'chats,tools', 'library,members', 'notifications,routines,skills']
    lock = os.path.expanduser('~/.agents/tools/light-lock.sh')
    runs = [subprocess.Popen([lock, 'npx', 'vitest', 'run', '--project', 'node', os.path.relpath(mine, f'{tree}/app')], cwd=f'{tree}/app', stdout=subprocess.DEVNULL,
        env={**os.environ, 'LISTS_WANTED': p, 'DRAWS': str(draws), 'SEED': str(seed), 'OUT': out}) for p in parts]
    failed = [p for p, r in zip(parts, runs) if r.wait() != 0]
finally: os.remove(mine)
for line in open(out):
    d = json.loads(line)
    print(f"{d['name']}: {sum(d['says'].values())} of {draws} stories fail", *(f'\n    {n}x {why}' for why, n in sorted(d['says'].items(), key=lambda x: -x[1])))
sys.exit(f'these did not finish: {failed}' if failed else 0)
