// H at 1440. A real model saves an HTML file: it opens by itself, once, in the side panel to the
// right of the chat, with its header buttons and the resize line between them, and the panel shows
// the page itself (its frame's own text and table), so a blank panel fails.
// qa-interval: 1000
const pg = await qa.open("__TARGET__/#/chats/new");
await pg.setViewportSize({ width: 1440, height: 900 });
const box = pg.getByRole("textbox", { name: "Message Inhouse" });
const stop = pg.getByRole("button", { name: "Stop" });
const panel = pg.getByRole("region", { name: "File: qa-dashboard.html" });
const panels = pg.getByRole("region", { name: /^File: / });

await qa.step("Ask for an HTML dashboard file", async () => {
  await qa.waitFor(box, "The composer", { timeout: 8000 });
  await qa.fill(box, "QA check: make a small HTML dashboard file named qa-dashboard.html with a title and a simple table of 3 rows, and save it.", { label: "Message" });
  await qa.click(pg.getByRole("button", { name: "Send" }), "Send");
  await qa.waitFor(stop, "The agent starts", { timeout: 15000 });
});

await qa.step("The file opens by itself in the side panel", async () => {
  await qa.waitFor(panel, "The side panel with qa-dashboard.html", { timeout: 45000 });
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
  await qa.waitFor(stop, "The answer finished", { state: "hidden", timeout: 10000 });
  await qa.check("It opened once: one panel after the answer", async () => (await panels.count()) === 1);
});

await qa.step("The panel shows the page itself", async () => {
  const frame = panel.locator("iframe");
  await qa.waitFor(frame, "The page's frame", { timeout: 5000 });
  // The frame is sandboxed with an opaque origin; Aside still reads into it. Poll up to 15 s.
  let first = null;
  for (const end = Date.now() + 15000; Date.now() < end && !first;) {
    const f = await (await frame.elementHandle())?.contentFrame();
    first = f ? await f.evaluate(() => (document.querySelectorAll("tr").length >= 4 && document.body.innerText.trim().split("\n")[0]) || null).catch(() => null) : null;
    if (!first) await qa.hold(500);
  }
  if (first) qa.note(`the page starts: ${first.slice(0, 80)}`);
  await qa.check("The page renders: a title line and a table of 3 rows", async () => !!first);
  await qa.check("The frame is shown, not held back while loading", async () => await frame.isVisible());
  await qa.check("No 'Couldn't load the preview'", async () => !(await panel.getByText(/Couldn.t load the preview/).count()));
});
