"""Blind A/B sheet for one task: python3 sheet.py <task> <cols> ; images from renders/<task>-<arm>/ or renders/<task>-<arm>.png"""
import glob, json, os, re, sys

S = os.path.dirname(os.path.abspath(__file__))
task, cols = sys.argv[1], int(sys.argv[2])
key = json.load(open(f"{S}/blind-key.json"))[task]
prompt = next(t["prompt"] for t in json.load(open("/Users/wasimjalali/.t3/worktrees/inhouse/design-skills-v2/app/evals/design-skills/tasks.json")) if t["id"] == task)


def imgs(arm):
    single = f"{S}/renders/{task}-{arm}.png"
    if os.path.exists(single):
        return [single]
    return sorted(glob.glob(f"{S}/renders/{task}-{arm}/*.png"), key=lambda p: int(re.findall(r"(\d+)\.png$", p)[0]))


def block(label, arm):
    cells = "".join(f'<img src="{p}">' for p in imgs(arm))
    return f'<section><h2>{label}</h2><div class="g" style="grid-template-columns:repeat({cols},1fr)">{cells}</div></section>'


side = cols == 1
body = (f'<div class="sbs">{block("A", key["A"])}{block("B", key["B"])}</div>' if side
        else block("A", key["A"]) + block("B", key["B"]))
html = f"""<!DOCTYPE html><html><head><meta charset="utf-8"><style>
body{{margin:0;padding:20px;background:#e6e6ea;font:15px -apple-system,system-ui,sans-serif;color:#111}}
p.q{{margin:0 0 16px;color:#444}} h2{{font-size:28px;margin:8px 0 10px}}
.g{{display:grid;gap:12px}} img{{width:100%;display:block;box-shadow:0 1px 4px #0003;background:#fff}}
.sbs{{display:grid;grid-template-columns:1fr 1fr;gap:20px;align-items:start}} section{{margin-bottom:24px}}
</style></head><body><p class="q"><b>{task}</b>: “{prompt}”</p>{body}</body></html>"""
open(f"{S}/sheet-{task}.html", "w").write(html)
print(f"{S}/sheet-{task}.html")
