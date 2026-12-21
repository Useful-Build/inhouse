#!/usr/bin/env node
// Judge a speed bench run (qa/README.md "Speed bench") against qa/speed-budgets.json.
//
//   node qa/speed-check.mjs [--budgets <file>] [--cases <case,...>] [--propose] <run folder>...
//
// Reads the probe's dumps from each run folder's events.jsonl (qa/lib/speed-probe.js notes one per flow), takes each
// send's time from the Send press to the first words on the page and its server timing record, and checks three things:
// - every send ended, and ended well;
// - every send took the path its case is about (a new task's first send on the session started ahead, a follow-up on
//   the session kept, no tool server connected again): a fast number on another path proves nothing, and a slow path
//   is the regression itself;
// - each case's median and worst run are within its budget.
// A sample the bench's own surroundings spoiled (the rate limit on sessions started ahead, a full or sleeping
// container, a task still kept when it should be idle) is INCONCLUSIVE: neither a pass nor a fail.
// Prints a table, writes speed.json and speed.md into the first run folder, and prints no origin.
// `--cases` judges only the cases named against their budgets (qa/run.mjs names the idle case for a run of the idle
// flow alone); a send of another case still fails the run when it failed or left its path. `--propose` also prints budgets this run would propose (never written: a budget changes
// by a reviewed edit).
// Exit: 0 within budget, 1 a send failed, left its path or broke a budget, 3 inconclusive, 64 usage.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The case each send's label belongs to. */
export const CASES = { new: "new-chat", warm1: "follow-up", warm2: "follow-up", "warm-after-idle": "follow-up", tool: "tool-new-chat", "tool-warm": "tool-follow-up", idle: "idle-resume" };
/** Why no session was started ahead (or none was waiting), when the bench's surroundings are the cause and not the product. */
const SURROUNDINGS = new Set(["rate_limited", "full", "no_runner", "not_running", "busy"]);

/**
 * Each flow's probe dump noted in a run folder's events (`LAT <label> <json>`), and each task id noted (`TASK <id>`).
 * A flow notes its dump after every send, each holding all before it, so a flow that was cut short still left what it
 * measured: the last dump of a label is the flow's.
 */
export function readRun(folder) {
  return readEvents(fs.readFileSync(path.join(folder, "events.jsonl"), "utf8"));
}
export function readEvents(text) {
  const last = new Map(), tasks = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const e = JSON.parse(line), text = typeof e.text === "string" ? e.text : "";
    if (e.type !== "note") continue;
    if (text.startsWith("TASK ")) tasks.push(text.slice(5).trim());
    if (!text.startsWith("LAT ")) continue;
    const at = text.indexOf(" ", 4);
    last.set(text.slice(4, at), JSON.parse(text.slice(at + 1)));
  }
  return { dumps: [...last].map(([label, dump]) => ({ label, dump })), tasks };
}

