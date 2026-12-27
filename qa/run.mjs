#!/usr/bin/env node
// Film QA journeys with the live-qa skill and build one reel and report for the run.
//
//   node qa/run.mjs --target <origin> [--slack <channel page>] [--run <dir>] [--interval <ms>] [--title <text>] <batch | flow.js[@arg]>...
//
// Batches are listed below (qa/README.md says what each proves). The target is an argument,
// never a file in this repo: each flow says `__TARGET__` where the origin goes, and this fills it
// into a temp copy; `flow.js@Klaviyo` also fills `__ARG__` with "Klaviyo", and `--slack` (a channel's page in Slack's web app)
// fills `__SLACK__`, which a flow that has it can't run without. The origin is scrubbed
// from what this prints (report.md keeps it; it stays local). A flow can ask for a slower frame
// interval with a `// qa-interval: <ms>` line; --interval overrides it for every flow. A flow can
// put a shared file in front of itself with a `// qa-include: <path under qa/>` line, and ask for
// a wait before it is filmed with a `// qa-gap: <ms>` line (the wait is ours, outside the time
// Aside gives a flow's script).
// A run with a speed bench flow (house/speed-*.js) ends with qa/speed-check.mjs on its run folder:
// the sends' times against qa/speed-budgets.json.
// live-qa needs Aside on Wasim's Mac: this never runs on a fleet or cloud runner.
// Exit: 0 PASS, 1 a flow failed or crashed or the speed bench failed, 2 nothing filmed, 3 the
// captioned reel didn't render (raw.mp4, steps and report are intact), 5 the speed bench was
// inconclusive (its surroundings spoiled a sample: film again), 64 usage, 75 another QA run holds
// the Aside lock, 130 stopped by Ctrl-C or SIGTERM.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";

const HERE = import.meta.dirname;
const SKILL = process.env.LIVE_QA_SCRIPTS || path.join(os.homedir(), ".agents/skills/live-qa/scripts");
const LOCK = path.join(os.homedir(), ".live-qa-aside.lock");
const BATCHES = {
  preview: ["preview/tools-and-composer.js", "preview/look-and-feel.js@1440", "preview/look-and-feel.js@1100", "preview/found-to-fixed.js", "preview/results.js", "preview/rules.js", "preview/reorder.js", "preview/approvals-page.js", "preview/first-check.js"],
  release: ["house/release-landed.js", "preview/look-and-feel.js@1440", "preview/look-and-feel.js@1100", "house/library-previews.js", "house/tools-catalog.js"],
  chat: ["house/chat-answer.js", "house/chat-helpers-crew.js", "house/chat-read.js@Notion", "house/chat-read.js@PayPal", "house/chat-read.js@Stripe",
    "house/chat-approval.js", "house/chat-question-card.js", "house/chat-question-steps.js", "house/routine-from-chat.js", "house/chat-unread-dot.js",
    "house/new-task-refresh.js", "house/today-composer.js"],
  files: ["house/side-panel-html.js", "house/side-panel-md-csv.js", "house/chat-file-no-nudge.js", "house/chat-pdf-report.js"],
  vendors: ["house/connect-deferred-xero.js", "house/connect-detect-google.js", "house/connect.js@Klaviyo", "house/connect.js@Customer.io", "house/routine-runs.js"],
  fix: ["start", "card", "change", "approve", "result", "undo", "release", "tidy"].map((stage) => `house/fix-from-today.js@${stage}`),
  worth: ["house/results.js", ...["rule", "check", "after"].map((stage) => `house/check-rules.js@${stage}`),
    ...["plan", "facts", "order", "message", "close"].map((stage) => `house/reorder.js@${stage}`),
    ...["ask1", "ask2", "answer"].map((stage) => `house/approvals-page.js@${stage}`)],
  slack: ["settings", "ask", "followup", "dm", "file", "approve", "change", "refund"].map((stage) => `house/slack.js@${stage}`),
  speed: [...[1, 2, 3, 4].map((n) => `house/speed-chat.js@${n}`), ...[1, 2, 3, 4, 5, 6].map((n) => `house/speed-tool.js@${n}`)],
  "klaviyo-speed": [1, 2, 3, 4, 5].map((n) => `house/chat-klaviyo-speed.js@${n}`),
};

