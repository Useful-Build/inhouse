// The speed bench's main journey (qa/README.md "Speed bench"): a brand-new task's first send, two follow-ups right
// after each answer, then a Shopify read as a follow-up (read only). qa/speed-check.mjs reads the probe's dump and
// judges each send against qa/speed-budgets.json. One new task per run (speed-chat.js@1 ... @4).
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
  await qa.step("Send 1: a brand-new task", async () => {
    await sendOnce(pg, "new", "QA latency __ARG__: reply with only the word ready.", 30000);
    await qa.check("The task has its own address", async () => /#\/chats\/(?!new)[^/]+$/.test(await pg.evaluate(() => location.hash)));
  });
  await qa.step("Send 2: a follow-up right after the answer", async () => {
    await qa.hold(1500);
    await sendOnce(pg, "warm1", "QA latency __ARG__: reply with only the word again.", 20000);
  });
  await qa.step("Send 3: a second follow-up", async () => {
    await qa.hold(1500);
    await sendOnce(pg, "warm2", "QA latency __ARG__: reply with only the word third.", 20000);
  });
  await qa.step("Send 4: a Shopify read as a follow-up", async () => {
    await qa.hold(1500);
    await sendOnce(pg, "tool-warm", "QA latency __ARG__: using Shopify, what is the order number of the latest order? Read only, change nothing. Answer in one short line.", 40000);
    await qa.check("No approval card for a read", async () => !(await card.count()));
    await qa.hold(2500);
    // The task's id, for the idle run later (speed-idle.js@<id>).
    qa.note("TASK " + (await pg.evaluate(() => location.hash)).replace(/^#\/chats\//, ""));
    await dump(pg, "chat-__ARG__");
    await qa.check("The probe saw the chat socket", async () => (await pg.evaluate(() => window.__lat.hooked)) > 0);
  });
} finally {
  if (pg) {
    const no = pg.getByRole("log", { name: "Conversation" }).getByRole("button", { name: "No", exact: true });
    for (let i = 0; i < 3 && (await no.count()); i++) { await no.first().click(); qa.note("cleanup: answered No on an approval card"); await pg.waitForTimeout(800); }
  }
}
