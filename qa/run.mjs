#!/usr/bin/env node
// Film QA journeys with the live-qa skill and build one reel and report for the run.
//
//   node qa/run.mjs --target <origin> [--run <dir>] [--interval <ms>] [--title <text>] <batch | flow.js>...
//
// Batches (qa/house/README.md): release, chat and vendors run on house after a release; the
// flows in qa/sandbox/ and qa/preview/ are named by path. The target is an argument, never a file
// in this repo: each flow says `__TARGET__` where the origin goes, and this fills it into a temp
// copy. The origin is scrubbed from what this prints (report.md keeps it; it stays local).
// A flow can ask for a slower frame interval with a `// qa-interval: <ms>` line (long streaming);
// --interval overrides it for every flow. Exit: 0 PASS, 1 any flow failed or crashed, 2 no reel
// evidence, 3 the captioned reel didn't render (raw.mp4, steps and report are intact), 64 usage,
// 75 another QA run is using Aside.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HERE = import.meta.dirname;
const SKILL = process.env.LIVE_QA_SCRIPTS || path.join(os.homedir(), ".agents/skills/live-qa/scripts");
// House only: what needs real sign-in, real model answers, real vendors or real store data (VERIFY.md §5).
const BATCHES = {
  release: ["house/release-landed.js"],
  chat: ["house/chat-answer.js", "house/chat-read-notion.js", "house/chat-read-paypal.js", "house/chat-read-stripe.js"],
  vendors: ["house/connect-klaviyo.js", "house/connect-customerio.js", "house/routine-runs.js"],
};

function usage(msg) {
  console.error(`qa/run: ${msg}\nusage: node qa/run.mjs --target <origin> [--run <dir>] [--interval <ms>] [--title <text>] <batch | flow.js>...\nbatches: ${Object.keys(BATCHES).join(", ")}`);
  process.exit(64);
}

const args = process.argv.slice(2);
let target = "", runDir = "", interval = "", title = "";
const picks = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--target") target = args[++i] ?? "";
  else if (args[i] === "--run") runDir = args[++i] ?? "";
  else if (args[i] === "--interval") interval = args[++i] ?? "";
  else if (args[i] === "--title") title = args[++i] ?? "";
  else if (args[i].startsWith("-")) usage(`unknown option ${args[i]}`);
  else picks.push(args[i]);
}
if (!target) usage("--target is required (house: gh variable get HOUSE_BRAND_ORIGIN -R Useful-Build/inhouse-ops; or the PR's preview or sandbox origin)");
let origin;
try { origin = new URL(target); } catch { usage("--target is not a URL"); }
if (origin.protocol !== "https:" || origin.pathname !== "/" || origin.search || origin.hash) usage("--target must be a bare https origin");
origin = origin.origin;
if (!picks.length) usage("name a batch or flow files");

const flows = picks.flatMap((p) => BATCHES[p] ? BATCHES[p].map((f) => path.join(HERE, f)) : [path.resolve(p)]);
for (const f of flows) if (!fs.existsSync(f)) usage(`no such flow: ${path.relative(process.cwd(), f)}`);
for (const s of ["qa-film.mjs", "qa-reel.mjs"]) if (!fs.existsSync(path.join(SKILL, s))) usage(`live-qa's ${s} not found in ${SKILL}`);

// One QA run on Aside at a time (live-qa's rule): a second one would film the other's tab state.
const busy = spawnSync("pgrep", ["-f", "qa-film\\.mjs"], { encoding: "utf8" }).stdout.trim();
if (busy) { console.error(`qa/run: another QA flow is running (pid ${busy.split("\n").join(", ")}); one Aside run at a time`); process.exit(75); }

if (!runDir) {
  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: HERE, encoding: "utf8" }).trim();
  const branch = execFileSync("git", ["branch", "--show-current"], { cwd: HERE, encoding: "utf8" }).trim() || "detached";
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 13);
  runDir = path.join(root, "verify", branch.replace(/\//g, "-"), "qa", `${stamp}-${picks.map((p) => path.basename(p, ".js")).join("+")}`.slice(0, 120));
}
runDir = path.resolve(runDir);
fs.mkdirSync(runDir, { recursive: true });
const scrub = (s) => s.split(origin).join("<target>").split(new URL(origin).host).join("<target-host>");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "qa-run-"));

let worst = 0;
for (const flow of flows) {
  const src = fs.readFileSync(flow, "utf8");
  if (!src.includes("__TARGET__")) usage(`${path.basename(flow)} never says __TARGET__`);
  const copy = path.join(tmp, path.basename(flow));
  fs.writeFileSync(copy, src.split("__TARGET__").join(origin));
  const own = /^\/\/ qa-interval: (\d+)$/m.exec(src)?.[1];
  const film = ["--run", runDir, ...(interval || own ? ["--interval", interval || own] : []), copy];
  console.log(`\n== ${path.basename(flow)}`);
  const r = spawnSync("node", [path.join(SKILL, "qa-film.mjs"), ...film], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  process.stdout.write(scrub(r.stdout || ""));
  process.stderr.write(scrub(r.stderr || ""));
  if (r.status === 64) process.exit(64);
  worst = Math.max(worst, r.status === 0 ? 0 : 1);
}
fs.rmSync(tmp, { recursive: true, force: true });

const reel = spawnSync("node", [path.join(SKILL, "qa-reel.mjs"), "--run", runDir, "--title", title || `QA: ${picks.join(", ")}`], { encoding: "utf8" });
process.stdout.write(scrub(reel.stdout || ""));
process.stderr.write(scrub(reel.stderr || ""));
// qa-reel: 0 PASS, 1 FAIL/CRASHED/NO STEPS, 2 no frames, 3 render failed with the evidence intact.
process.exit(reel.status === 2 ? 2 : worst || reel.status !== 0 && reel.status !== 3 ? 1 : reel.status);