/** One sample per send in a dump: the page's times from the Send press, and the turn's timing record. */
export function sendsOf(dump) {
  const clicks = dump.labels.filter((l) => l.label.startsWith("click:"));
  const presses = dump.input.filter((i) => i.ty === "pointerdown" && i.on.startsWith("Send"));
  return clicks.map((c, n) => {
    const send = c.label.slice(6), next = clicks[n + 1]?.t ?? Infinity;
    const press = presses.find((i) => c.t <= i.t && i.t < next)?.t;
    if (press === undefined) return { send, case: CASES[send], pressed: false };
    const ws = dump.ws.filter((w) => press <= w.t && w.t < next);
    const first = ws.find((w) => (w.k === "live" && (w.len ?? 0) > 0) || (w.k === "frame" && w.type === "part" && w.part === "text" && (w.len ?? 0) > 0))?.t;
    const fin = ws.find((w) => w.k === "frame" && w.type === "turn.finished");
    const timing = fin?.timing ?? {}, c_ = timing.container ?? {}, marks = c_.marks ?? {};
    const calls = c_.tools ?? [], tools = calls.map((t) => t.ms).filter((ms) => typeof ms === "number").map(Math.round);
    return {
      send, case: CASES[send], pressed: true,
      first_words_ms: first === undefined ? null : Math.round(first - press),
      finished_ms: fin === undefined ? null : Math.round(fin.t - press),
      // Ours alone: from the message reaching the server to the first request to the model (the model's own wait left out).
      to_model_ms: typeof timing.start_ms === "number" && typeof marks.first_request === "number" ? timing.start_ms + marks.first_request : null,
      tool_ms: tools.length > 0 ? Math.max(...tools) : null,
      outcome: fin?.outcome ?? null,
      path: {
        ready: timing.ready ?? null, cold_why: c_.cold_why ?? null, prestart: timing.prestart ?? null, spare: c_.spare === true, spare_why: c_.spare_why ?? null, launch_differs: c_.launch_differs ?? null,
        reconnects: c_.reconnects ?? null, tools_removed: c_.tools_removed ?? null, started_fresh: marks.skills_write !== undefined,
        tools: calls.length, tools_unanswered: calls.length - tools.length, runner: timing.container !== undefined,
      },
      marks: { start_ms: timing.start_ms ?? null, spawn: marks.spawn ?? null, mcp_ready: marks.mcp_ready ?? null, first_request: marks.first_request ?? null },
    };
  });
}

/** Why no waiting session served a send: the settings that differed, else the runner's code (a build before `cold_why` only had one for a first send). */
const coldWhy = (p) => p.launch_differs ?? p.cold_why ?? p.spare_why;

/** A sample's word: null (it ended well on its case's path), `{ fail }` or `{ inconclusive }`, each saying why. */
export function verdictOf(s) {
  if (s.case === undefined) return { fail: `a send the bench has no case for: ${s.send}` };
  if (!s.pressed) return { fail: "the Send press was never seen" };
  if (s.outcome === null) return { fail: "the turn never finished" };
  if (s.outcome !== "done") return { fail: `the turn ended ${s.outcome}` };
  if (s.first_words_ms === null) return { fail: "no words reached the page" };
  const p = s.path;
  // Without the runner's part the path can't be read and the budget on our own time would be skipped unseen.
  if (!p.runner || s.to_model_ms === null) return { fail: "the turn's timing record has no runner part" };
  const ahead = s.case === "new-chat" || s.case === "tool-new-chat";
  if (ahead && p.prestart !== "started") {
    const why = `no session was started ahead of the new task (${p.prestart ?? "none"})`;
    return SURROUNDINGS.has(p.prestart) ? { inconclusive: why } : { fail: why };
  }
  if (s.case === "idle-resume" && !p.spare) {
    if (!p.started_fresh) return { inconclusive: "the task's session was still kept: let it sit idle for 15 minutes" };
    return { fail: `no resumed session was waiting for the idle task (${coldWhy(p) ?? "no reason recorded"}${p.prestart === null ? "" : `, page's signal: ${p.prestart}`})` };
  }
  if (ahead && !p.spare) return { fail: `the session started ahead wasn't used (${coldWhy(p) ?? "no reason given"})` };
  // A vendor that changed its tools in the middle of the run does this too: rule that out before blaming the release.
  if (p.tools_removed !== null) return { fail: `the session was ended and started again (${p.tools_removed}): a tool list changed or couldn't be read since the task's last send` };
  if ((s.case === "follow-up" || s.case === "tool-follow-up") && (p.started_fresh || p.spare)) return { fail: "the task's session wasn't kept for its follow-up" };
  if ((p.reconnects ?? 0) > 0) return { fail: `${p.reconnects} tool server${p.reconnects === 1 ? "" : "s"} connected again before the message went in` };
  if ((s.case === "tool-new-chat" || s.case === "tool-follow-up") && p.tools === 0) return { fail: "the answer made no tool call" };
  if (p.tools_unanswered > 0) return { fail: "a tool call had no result by the end of the turn" };
  return null;
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b), mid = s.length >> 1;
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
};

