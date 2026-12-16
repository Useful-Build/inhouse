// UI polish 3's helper crew on a real turn (adapted from qa/house/chat-working-notes.js, whose "2 helpers: <names>" and
// "Worked for Ns · 2 helpers" checks predate the redesign). While helpers work, the status line says "Inhouse asked
// 2 helpers to look into this" (then "1 of 2 helpers have reported back"), over one row per helper, each with its own
// character (svg[data-face]). The finished steps row says "2 helpers looked into it" with the crew's still characters
// and the check; opened, each helper's row says what it found or "Done". Survives a reload. A sampler reads the status
// line's words every 150 ms so the plain working words are caught even when they pass quickly.
// qa-interval: 500
const pg = await qa.open("__TARGET__/#/chats/new");
await pg.setViewportSize({ width: 1440, height: 900 });
const box = pg.getByRole("textbox", { name: "Message Inhouse" });
const stop = pg.getByRole("button", { name: "Stop" });
const log = pg.getByRole("log", { name: "Conversation" });
const ASK = "QA check: use two helpers at the same time: one finds why refunds changed last week, the other finds our top product last week. Then answer in two sentences.";

await qa.step("Ask a question that needs two helpers", async () => {
  await qa.waitFor(box, "The composer", { timeout: 10000 });
  await qa.fill(box, ASK, { label: "Message" });
  await pg.evaluate(() => {
    const S = (window.__qaLine = { words: [], rows: 0, faces: 0 });
    S.timer = setInterval(() => {
      const st = [...document.querySelectorAll("[data-thinking]")].at(-1);
      if (st) {
        const w = `${st.getAttribute("data-status")}: ${st.innerText.replace(/\s+/g, " ").replace(/expand_(more|less)/g, "").trim().slice(0, 90)}`;
        if (S.words.at(-1) !== w) S.words.push(w);
        const rows = st.querySelectorAll("li[data-helper]");
        S.rows = Math.max(S.rows, rows.length);
        S.faces = Math.max(S.faces, [...rows].filter((r) => r.querySelector("svg[data-face]")).length);
      }
    }, 150);
  });
  await qa.click(pg.getByRole("button", { name: "Send" }), "Send");
  await qa.waitFor(stop, "The turn starts", { timeout: 15000 });
});

await qa.step("While they work: the line names the helpers, a row each with a character", async () => {
  const line = log.locator('[data-status="helpers"]').last();
  await qa.waitFor(line, "The helpers' line", { timeout: 45000 });
  // Helpers start a moment apart: wait for the second row before reading the line.
  await qa.waitFor(line.locator("li[data-helper]").nth(1), "A second helper's row", { timeout: 15000 });
  const said = (await line.locator("[data-helpers-head]").innerText()).replace(/\s+/g, " ").replace(/expand_(more|less)/, "").trim();
  qa.note(`status line: ${said}`);
  await qa.check("It says Inhouse asked N helpers, or N of M reported back", async () =>
    /^(Inhouse asked \d+ helpers to look into this|\d+ of \d+ helpers have reported back|Everyone reported back)/.test(said));
  const rows = line.locator("li[data-helper]");
  await qa.check("At least two helper rows", async () => (await rows.count()) >= 2);
  await qa.check("Each row has its own character", async () => (await line.locator("li[data-helper] svg[data-face]").count()) >= (await rows.count()));
  await qa.check("Each row names its helper", async () => (await line.locator("li[data-helper] [data-helper-name]").allInnerTexts()).every((t) => t.trim().length > 0));
});

await qa.step("The turn finishes: the steps row says the helpers looked into it", async () => {
  await qa.waitFor(stop, "The answer finished", { state: "hidden", timeout: 60000 });
  const S = await pg.evaluate(() => { clearInterval(window.__qaLine.timer); return window.__qaLine; });
  qa.note(`line words seen: ${S.words.join(" | ")}`);
  qa.note(`most rows ${S.rows}, with a face ${S.faces}`);
  await qa.check("The line used plain words (Getting started / Thinking / a step / helpers)", async () =>
    S.words.some((w) => /Getting started|Thinking|Writing your answer|helpers/.test(w)));
  const row = log.locator("[data-steps]").last();
  const label = (await row.innerText()).replace(/\s+/g, " ").replace(/chevron_right|expand_more/g, "").trim();
  qa.note(`steps row: ${label}`);
  await qa.check("It says N helpers looked into it", async () => /^\d+ helpers looked into it/.test(label));
  await qa.check("The crew's characters stand in the row", async () => (await row.locator("[data-crew] svg[data-face]").count()) >= 2);
  await qa.check("An answer card follows", async () => (await log.locator("[data-answer-card]").last().innerText()).trim().length > 40);
});

await qa.step("Opened, each helper says what it found or Done", async () => {
  const btn = log.getByRole("button", { name: /helpers looked into it/ }).last();
  if ((await btn.getAttribute("aria-expanded")) !== "true") await qa.click(btn, "Open the steps");
  const rows = log.locator("[data-steps]").last().locator("li[data-helper]");
  await qa.waitFor(rows.first(), "The helper rows", { timeout: 10000 });
  const texts = (await rows.allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
  qa.note(`helper rows: ${texts.map((t) => t.slice(0, 110)).join(" || ")}`);
  await qa.check("Each row is done or failed, none still working", async () =>
    (await rows.evaluateAll((ls) => ls.map((l) => l.getAttribute("data-helper")))).every((s) => s === "done" || s === "failed"));
  await qa.check("Each row has a second line (a finding, Done or Didn't finish)", async () => texts.every((t) => t.length > 8));
  // A frame the server can no longer read turns every finding into "Done": one real finding proves it still reads them.
  await qa.check("At least one row says what its helper found", async () => texts.some((t) => !/\bDone\b|Didn.t finish/.test(t)));
  await qa.check("No raw markup or internal hand-back text in a row", async () => texts.every((t) => !/<\/?[a-z-]+>|\[Subagent|hand-back/i.test(t)));
  await qa.check("Each row has its character", async () =>
    (await rows.evaluateAll((ls) => ls.every((l) => l.querySelector("svg[data-face]")))));
});

await qa.step("Reload keeps the crew and its words", async () => {
  await pg.reload();
  await qa.waitFor(log.locator("[data-steps]").last(), "The steps row after reload", { timeout: 15000 });
  const label = (await log.locator("[data-steps]").last().innerText()).replace(/\s+/g, " ").replace(/chevron_right|expand_more/g, "").trim();
  qa.note(`after reload: ${label}`);
  await qa.check("Still N helpers looked into it", async () => /^\d+ helpers looked into it/.test(label));
  await qa.check("Still the crew's characters", async () => (await log.locator("[data-steps]").last().locator("[data-crew] svg[data-face]").count()) >= 2);
});

await qa.step("A later reload (8 s on): the crew and its words", async () => {
  await qa.hold(8000);
  await pg.reload();
  await qa.waitFor(log.locator("[data-steps]").last(), "The steps row after a later reload", { timeout: 15000 });
  await qa.hold(1000);
  const label = (await log.locator("[data-steps]").last().innerText()).replace(/\s+/g, " ").replace(/chevron_right|expand_more/g, "").trim();
  qa.note(`after a later reload: ${label}`);
  await qa.check("N helpers looked into it, with the crew", async () =>
    /^\d+ helpers looked into it/.test(label) && (await log.locator("[data-steps]").last().locator("[data-crew] svg[data-face]").count()) >= 2);
});
