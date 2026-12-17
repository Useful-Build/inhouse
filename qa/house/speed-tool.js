// The speed bench: a new task whose first send reads from a connected tool (Shopify, read only). A read must raise
// no approval card; any card is answered No at the end. One new task per run (speed-tool.js@1, @2).
// qa-interval: 1000
// qa-include: lib/speed-probe.js
// A 35 s gap first: the session started ahead of a new task counts one task opened per person every 30 s.
await new Promise((r) => setTimeout(r, 35000));
let pg = null;
try {
  pg = await qa.open("__TARGET__/#/chats/new");
  await pg.setViewportSize({ width: 1440, height: 900 });
  const box = pg.getByRole("textbox", { name: "Message Inhouse" });
  const card = pg.getByRole("log", { name: "Conversation" }).getByRole("button", { name: "No", exact: true });
  await qa.step("New task: boot settles, probe on", async () => {
    await qa.waitFor(box, "The composer", { timeout: 15000 });
    qa.note("probe " + await inject(pg));
    qa.note("settled, idle ms " + await settled(pg));
  });
  await qa.step("Send: a Shopify read in a new task", async () => {
    await sendOnce(pg, "tool", "QA latency tool __ARG__: using Shopify, what is the order number of the latest order? Read only, change nothing. Answer in one short line.", 60000);
    await qa.check("No approval card for a read", async () => !(await card.count()));
    await qa.hold(2500);
    await dump(pg, "tool-__ARG__");
    await qa.check("The probe saw the chat socket", async () => (await pg.evaluate(() => window.__lat.hooked)) > 0);
  });
} finally {
  if (pg) {
    const no = pg.getByRole("log", { name: "Conversation" }).getByRole("button", { name: "No", exact: true });
    for (let i = 0; i < 3 && (await no.count()); i++) { await no.first().click(); qa.note("cleanup: answered No on an approval card"); await pg.waitForTimeout(800); }
  }
}