/**
 * The run's verdict: every sample with its word, and per case the judged numbers against the budget. A case with
 * fewer good samples than its budget asks for can't be judged (INCONCLUSIVE), unless it is `optional` and has none.
 * With `only`, just those cases are judged against their budgets and sample counts; a send of another case still fails
 * the run when it failed or left its path (the idle flow's second send proves the resumed session is then kept).
 */
export function judge(samples, budgets, only) {
  const rows = samples.map((s) => ({ ...s, verdict: verdictOf(s) }));
  const cases = [];
  for (const [name, budget] of Object.entries(budgets.cases)) {
    if (only !== undefined && !only.includes(name)) continue;
    const mine = rows.filter((r) => r.case === name), good = mine.filter((r) => r.verdict === null);
    const row = { case: name, samples: good.length, wanted: budget.samples, metrics: [], breaches: [] };
    for (const metric of ["first_words_ms", "to_model_ms", "tool_ms"]) {
      const limit = budget[metric], values = good.map((r) => r[metric]).filter((v) => typeof v === "number");
      if (limit === undefined) continue;
      // A build that stopped recording a number must not pass its budget by having nothing to compare.
      if (values.length < good.length) row.breaches.push(`${metric} is missing on ${good.length - values.length} of ${good.length} good samples`);
      if (values.length === 0) continue;
      const got = { metric, median: median(values), worst: Math.max(...values), budget: limit };
      row.metrics.push(got);
      for (const k of ["median", "worst"]) if (got[k] > limit[k]) row.breaches.push(`${metric} ${k} ${got[k]} ms is over its budget of ${limit[k]} ms`);
    }
    // A case asked for by name is never skipped: with no sample it can't be judged.
    row.status = mine.length === 0 && budget.optional === true && only === undefined ? "SKIPPED"
      : row.breaches.length > 0 || mine.some((r) => r.verdict?.fail) ? "FAIL"
      : good.length < budget.samples || mine.some((r) => r.verdict?.inconclusive) ? "INCONCLUSIVE" : "PASS";
    cases.push(row);
  }
  const stray = rows.filter((r) => !Object.hasOwn(budgets.cases, r.case ?? ""));
  const failed = cases.some((c) => c.status === "FAIL") || stray.length > 0 || rows.some((r) => r.verdict?.fail);
  const status = failed ? "FAIL" : cases.some((c) => c.status === "INCONCLUSIVE") ? "INCONCLUSIVE" : "PASS";
  return { status, cases, samples: rows };
}

/** Budgets this run would propose: a quarter over each median, half over each worst run, to the next 50 ms. */
export function propose(result) {
  const up = (n) => Math.ceil(n / 50) * 50;
  return Object.fromEntries(result.cases.filter((c) => c.metrics.length > 0).map((c) => [c.case, Object.fromEntries(c.metrics.map((m) => [m.metric, { median: up(m.median * 1.25), worst: up(m.worst * 1.5) }]))]));
}

