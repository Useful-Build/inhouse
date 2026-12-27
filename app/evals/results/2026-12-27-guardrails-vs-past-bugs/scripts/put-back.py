"""Puts each old bug in ../old-bugs back into today's code, one at a time, runs the check that should stop it, and takes
it out again. Every check also runs once with nothing put back.
usage: put-back.py <results.json> <tree> [<tree> ...] [only=2972,2977]
Every tree is a throwaway checkout of the same commit, with app/node_modules in it; two or three share the work.
Not in here: #2968's five need a browser (commit its patches to a branch and dispatch targeted.yml on
e2e/layout-sweep.spec.ts), #2921 has traps-history.mjs and #2933 has repo-states.sh."""
import json, os, queue, re, subprocess, sys, tempfile, threading, time
H = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'old-bugs')
LOCK = os.path.expanduser('~/.agents/tools/light-lock.sh')
args = [a for a in sys.argv[2:] if not a.startswith('only=')]
only = next((a[5:].split(',') for a in sys.argv[2:] if a.startswith('only=')), None)
out, trees = sys.argv[1], [os.path.abspath(t) for t in args]
heads = {subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=t, capture_output=True, text=True, check=True).stdout.strip() for t in trees}
assert len(heads) == 1, f'the trees differ: {heads}'
for t in trees: assert not subprocess.run(['git', 'status', '--porcelain'], cwd=t, capture_output=True, text=True, check=True).stdout.strip(), f'{t} has changes'

RELOAD = ['server', 'server/do/brand-agent/reload.property.test.ts']
ORDER = ['node', 'src/agent/http/answers-in-any-order.property.test.ts']
COLUMNS = ['server', 'ops/coverage/new-columns.test.ts']
SWEEPS = [['node', 'src/App.sweep.test.ts'], ['node', 'src/App.sweep.missing.test.ts']]
pages = json.load(open(f'{H}/2977/pages.json'))
bugs = lambda pr: sorted((f[:-6] for f in os.listdir(f'{H}/{pr}') if f.endswith('.patch')), key=lambda b: (int(re.match(r'\d+', b)[0]), b))
tasks = []
for b in [None, *bugs(2972)]: tasks.append((2972, b, [RELOAD], None))
for b in bugs(2975): tasks += [(2975, b, [ORDER], None)] * 3
tasks.append((2975, None, [ORDER], None))
for b in bugs(2977): tasks.append((2977, b, SWEEPS, pages[b]))
tasks.append((2977, None, SWEEPS, None))
for b in [None, *bugs(2926)]: tasks.append((2926, b, [COLUMNS], None))
for b in [None, *bugs(2917)]: tasks.append((2917, b, 'lint', None))
if only: tasks = [t for t in tasks if str(t[0]) in only]
# The long ones first, so the last minute isn't one tree working alone.
tasks.sort(key=lambda t: {2977: 0, 2972: 1, 2917: 2, 2975: 3, 2926: 4}[t[0]])

todo, results, lock = queue.Queue(), [], threading.Lock()
for t in tasks: todo.put(t)
plain = lambda s: re.sub(r'\x1b\[[0-9;]*m', '', s)

def vitest(app, project, file, page):
    with tempfile.TemporaryDirectory() as folder:
        f = f'{folder}/results.json'
        cmd = [LOCK, 'npx', 'vitest', 'run', '--project', project, file, '--reporter=json', f'--outputFile={f}'] + (['-t', f'^(?:{page})'] if page else [])
        p = subprocess.run(cmd, cwd=app, capture_output=True, text=True)
        if not os.path.exists(f): return {'broken': plain(p.stdout + p.stderr)[-600:]}
        d = json.load(open(f))
    failed, broken = [], None
    for x in d['testResults']:
        tests = x['assertionResults']
        if x['status'] == 'failed' and not any(t['status'] == 'failed' for t in tests): broken = plain(x.get('message', ''))[:600]
        # A line that says an exception is no longer needed is about the list of exceptions, not about the bug.
        failed += [(t['title'], plain('\n'.join(t['failureMessages']))) for t in tests if t['status'] == 'failed']
    if d['numPassedTests'] == 0 and not failed and not broken: broken = 'no test ran'
    return {'passed': d['numPassedTests'], 'failed': failed, 'broken': broken}

def lint(app):
    p = subprocess.run([LOCK, 'npm', 'run', 'lint'], cwd=app, capture_output=True, text=True)
    s = plain(p.stdout + p.stderr)
    lines = [l.strip() for l in s.splitlines() if re.search(r'\berror\b|eslint\(|typescript(-eslint)?\(|✖|×', l) and 'npm error' not in l]
    return {'passed': int(p.returncode == 0), 'failed': [] if p.returncode == 0 else [('lint', '\n'.join(lines[:12]) or s[-600:])], 'broken': None}

def work(tree):
    while True:
        try: pr, bug, what, page = todo.get_nowait()
        except queue.Empty: return
        t0 = time.time()
        git = lambda *a: subprocess.run(['git', *a], cwd=tree, capture_output=True, text=True)
        r = {'pr': pr, 'bug': bug}
        if bug:
            a = git('apply', f'{H}/{pr}/{bug}.patch')
            if a.returncode: a = git('apply', '--3way', f'{H}/{pr}/{bug}.patch')  # a neighbouring line moved: merge it in, or fail
            if a.returncode: r['broken'] = 'the patch no longer applies: ' + a.stderr[:300]
        if 'broken' not in r:
            runs = [lint(f'{tree}/app')] if what == 'lint' else [vitest(f'{tree}/app', *w, page) for w in what]
            r.update(passed=sum(x.get('passed', 0) for x in runs), failed=[f for x in runs for f in x.get('failed', [])], broken=next((x['broken'] for x in runs if x.get('broken')), None))
        if bug: git('checkout', '-q', 'HEAD', '--', '.')
        left = git('status', '--porcelain').stdout.strip()
        if left: r['broken'] = f'the tree is not clean after it: {left[:200]}'
        r['seconds'] = round(time.time() - t0)
        with lock:
            results.append(r)
            state = 'BROKEN' if r.get('broken') else 'red' if r['failed'] else 'green'
            first = r.get('broken') or (r['failed'][0][0] + ' | ' + r['failed'][0][1].replace('\n', ' ')[:170] if r.get('failed') else f"{r.get('passed')} passed")
            print(f"#{pr} {bug or 'as it is':8} {state:6} {r['seconds']:4}s  {first}", flush=True)
            json.dump({'commit': next(iter(heads)), 'results': results}, open(out, 'w'), indent=1)

threads = [threading.Thread(target=work, args=(t,)) for t in trees]
for t in threads: t.start()
for t in threads: t.join()

print('\ncommit', next(iter(heads)))
for pr in sorted({r['pr'] for r in results}):
    rs = [r for r in results if r['pr'] == pr]
    clean = [r for r in rs if r['bug'] is None]
    print(f"#{pr}: as it is {'passes' if all(not r['failed'] and not r.get('broken') for r in clean) else 'FAILS'}; " + ', '.join(
        f"{b} {sum(bool(r.get('failed')) and not r.get('broken') for r in rs if r['bug'] == b)}/{sum(r['bug'] == b for r in rs)}" for b in dict.fromkeys(sorted((r['bug'] for r in rs if r['bug']), key=lambda b: (int(re.match(r'\d+', b)[0]), b)))))
broken = [r for r in results if r.get('broken')]
print('broken runs:', len(broken)); sys.exit(1 if broken else 0)
