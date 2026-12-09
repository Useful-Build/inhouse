// Owned by the PR sandbox (VERIFY.md §5). A draft written against house: its first sandbox run adapts the data it expects.
// H, continued. In the dashboard chat side-panel-files.js made: a Markdown and a CSV file each
// preview in the panel; at 1100 px the sidebar keeps its width and the panel gives way, and back
// at 1440 the panel grows again. Run it after side-panel-files.js.
// qa-interval: 1000
const pg = await qa.open("__TARGET__/#/today");
await pg.setViewportSize({ width: 1440, height: 900 });
const box = pg.getByRole("textbox", { name: "Message Inhouse" });
const stop = pg.getByRole("button", { name: "Stop" });
const log = pg.getByRole("log", { name: "Conversation" });
const sidebar = pg.getByRole("complementary", { name: "Sidebar" });
const panelOf = (file) => pg.getByRole("region", { name: `File: ${file}` });

await qa.step("Open the dashboard chat", async () => {
  const chat = pg.getByRole("group", { name: "Recent chats" }).getByRole("button", { name: /^QA check: make a small HTML dashboard/ }).first();
  await qa.waitFor(chat, "The dashboard chat in Recent chats", { timeout: 15000 });
  await qa.click(chat, "The dashboard chat");
  await qa.waitFor(box, "The chat", { timeout: 10000 });
});

await qa.step("Ask for a Markdown and a CSV file", async () => {
  await qa.fill(box, "QA check: also save a small Markdown file qa-notes.md and a CSV qa-table.csv with 3 rows.", { label: "Message" });
  await qa.click(pg.getByRole("button", { name: "Send" }), "Send");
  await qa.waitFor(stop, "The agent starts", { timeout: 20000 });
  await qa.waitFor(stop, "The answer finished", { state: "hidden", timeout: 60000 });
});

for (const file of ["qa-notes.md", "qa-table.csv"]) {
  await qa.step(`${file} previews in the panel`, async () => {
    await qa.click(log.getByRole("button", { name: `Open ${file}`, exact: true }).last(), `Open ${file}`);
    await qa.waitFor(panelOf(file), `The panel shows ${file}`, { timeout: 10000 });
    await qa.check("The preview has content", async () => (await panelOf(file).innerText()).replace(/\s+/g, " ").length > file.length + 20);
  });
}

let wide = null;
await qa.step("At 1100 px the panel gives way, not the sidebar", async () => {
  const panel = panelOf("qa-table.csv");
  wide = { side: (await sidebar.boundingBox()).width, panel: (await panel.boundingBox()).width };
  await pg.setViewportSize({ width: 1100, height: 800 });
  await qa.hold(1200);
  const side = (await sidebar.boundingBox())?.width ?? 0, p = (await panel.boundingBox())?.width ?? 0;
  qa.note(`sidebar ${wide.side} -> ${side} px, panel ${wide.panel} -> ${p} px`);
  await qa.check("The sidebar keeps its normal width", async () => Math.abs(side - wide.side) <= 4);
  await qa.check("The panel is still open, narrower", async () => p > 0 && p < wide.panel);
});

await qa.step("Back at 1440 the panel grows again", async () => {
  await pg.setViewportSize({ width: 1440, height: 900 });
  await qa.hold(1200);
  const p = (await panelOf("qa-table.csv").boundingBox())?.width ?? 0;
  await qa.check("The panel is back to its width", async () => Math.abs(p - wide.panel) <= 8);
});