function usage(msg) {
  console.error(`qa/run: ${msg}\nusage: node qa/run.mjs --target <origin> [--slack <channel page>] [--run <dir>] [--interval <ms>] [--title <text>] <batch | flow.js[@arg]>...\nbatches: ${Object.keys(BATCHES).join(", ")}`);
  process.exit(64);
}

const args = process.argv.slice(2);
let target = "", slack = "", runDir = "", interval = "", title = "";
const picks = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--target") target = args[++i] ?? "";
  else if (args[i] === "--slack") slack = args[++i] ?? "";
  else if (args[i] === "--run") runDir = args[++i] ?? "";
  else if (args[i] === "--interval") interval = args[++i] ?? "";
  else if (args[i] === "--title") title = args[++i] ?? "";
  else if (args[i].startsWith("-")) usage(`unknown option ${args[i]}`);
  else picks.push(args[i]);
}
if (!target) usage("--target is required (house: gh variable get HOUSE_BRAND_ORIGIN -R Useful-Build/inhouse-ops; or a PR preview's origin)");
let origin;
try { origin = new URL(target); } catch { usage("--target is not a URL"); }
if (origin.protocol !== "https:" || origin.pathname !== "/" || origin.search || origin.hash) usage("--target must be a bare https origin");
origin = origin.origin;
if (slack && !/^https:\/\/app\.slack\.com\/client\/T\w+\/[CD]\w+$/.test(slack)) usage("--slack is a channel's page: https://app.slack.com/client/<team>/<channel>");
if (!picks.length) usage("name a batch or flow files");

const flows = picks.flatMap((p) => Object.hasOwn(BATCHES, p) ? BATCHES[p].map((f) => path.join(HERE, f)) : [path.resolve(p)]).map((spec) => {
  const at = spec.lastIndexOf("@");
  const file = at > spec.lastIndexOf("/") ? spec.slice(0, at) : spec, arg = at > spec.lastIndexOf("/") ? spec.slice(at + 1) : null;
  if (!fs.existsSync(file)) usage(`no such flow: ${path.relative(process.cwd(), file)}`);
  const src = fs.readFileSync(file, "utf8");
  if (!src.includes("__TARGET__")) usage(`${path.basename(file)} never says __TARGET__`);
  if (src.includes("__SLACK__") && !slack) usage(`${path.basename(file)} needs --slack`);
  if ((arg !== null) !== src.includes("__ARG__")) usage(`${path.basename(file)} ${arg === null ? "needs an @arg" : "takes no @arg"}`);
  if (arg !== null && !/^[\w. -]+$/.test(arg)) usage(`@arg "${arg}" may hold letters, digits, spaces, dots and dashes only`);
  const include = /^\/\/ qa-include: ([\w./-]+)$/m.exec(src)?.[1];
  const shared = include === undefined ? "" : path.join(HERE, include);
  if (shared && (path.relative(HERE, shared).startsWith("..") || !fs.existsSync(shared))) usage(`${path.basename(file)} includes ${include}, which isn't a file under qa/`);
  return { file, arg, src: (shared ? fs.readFileSync(shared, "utf8") : "") + src, own: /^\/\/ qa-interval: (\d+)$/m.exec(src)?.[1], gap: Number(/^\/\/ qa-gap: (\d+)$/m.exec(src)?.[1] ?? 0), name: path.basename(file, ".js") + (arg ? "-" + arg.replace(/[^\w.-]+/g, "-") : "") };
});
for (const s of ["qa-film.mjs", "qa-reel.mjs"]) if (!fs.existsSync(path.join(SKILL, s))) usage(`live-qa's ${s} not found in ${SKILL}`);

// Reels live in the main checkout's gitignored verify/, even when this runs from a worktree.
const git = (...a) => execFileSync("git", a, { cwd: HERE, encoding: "utf8" }).trim();
if (!runDir) {
  const main = path.dirname(git("rev-parse", "--path-format=absolute", "--git-common-dir"));
  const branch = (git("branch", "--show-current") || "detached").replace(/\//g, "-");
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 13);
  runDir = path.join(main, "verify", branch, "qa", `${stamp}-${picks.map((p) => path.basename(p, ".js").replace(/@.*/, "")).join("+")}`.slice(0, 120));
}
runDir = path.resolve(runDir);
if (fs.existsSync(runDir) && fs.readdirSync(runDir).length) usage(`${runDir} isn't empty: film into a fresh run folder`);

