// H, the rest. In a chat of its own, a real model saves a Markdown and a CSV file; each previews in
// the side panel; at 1100 px the panel gives way first (the sidebar only once the panel is at its least), and back at
// 1440 the panel grows again. Needs no other flow to have run.
// qa-interval: 1000
const pg = await qa.open("__TARGET__/#/chats/new");
await pg.setViewportSize({ width: 1440, height: 900 });
const box = pg.getByRole("textbox", { name: "Message Inhouse" });
const stop = pg.getByRole("button", { name: "Stop" });
const log = pg.getByRole("log", { name: "Conversation" });
const sidebar = pg.getByRole("complementary", { name: "Sidebar" });
const panelOf = (file) => pg.getByRole("region", { name: `File: ${file}` });

await qa.step("Ask for a Markdown and a CSV file", async () => {
  await qa.waitFor(box, "The composer", { timeout: 10000 });
  await qa.fill(box, "QA check: save a small Markdown file qa-notes.md and a CSV qa-table.csv with 3 rows.", { label: "Message" });
  await qa.click(pg.getByRole("button", { name: "Send" }), "Send");
  await qa.waitFor(stop, "The agent starts", { timeout: 15000 });
  await qa.waitFor(stop, "The answer finished", { state: "hidden", timeout: 50000 });
});

for (const file of ["qa-notes.md", "qa-table.csv"]) {
  await qa.step(`${file} previews in the panel`, async () => {
    await qa.click(log.getByRole("button", { name: `Open ${file}`, exact: true }).last(), `Open ${file}`);
    await qa.waitFor(panelOf(file), `The panel shows ${file}`, { timeout: 8000 });
    // The file itself, not the panel's "Loading…" (whose text alone passed for content): a data row of the table, or the
    // note's own text. A read that failed shows "Couldn't load" with Try again, and fails here too.
    const csv = file.endsWith(".csv");
    const content = csv ? panelOf(file).getByRole("row").nth(1) : panelOf(file).getByRole("article", { name: file });
    await qa.waitFor(content, csv ? "A row of the table" : "The note's text", { timeout: 15000 });
    await qa.check("The preview has content, not Loading…", async () =>
      (await panelOf(file).getByText("Loading…").count()) === 0 && (await content.innerText()).trim().length > 0);
  });
}

let wide = null;
await qa.step("At 1100 px the panel gives way, not the sidebar", async () => {
  const panel = panelOf("qa-table.csv");
  wide = { side: (await sidebar.boundingBox()).width, panel: (await panel.boundingBox()).width };
  await pg.setViewportSize({ width: 1100, height: 800 });
  await qa.waitFor(panel, "The panel at 1100", { timeout: 5000 });
  const side = (await sidebar.boundingBox())?.width ?? 0, p = (await panel.boundingBox())?.width ?? 0;
  qa.note(`sidebar ${wide.side} -> ${side} px, panel ${wide.panel} -> ${p} px`);
  // The panel narrows first, down to its least (360 px, pane-width.ts); only a sidebar kept wider than the room left then
  // gives way, never under its own least (200 px). At the default 252 px sidebar the panel's give is enough.
  const PANEL_MIN = 360, SIDEBAR_MIN = 200;
  await qa.check("The sidebar keeps its width, or gives way only once the panel is at its least", async () =>
    Math.abs(side - wide.side) <= 4 || (Math.abs(p - PANEL_MIN) <= 2 && side >= SIDEBAR_MIN && side < wide.side));
  await qa.check("The panel is still open, narrower", async () => p > 0 && p < wide.panel);
});

await qa.step("Back at 1440 the panel grows again", async () => {
  await pg.setViewportSize({ width: 1440, height: 900 });
  await qa.waitFor(panelOf("qa-table.csv"), "The panel at 1440", { timeout: 5000 });
  const p = (await panelOf("qa-table.csv").boundingBox())?.width ?? 0;
  await qa.check("The panel is back to its width", async () => Math.abs(p - wide.panel) <= 8);
});
