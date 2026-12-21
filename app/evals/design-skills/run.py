"""One generation run of the design-skills eval: a clean headless Claude Code session with the Inhouse plugin of one arm.

    python3 run.py <task-id> <arm> <plugin-dir> <work-root> <python-bin-dir>

arm is `before` (the plugin at the fleet head) or `after` (this branch's plugin). The session gets the product's file
rules as an appended system prompt, only the plugin's skills (the engine's bundled skills and plugins off, as the runner
sets them), the runner's file tools, and a Python with the runner's libraries first on PATH. It writes the transcript
(stream-json) and the outputs under <work-root>/<task>-<arm>/.
"""
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
task_id, arm, plugin, root, pybin = sys.argv[1:6]
task = next((t for t in json.loads((HERE / "tasks.json").read_text()) if t["id"] == task_id), None)
if task_id == "dry-run":  # proves the setup before a paid run: what the session has, Python, a file write
    task = {"id": "dry-run", "inputs": [], "prompt": "List, by name only, every skill you can load and every instruction file (CLAUDE.md or similar) in your context. Then run `python3 -c 'import reportlab, pptx, matplotlib, pandas; print(42)'` and write its output to outputs/ok.txt."}

work = Path(root) / f"{task_id}-{arm}"
if work.exists():
    sys.exit(f"{work} exists: results are never overwritten")
(work / "inputs").mkdir(parents=True)
(work / "outputs").mkdir()
for f in task["inputs"]:
    shutil.copy(HERE / "fixtures" / f, work / "inputs" / f)

# The runner's lists (app/runner/src/guards/lists.ts): every bundled skill and built-in plugin off.
BUNDLED_OFF = ["dataviz", "deep-research", "update-config", "verify", "debug", "code-review", "simplify", "batch",
               "fewer-permission-prompts", "doctor", "loop", "claude-api", "workflow-authoring", "run", "run-skill-generator",
               "plugin-authoring",
               # Bundled by the eval machine's newer CLI and not by the runner's pinned SDK: off, so neither arm gets a
               # design or slides skill the product doesn't have.
               "design", "slides", "design-sync", "artifact-diagramming", "whiteboard", "artifact-capabilities", "artifact-design",
               "schedule", "keybindings-help", "init", "security-review"]
PLUGINS_OFF = ["cc-plugin-agents-md@builtin", "cc-plugin-privacy@builtin", "cc-plugin-plugin-authoring@builtin", "cc-plugin-flag@builtin", "cc-plugin-flag-gate@builtin", "cc-plugin-verbs@builtin"]
home = os.environ["HOME"]
settings = {
    "claudeMdExcludes": [f"{home}/.claude/CLAUDE.md", f"{os.environ.get('CLAUDE_CONFIG_DIR', home + '/.claude')}/CLAUDE.md", "**/CLAUDE.md"],
    "skillOverrides": {s: "off" for s in BUNDLED_OFF},
    "enabledPlugins": {p: False for p in PLUGINS_OFF},
}
# The product's file lines (app/server/prompt/system.ts: HTML_PAGES_LINE, CHARTS_LINE, FILES_LINE), condensed only
# where they list types, plus who the agent is for.
system = (
    "You're the Inhouse agent for Northwind Goods, an online homeware brand. The person is on the brand's team and isn't technical. "
    "Files you make go in the `outputs/` folder of your working folder; the person's attachments are in `inputs/`. "
    "Inhouse keeps PDF, PNG, HTML page (.html), CSV, Excel, Word and PowerPoint files. "
    "Charts and diagrams: draw them right in your answer as a ```mermaid code block, which the chat shows as a figure. "
    "Make a file (a spreadsheet, PDF or slides with a chart in it) only when the person wants something to keep or send; then use that file skill's chart section. "
    "HTML pages: when you save an HTML page or a dashboard, put everything inside that one file: write the styles, scripts, charts and data inline (in `<style>` and `<script>` tags, SVG, or `data:` addresses). "
    "Never load a script, stylesheet, font, image or any other resource from the internet (no CDN, no web fonts, no `src` or `href` that points outside the file), because Inhouse blocks outside loads and the page would show a notice instead of your content."
)
cmd = [
    "claude", "-p", task["prompt"], "--model", "opus", "--output-format", "stream-json", "--verbose",
    "--plugin-dir", plugin, "--setting-sources", "project", "--strict-mcp-config", "--settings", json.dumps(settings),
    "--tools", "Bash,Read,Write,Edit,Glob,Grep,Skill",
    "--allowedTools", "Bash", "Read", "Write", "Edit", "Glob", "Grep", "Skill", "--permission-mode", "dontAsk",
    "--append-system-prompt", system, "--max-budget-usd", os.environ.get("RUN_BUDGET_USD", "4"),
]
env = {**os.environ, "PATH": f"{pybin}:{os.environ['PATH']}", "TMPDIR": str(work / ".tmp")}
(work / ".tmp").mkdir()
with open(work / "transcript.jsonl", "w") as out:
    code = subprocess.run(cmd, cwd=work, env=env, stdout=out, stderr=subprocess.STDOUT, timeout=1800).returncode
lines = [json.loads(l) for l in (work / "transcript.jsonl").read_text().splitlines() if l.startswith("{")]
result = next((l for l in reversed(lines) if l.get("type") == "result"), {})
skills = [c["input"].get("skill") for l in lines if l.get("type") == "assistant"
          for c in l["message"].get("content", []) if c.get("type") == "tool_use" and c.get("name") == "Skill"]
summary = {"task": task_id, "arm": arm, "exit": code, "cost_usd": result.get("total_cost_usd"), "turns": result.get("num_turns"),
           "duration_s": round((result.get("duration_ms") or 0) / 1000), "skills_loaded": skills,
           "outputs": sorted(p.name for p in (work / "outputs").iterdir()), "is_error": result.get("is_error")}
(work / "summary.json").write_text(json.dumps(summary, indent=2))
print(json.dumps(summary))