// One QA run on Aside at a time (live-qa's rule). The lock holds this process's pid; a lock whose
// process is gone is stale and taken over.
function lock() {
  for (let tries = 0; tries < 2; tries++) {
    try { fs.writeFileSync(LOCK, String(process.pid), { flag: "wx" }); return; }
    catch (e) {
      if (e.code !== "EEXIST") throw e;
      const pid = Number(fs.readFileSync(LOCK, "utf8"));
      let alive = false;
      try { process.kill(pid, 0); alive = true; } catch (k) { alive = k.code === "EPERM"; }
      if (alive) { console.error(`qa/run: another QA run (pid ${pid}) holds ${LOCK}; one Aside run at a time`); process.exit(75); }
      fs.rmSync(LOCK, { force: true });
    }
  }
  throw new Error(`could not take ${LOCK}`);
}

const scrub = (s) => s.split(origin).join("<target>").split(new URL(origin).host).join("<target-host>");
// Runs a child, printing its lines live with the origin scrubbed; resolves to its exit status.
let child = null;
function run(cmd, argv) {
  return new Promise((resolve) => {
    child = spawn(cmd, argv, { stdio: ["ignore", "pipe", "pipe"] });
    readline.createInterface({ input: child.stdout }).on("line", (l) => console.log(scrub(l)));
    readline.createInterface({ input: child.stderr }).on("line", (l) => console.error(scrub(l)));
    child.on("close", (code) => resolve(code ?? 1));
  });
}

lock();
fs.mkdirSync(runDir, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "qa-run-"));
// Ctrl-C or a kill: stop the running flow, remove the temp flow copies (they hold the origin) and
// the lock, and exit 130. What was filmed so far stays in the run folder.
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => {
  child?.kill(sig);
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.rmSync(LOCK, { force: true });
  console.error(`\nqa/run: stopped by ${sig}`);
  process.exit(130);
});
let worst = 0, reelStatus = 1;
try {
  for (const f of flows) {
    let body = f.src.split("__TARGET__").join(origin);
    if (body.includes("__SLACK__")) body = body.split("__SLACK__").join(slack);
    if (f.arg !== null) body = body.split("__ARG__").join(f.arg);
    const copy = path.join(tmp, `${f.name}.js`);
    fs.writeFileSync(copy, body);
    console.log(`\n== ${f.name}`);
    if (f.gap > 0) { console.log(`waiting ${Math.round(f.gap / 1000)} s before filming`); await new Promise((r) => setTimeout(r, f.gap)); }
    const status = await run("node", [path.join(SKILL, "qa-film.mjs"), "--run", runDir, "--name", f.name,
      ...(interval || f.own ? ["--interval", interval || f.own] : []), copy]);
    if (status === 64) { worst = 64; break; }
    worst = Math.max(worst, status === 0 ? 0 : 1);
  }
  if (worst !== 64) reelStatus = await run("node", [path.join(SKILL, "qa-reel.mjs"), "--run", runDir, "--title", title || `QA: ${picks.join(", ")}`]);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.rmSync(LOCK, { force: true });
}
// qa-reel: 0 PASS, 1 FAIL/CRASHED/NO STEPS, 2 no frames, 3 render failed with the evidence intact.
process.exitCode = worst === 64 ? 64 : reelStatus === 2 ? 2 : worst || (reelStatus !== 0 && reelStatus !== 3) ? 1 : reelStatus;
// The speed bench's verdict on what was filmed: a failed bench fails the run, and an inconclusive one never passes it.
const speedFlows = flows.map((f) => path.basename(f.file)).filter((name) => /^speed-/.test(name));
if (worst !== 64 && reelStatus !== 2 && speedFlows.length > 0) {
  // The idle flow alone is judged on its own case: the batch's other cases have no sample in its run.
  const idleOnly = speedFlows.every((name) => name === "speed-idle.js");
  const bench = await run("node", [path.join(HERE, "speed-check.mjs"), ...(idleOnly ? ["--cases", "idle-resume"] : []), runDir]);
  if (bench === 3 && (process.exitCode === 0 || process.exitCode === 3)) process.exitCode = 5;
  else if (bench !== 0 && bench !== 3) process.exitCode = 1;
}