/** The verdict as markdown: the cases, then every sample. */
export function report(result) {
  const out = [`# Speed bench: ${result.status}`, "", "| Case | Status | Samples | Number | Median | Budget | Worst | Budget |", "|---|---|---|---|---|---|---|---|"];
  for (const c of result.cases) {
    const head = `| ${c.case} | ${c.status} | ${c.samples} of ${c.wanted} |`;
    if (c.metrics.length === 0) out.push(`${head} | | | | |`);
    c.metrics.forEach((m, i) => out.push(`${i === 0 ? head : "| | | |"} ${m.metric} | ${m.median} | ${m.budget.median} | ${m.worst} | ${m.budget.worst} |`));
  }
  out.push("", "| Run | Send | Case | First words | To the model | Tool call | Start | Spawn | Tools ready | Path | Word |", "|---|---|---|---|---|---|---|---|---|---|---|");
  for (const s of result.samples) {
    const p = s.path ?? {}, m = s.marks ?? {};
    const taken = [p.ready && `ready: ${p.ready}`, p.ready === "cold" && coldWhy(p) && `why: ${coldWhy(p)}`, p.prestart && `ahead: ${p.prestart}`, p.spare && "session ahead used", p.reconnects !== null && p.reconnects !== undefined && `reconnects ${p.reconnects}`, p.tools_removed && `ended: ${p.tools_removed}`, p.started_fresh && "started fresh"].filter(Boolean).join(", ");
    const word = s.verdict === null ? "ok" : s.verdict.fail ? `FAIL: ${s.verdict.fail}` : `INCONCLUSIVE: ${s.verdict.inconclusive}`;
    out.push(`| ${s.run ?? ""} | ${s.send} | ${s.case ?? ""} | ${s.first_words_ms ?? ""} | ${s.to_model_ms ?? ""} | ${s.tool_ms ?? ""} | ${m.start_ms ?? ""} | ${m.spawn ?? ""} | ${m.mcp_ready ?? ""} | ${taken} | ${word} |`);
  }
  const breaches = result.cases.flatMap((c) => c.breaches.map((b) => `- ${c.case}: ${b}`));
  if (breaches.length > 0) out.push("", "Over budget:", ...breaches);
  return out.join("\n") + "\n";
}

function main(argv) {
  const usage = (msg) => { console.error(`qa/speed-check: ${msg}\nusage: node qa/speed-check.mjs [--budgets <file>] [--cases <case,...>] [--propose] <run folder>...`); process.exit(64); };
  let budgetsFile = path.join(import.meta.dirname, "speed-budgets.json"), proposing = false, only;
  const folders = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--budgets") budgetsFile = argv[++i] ?? "";
    else if (argv[i] === "--cases") only = (argv[++i] ?? "").split(",").filter(Boolean);
    else if (argv[i] === "--propose") proposing = true;
    else if (argv[i].startsWith("-")) usage(`unknown option ${argv[i]}`);
    else folders.push(path.resolve(argv[i]));
  }
  if (folders.length === 0) usage("name a run folder");
  for (const f of folders) if (!fs.existsSync(path.join(f, "events.jsonl"))) usage(`${f} has no events.jsonl`);
  const budgets = JSON.parse(fs.readFileSync(budgetsFile, "utf8"));
  if (only !== undefined && (only.length === 0 || only.some((c) => !Object.hasOwn(budgets.cases, c)))) usage(`--cases takes cases of the budgets file: ${Object.keys(budgets.cases).join(", ")}`);
  const samples = [], tasks = [];
  for (const f of folders) {
    const run = readRun(f);
    tasks.push(...run.tasks);
    for (const { label, dump } of run.dumps) for (const s of sendsOf(dump)) samples.push({ run: label, ...s });
  }
  if (samples.length === 0) usage("no probe dump in these run folders: film the speed batch first");
  const result = judge(samples, budgets, only);
  const text = report(result);
  fs.writeFileSync(path.join(folders[0], "speed.json"), JSON.stringify({ ...result, budgets: budgets.cases }, null, 2) + "\n");
  fs.writeFileSync(path.join(folders[0], "speed.md"), text);
  console.log(text);
  if (proposing) console.log(`Proposed budgets from this run (not written):\n${JSON.stringify(propose(result), null, 2)}`);
  if (tasks.length > 0 && !samples.some((s) => s.case === "idle-resume")) console.log(`The idle case, 15 minutes or more from now with nothing sent meanwhile: node qa/run.mjs --target <origin> qa/house/speed-idle.js@${tasks[0]}\n(that run is judged on the idle case's budget alone; to judge both together: node qa/speed-check.mjs <this run folder> <its run folder>)`);
  process.exitCode = result.status === "PASS" ? 0 : result.status === "FAIL" ? 1 : 3;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
