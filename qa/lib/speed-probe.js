// In-page send probe (read-only, in memory only; no storage, cookie or token is read).
// It records, on the page's own clock: the Send button's pointerdown, every chat-socket message's
// arrival (type, turn id, seq, live state, text LENGTH only; the timing record on turn.finished,
// which is numbers only), every message the page sends on the socket (type only), the `ih:` marks
// and the resource timing of /api/ requests. Not a flow: qa/run.mjs puts it in front of a flow that says
// `qa-include: lib/speed-probe.js`. qa/speed-check.mjs reads what `dump` notes.
const PROBE = `(() => {
  if (window.__lat) return "already hooked=" + window.__lat.hooked;
  try { performance.setResourceTimingBufferSize(4000); } catch {}
  const L = window.__lat = { origin: performance.timeOrigin, injectedAt: Math.round(performance.now()), ws: [], input: [], labels: [], hooked: 0 };
  const hook = (ws) => {
    if (ws.__latHooked) return; ws.__latHooked = true; L.hooked++;
    ws.addEventListener("message", (e) => {
      if (typeof e.data !== "string" || e.data[0] !== "{") return;
      let m; try { m = JSON.parse(e.data); } catch { return; }
      const t = Math.round(performance.now() * 10) / 10;
      if (m.type === "frame") {
        const ev = (m.frame && m.frame.event) || {};
        const rec = { t, k: "frame", type: ev.type, turnId: ev.turnId, seq: m.frame.seq, runId: m.frame.runId || ev.runId };
        if (ev.type === "part") { rec.part = ev.part && ev.part.type; rec.len = ev.part && typeof ev.part.text === "string" ? ev.part.text.length : undefined; }
        if (ev.type === "step") { rec.tool = ev.tool; rec.app = ev.app; }
        if (ev.type === "turn.started") rec.model = ev.model;
        if (ev.type === "turn.finished") { rec.outcome = ev.outcome; rec.timing = ev.timing; }
        if (ev.type === "turn.cancelled") rec.why = ev.why;
        if (ev.type === "notice") rec.code = ev.code;
        L.ws.push(rec);
      } else if (m.type === "live") {
        for (const f of m.frames || []) L.ws.push({ t, k: "live", kind: f.kind, state: f.state, turnId: f.turnId, offset: f.offset, len: f.text ? f.text.length : undefined });
      } else if (m.type === "attached" || m.type === "run.started" || m.type === "refused") {
        L.ws.push({ t, k: m.type, runId: m.runId, live: m.live, lastSeq: m.lastSeq });
      }
    });
  };
  const send = WebSocket.prototype.send;
  WebSocket.prototype.send = function (d) {
    hook(this);
    if (typeof d === "string" && d[0] === "{") { try { const m = JSON.parse(d); L.ws.push({ t: Math.round(performance.now() * 10) / 10, k: "out", type: m.type, runId: m.runId }); } catch {} }
    return send.call(this, d);
  };
  for (const ty of ["pointerdown", "keydown"]) addEventListener(ty, (e) => {
    const b = e.target && e.target.closest ? e.target.closest("button") : null;
    const name = b ? (b.getAttribute("aria-label") || b.textContent || "").trim().slice(0, 30) : (e.target && e.target.tagName) || "";
    if (ty === "keydown" && e.key !== "Enter") return;
    L.input.push({ ty, t: Math.round(e.timeStamp * 10) / 10, on: name });
  }, true);
  window.__latMark = (label) => L.labels.push({ label, t: Math.round(performance.now() * 10) / 10, epoch: Date.now() });
  window.__latDump = () => JSON.stringify({
    ...L, end: Math.round(performance.now()), epochEnd: Date.now(), hash: location.hash,
    marks: performance.getEntriesByType("mark").filter((m) => m.name.startsWith("ih:")).map((m) => ({ n: m.name, t: Math.round(m.startTime * 10) / 10 })),
    res: performance.getEntriesByType("resource").filter((r) => r.name.includes("/api/")).map((r) => ({ n: r.name.replace(location.origin, "").replace(/\\?.*$/, "?").slice(0, 90), s: Math.round(r.startTime), d: Math.round(r.duration), req: Math.round(r.requestStart), ttfb: Math.round(r.responseStart), end: Math.round(r.responseEnd), proto: r.nextHopProtocol, conn: Math.round(r.connectEnd - r.connectStart) })),
  });
  return "ok";
})()`;
async function inject(pg) {
  for (let i = 0; i < 100; i++) { try { const r = await pg.evaluate(PROBE); if (r) return r; } catch (e) {} }
  throw new Error("probe not injected");
}
async function lat(pg, label) { await pg.evaluate((l) => window.__latMark && window.__latMark(l), label); }
// Notes the probe's dump. A page that closed or went elsewhere (a sign-in redirect) has none: nothing is noted, so an
// earlier dump stays the flow's and the error that brought us here isn't covered by a second one.
async function dump(pg, label) {
  let j;
  try { j = await pg.evaluate(() => window.__latDump && window.__latDump()); } catch (e) { qa.note("no probe dump: the page is gone"); return; }
  if (typeof j === "string") qa.note("LAT " + label + " " + j); else qa.note("no probe dump: the page has no probe");
}
// The boot's own requests have settled: no /api/ request started in the last `quiet` ms.
async function settled(pg, quiet = 2500, max = 25000) {
  const t0 = Date.now();
  for (;;) {
    const idle = await pg.evaluate(() => { const r = performance.getEntriesByType("resource").filter((x) => x.name.includes("/api/")); const last = r.reduce((m, x) => Math.max(m, x.responseEnd || x.startTime), 0); return performance.now() - last; });
    if (idle > quiet || Date.now() - t0 > max) return Math.round(idle);
    await qa.hold(500);
  }
}
// Whether the probe has seen a turn end since this send's click.
async function ended(pg, label) {
  return pg.evaluate((l) => {
    const L = window.__lat; let at = -1;
    for (const x of L.labels) if (x.label === "click:" + l) at = x.t;
    return at >= 0 && L.ws.some((w) => w.t >= at && w.k === "frame" && w.type === "turn.finished");
  }, label);
}
// One send: fill, click Send, wait for the answer to start and to finish. Whatever happens, the probe's dump so far is
// noted under `run` (the flow's label): a send that hangs, or a flow cut short after it, still leaves what was measured
// for the judge, which takes the last dump of a label.
async function sendOnce(pg, run, label, text, finishMs = 60000) {
  const box = pg.getByRole("textbox", { name: "Message Inhouse" });
  const stop = pg.getByRole("button", { name: "Stop" });
  try {
    // Marked before the message is typed: a send that never got as far as the press still shows in the dump, as a
    // send with no press, and fails the run (times are taken from the press itself, never from this mark).
    await lat(pg, "click:" + label);
    await qa.fill(box, text, { label: "Message" });
    await qa.click(pg.getByRole("button", { name: "Send" }), "Send");
    await qa.waitFor(stop, "The answer starts (" + label + ")", { timeout: 25000 });
    await qa.waitFor(stop, "The answer finished (" + label + ")", { state: "hidden", timeout: finishMs });
    await lat(pg, "done:" + label);
    // The turn's end event (with its timing record) lands with the Stop button going, or just after: wait for it.
    for (let i = 0; i < 10 && !(await ended(pg, label)); i++) await qa.hold(300);
  } finally {
    await dump(pg, run);
  }
}
