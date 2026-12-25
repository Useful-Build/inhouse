// How long a fresh turn's first Klaviyo call takes (#1818, #1273; #1821 reads the hub's tool list once per turn).
// One new task per run (qa/run.mjs: chat-klaviyo-speed.js@1 ... @10, a run of a few at a time under the time budget):
// ask a first-of-turn Klaviyo read, wait for the answer, then read the turn's trace (Details, Technical): its duration,
// each model call's time and the tool call's. The trace records a tool call as 0ms today, so then the call's time is
// bounded by the turn's time outside model calls. Target: under 5 s. The notes carry every number for the report.
// qa-interval: 1000
const RUN = "__ARG__";
const LIMIT_MS = 5000;
let pg = null;
try {
  pg = await qa.open("__TARGET__/#/chats/new");
  await pg.setViewportSize({ width: 1440, height: 900 });
  const box = pg.getByRole("textbox", { name: "Message Inhouse" });
  const stop = pg.getByRole("button", { name: "Stop" });
  const log = pg.getByRole("log", { name: "Conversation" });

  await qa.step(`Run ${RUN}: ask a Klaviyo read in a new task`, async () => {
    await qa.waitFor(box, "The composer", { timeout: 10000 });
    await qa.fill(box, `QA check ${RUN}: how many Klaviyo lists do I have? Read only, change nothing.`, { label: "Message" });
    await qa.click(pg.getByRole("button", { name: "Send" }), "Send");
    await qa.waitFor(stop, "The agent starts", { timeout: 15000 });
    await qa.waitFor(stop, "The answer finished", { state: "hidden", timeout: 75000 });
  });

  await qa.step(`Run ${RUN}: the Klaviyo call's time, from the trace`, async () => {
    const worked = log.getByRole("button", { name: /^Worked\b/ }).last();
    await qa.waitFor(worked, "The answer's steps", { timeout: 8000 });
    qa.note(`run ${RUN} steps row: ${(await worked.innerText()).replace(/\s+/g, " ").replace(/chevron_right|expand_more/, "").trim()}`);
    if ((await worked.getAttribute("aria-expanded")) !== "true") await qa.click(worked, "Open the steps");
    await qa.check("The steps show Klaviyo's logo", async () => (await log.locator('img[src*="/logos/klaviyo."]').count()) > 0);
    await qa.click(log.getByRole("button", { name: /^Details/ }).last(), "Details");
    const trace = pg.getByRole("dialog", { name: "What your Inhouse agent did" });
    await qa.waitFor(trace, "The trace window", { timeout: 8000 });
    await qa.click(trace.getByRole("radio", { name: "Technical" }), "Technical");
    await qa.waitFor(trace.getByText(/^Duration/).first(), "The trace's numbers", { timeout: 8000 });
    // Each step is a button (its name, after its icon's ligature word) with its time just after it ("735ms", "1.3s").
    const toMs = (t) => { const m = /^(?:(\d+)m )?([\d.]+)(ms|s)\b/.exec(t ?? ""); return m ? Number(m[1] ?? 0) * 60000 + Number(m[2]) * (m[3] === "ms" ? 1 : 1000) : NaN; };
    const rows = (await trace.getByRole("button").evaluateAll((bs) => bs.map((b) => [b.textContent, b.nextElementSibling?.textContent ?? ""])))
      .map(([name, time]) => ({ step: name.replace(/^(neurology|hub|build|bolt|search)/, "").replace(/(Slowest)?chevron_right$/, "").trim(), ms: toMs(time.trim()) }))
      .filter((r) => !Number.isNaN(r.ms));
    const lines = (await trace.innerText()).split("\n").map((l) => l.trim()).filter(Boolean);
    const total = toMs(/Duration\s*((?:\d+m )?[\d.]+(?:ms|s))/.exec(lines.join("\n"))?.[1] ?? "");
    const model = rows.filter((r) => /^claude-/.test(r.step)).reduce((a, r) => a + r.ms, 0);
    const tool = rows.find((r) => !/^claude-/.test(r.step) && /Klaviyo|one of your tools/.test(r.step));
    const call = tool && tool.ms > 0 ? tool.ms : total - model;
    qa.note(`run ${RUN} trace: total ${total} ms, model calls ${model} ms, steps ${rows.map((r) => `${r.step} ${r.ms}ms`).join(", ")}`);
    qa.note(`run ${RUN} Klaviyo call: ${tool && tool.ms > 0 ? `${tool.ms} ms (timed)` : `at most ${call} ms (the trace times the tool call as ${tool ? tool.ms : "?"} ms, so this is the turn's time outside model calls)`}`);
    await qa.check("The trace times the tool call (not 0ms)", async () => !!tool && tool.ms > 0);
    await qa.check(`The Klaviyo call took under ${LIMIT_MS / 1000} s`, async () => Number.isFinite(call) && call < LIMIT_MS);
    await qa.click(trace.getByRole("button", { name: "Close" }), "Close");
  });
} finally {
  if (pg) {
    const no = pg.getByRole("log", { name: "Conversation" }).getByRole("button", { name: "No", exact: true });
    for (let i = 0; i < 3 && (await no.count()); i++) { await no.first().click(); qa.note("cleanup: answered No on an approval card"); await pg.waitForTimeout(800); }
  }
}
