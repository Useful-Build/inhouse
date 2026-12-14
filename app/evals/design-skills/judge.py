"""Side-by-side judge for the design-skills eval: one clean Opus session sees only the two renders of a task.

    python3 judge.py <task-id> <render-root> <judge-root> <order>

<render-root>/<task>-before/ and <task>-after/ hold the PNG renders (page-1.png, slide-1.png, ...). order is `ab`
(before shown as A) or `ba` (after shown as A); each pair is judged in both orders so a position bias cancels out.
The judge gets no skills, no rules and no tools but Read, and never learns which arm is which.
"""
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
task_id, renders, root, order = sys.argv[1:5]
task = next(t for t in json.loads((HERE / "tasks.json").read_text()) if t["id"] == task_id)
arms = {"ab": ("before", "after"), "ba": ("after", "before")}[order]

work = Path(root) / f"{task_id}-{order}"
if work.exists():
    sys.exit(f"{work} exists: results are never overwritten")
for label, arm in zip("AB", arms):
    src = Path(renders) / f"{task_id}-{arm}"
    pages = sorted(src.glob("*.png"), key=lambda p: (len(p.name), p.name))
    if not pages:
        sys.exit(f"no renders in {src}")
    (work / label).mkdir(parents=True)
    for p in pages:
        shutil.copy(p, work / label / p.name)

listing = "\n".join(f"{label}/: " + ", ".join(sorted(os.listdir(work / label), key=lambda n: (len(n), n))) for label in "AB")
prompt = f"""Two versions of the same file were made for an online homeware brand's team from the same request and data.
The request was: "{task['prompt']}"

Each version's pages or slides are PNG images in its folder (open every one with Read before judging):
{listing}

Judge them side by side as a senior designer who also knows the business would: which would the brand owner rather
receive? Weigh, in this order:
1. Clarity: does it answer the request, with the key message and numbers easy to find?
2. Visual design: hierarchy, type sizes, spacing and alignment, restraint and consistency of colour.
3. Charts and tables: the right chart for the point, honest axes, readable labels and numbers.
4. Defects: text cut off or overflowing, overlaps, broken characters, empty or cramped areas.

Reply with only a JSON object, no other text:
{{"A": {{"clarity": 1-10, "design": 1-10, "charts": 1-10, "defects": "<short list or none>"}},
  "B": {{"clarity": 1-10, "design": 1-10, "charts": 1-10, "defects": "<short list or none>"}},
  "winner": "A" | "B" | "tie", "margin": "clear" | "slight" | "none", "why": "<two sentences>"}}"""

home = os.environ["HOME"]
settings = {"claudeMdExcludes": [f"{home}/.claude/CLAUDE.md", f"{os.environ.get('CLAUDE_CONFIG_DIR', home + '/.claude')}/CLAUDE.md", "**/CLAUDE.md"]}
cmd = ["claude", "-p", prompt, "--model", "opus", "--effort", "high", "--output-format", "json",
       "--setting-sources", "project", "--strict-mcp-config", "--disable-slash-commands", "--settings", json.dumps(settings),
       "--tools", "Read", "--allowedTools", "Read", "--permission-mode", "dontAsk", "--max-budget-usd", "2"]
r = subprocess.run(cmd, cwd=work, capture_output=True, text=True, timeout=1200)
(work / "judge.json").write_text(r.stdout)
out = json.loads(r.stdout)
text = out["result"].strip()
verdict = json.loads(text[text.index("{"):text.rindex("}") + 1])
winner_arm = {"A": arms[0], "B": arms[1]}.get(verdict["winner"], "tie")
summary = {"task": task_id, "order": order, "winner_arm": winner_arm, "margin": verdict["margin"], "cost_usd": out.get("total_cost_usd"),
           "scores": {arms[0]: verdict["A"], arms[1]: verdict["B"]}, "why": verdict["why"]}
(work / "verdict.json").write_text(json.dumps(summary, indent=2))
for label in "AB":  # copies of the renders, which stay in <render-root>; the verdict names which arm was which
    shutil.rmtree(work / label)
print(json.dumps(summary))
