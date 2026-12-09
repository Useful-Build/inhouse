// H at 1440. A real model saves an HTML file: it opens by itself, once, in the side panel to the
// right of the chat, with its header buttons and the resize line between them.
// qa-interval: 1000
const pg = await qa.open("__TARGET__/#/chats/new");
await pg.setViewportSize({ width: 1440, height: 900 });
const box = pg.getByRole("textbox", { name: "Message Inhouse" });
const stop = pg.getByRole("button", { name: "Stop" });
const panel = pg.getByRole("region", { name: "File: qa-dashboard.html" });
const panels = pg.getByRole("region", { name: /^File: / });

await qa.step("Ask for an HTML dashboard file", async () => {
  await qa.waitFor(box, "The composer", { timeout: 10000 });
  await qa.fill(box, "QA check: make a small HTML dashboard file named qa-dashboard.html with a title and a simple table of 3 rows, and save it.", { label: "Message" });
  await qa.click(pg.getByRole("button", { name: "Send" }), "Send");
  await qa.waitFor(stop, "The agent starts", { timeout: 15000 });
});

await qa.step("The file opens by itself in the side panel", async () => {
  await qa.waitFor(panel, "The side panel with qa-dashboard.html", { timeout: 55000 });
  await qa.check("The panel sits to the right of the chat", async () => {
    const p = await panel.boundingBox(), c = await pg.getByRole("log", { name: "Conversation" }).boundingBox();
    return !!p && !!c && p.x >= c.x + c.width - 1;
  });
});

await qa.step("The panel's header and resize line", async () => {
  for (const name of ["Full screen", "Download qa-dashboard.html", "Close"]) {
    await qa.check(`Header has ${name}`, async () => await panel.getByRole("button", { name, exact: true }).isVisible());
  }
  const line = pg.getByRole("separator", { name: "Resize panel" });
  await qa.check("A resize line sits between chat and panel", async () => await line.isVisible());
  await line.hover(); // the reel shows its hover look: soft, not a hard dark bar
  await qa.waitFor(stop, "The answer finished", { state: "hidden", timeout: 15000 });
  await qa.check("It opened once: one panel after the answer", async () => (await panels.count()) === 1);
});
