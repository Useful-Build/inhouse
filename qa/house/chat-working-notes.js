// A real turn that writes a note, then works with two helpers. While it works, the note wears the answer card's look
// from its first word and never turns quiet mid-turn (#1890: one colour for the agent's words, notes included); the
// status line names both helpers; at the end there's one reply card, the note folds into the steps, and the steps row
// says "Worked for Ns · 2 helpers". A sampler in the page reads each note's look every 100 ms, since a check after the
// fact can't see a look that came and went.
// qa-interval: 500
const pg = await qa.open("__TARGET__/#/chats/new");
await pg.setViewportSize({ width: 1440, height: 900 });
const box = pg.getByRole("textbox", { name: "Message Inhouse" });
const stop = pg.getByRole("button", { name: "Stop" });
const log = pg.getByRole("log", { name: "Conversation" });
const ASK = "QA check: first tell me in one short sentence what you're about to do. Then use two helpers at the same time: one looks up my three newest orders, the other finds my best-selling product this week. Then answer in two sentences.";
// How long a live note may look quiet (no card fill): a sample or two while it first draws, never a colour change mid-turn.
const QUIET_MS = 300;

await qa.step("Ask for a note first, then two helpers at once", async () => {
  await qa.waitFor(box, "The composer", { timeout: 10000 });
  await qa.fill(box, ASK, { label: "Message" });
  // Every 100 ms: each note of the newest turn, by its part id, with its words and the longest run of the card's look.
  await pg.evaluate(() => {
    const S = (window.__qaNotes = { notes: {}, ticks: 0 });
    S.timer = setInterval(() => {
      S.ticks++;
      const turn = [...(document.querySelector('[role="log"]')?.querySelectorAll("[data-answer], [data-pending-turn]") ?? [])].at(-1);
      if (!turn) return;
      const now = performance.now(), seen = new Set();
      for (const n of turn.querySelectorAll("[data-note]")) {
        const id = n.getAttribute("data-part-id");
        seen.add(id);
        const r = (S.notes[id] ??= { text: "", maxCardMs: 0, maxQuietMs: 0, since: null, quietSince: null });
        r.text = n.innerText.trim().slice(0, 200) || r.text;
        if (getComputedStyle(n).backgroundColor !== "rgba(0, 0, 0, 0)") { r.since ??= now; r.maxCardMs = Math.max(r.maxCardMs, now - r.since); r.quietSince = null; }
        else { r.since = null; r.quietSince ??= now; r.maxQuietMs = Math.max(r.maxQuietMs, now - r.quietSince); }
      }
      for (const id in S.notes) if (!seen.has(id)) S.notes[id].since = S.notes[id].quietSince = null;
    }, 100);
  });
  await qa.click(pg.getByRole("button", { name: "Send" }), "Send");
  await qa.waitFor(stop, "The turn starts", { timeout: 15000 });
});

await qa.step("While the helpers work, the status line names both", async () => {
  const line = log.getByRole("button", { name: /^2 helpers: [^,]+, / });
  await qa.waitFor(line, "2 helpers: <name>, <name>", { timeout: 40000 });
  const said = (await line.innerText()).replace(/\s+/g, " ").replace(/expand_more/, "").trim();
  qa.note(`status line: ${said}`);
  await qa.check("Each helper by its own name, with the task's time", async () => /^2 helpers: \S.+, \S.+ · \d+s$/.test(said));
});

let interim = [];
await qa.step("It finishes; each note wore the answer card's look while live", async () => {
  await qa.waitFor(stop, "The answer finished", { state: "hidden", timeout: 50000 });
  const S = await pg.evaluate(() => { clearInterval(window.__qaNotes.timer); const { notes, ticks } = window.__qaNotes; return { notes, ticks }; });
  const turn = log.locator("[data-answer]").last();
  // A live part's id can change once it's stored, so a note is told from the answer by its words: one whose start isn't
  // in the reply card is a note before the answer.
  const flat = (t) => t.replace(/\s+/g, " ").trim();
  const reply = flat(await turn.locator("[data-answer-card]").last().innerText().catch(() => ""));
  interim = Object.values(S.notes).filter((n) => n.text && !reply.includes(flat(n.text).slice(0, 40)));
  qa.note(`${S.ticks} samples; notes before the answer: ${interim.map((n) => `"${n.text.slice(0, 50)}" (card look ${Math.round(n.maxCardMs)} ms, quiet ${Math.round(n.maxQuietMs)} ms)`).join("; ") || "none"}`);
  await qa.check("The agent wrote a note before its tools (else this can't tell)", async () => interim.length >= 1);
  await qa.check(`Each note wore the card's look, never quiet over ${QUIET_MS} ms`, async () => interim.every((n) => n.maxCardMs > 0 && n.maxQuietMs <= QUIET_MS));
  await qa.check("One reply card, and no note left outside the steps", async () =>
    (await turn.locator("[data-answer-card]").count()) === 1 && (await turn.locator("[data-note]").count()) === 0);
});

await qa.step("The steps row folds the helpers and holds the note", async () => {
  const worked = log.getByRole("button", { name: /^Worked\b/ }).last();
  const label = (await worked.innerText()).replace(/\s+/g, " ").replace(/chevron_right/, "").trim();
  qa.note(`steps row: ${label}`);
  await qa.check("It says Worked for Ns · 2 helpers", async () => /^Worked for \d+s · 2 helpers$/.test(label));
  if ((await worked.getAttribute("aria-expanded")) !== "true") await qa.click(worked, "Open the steps");
  const steps = log.locator("[data-steps]").last();
  // The steps' list draws once the row opens (it may read the trace first): wait for the note's words there.
  const start = (interim[0]?.text ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
  if (start) await qa.waitFor(steps.getByText(start, { exact: false }).first(), "The note in the steps", { timeout: 8000 });
  await qa.check("Every note sits in the steps", async () => {
    const t = (await steps.innerText()).replace(/\s+/g, " ");
    return interim.length > 0 && interim.every((n) => t.includes(n.text.replace(/\s+/g, " ").trim().slice(0, 40)));
  });
});
