// The speed bench, on demand: a follow-up in a task that sat idle for 15 minutes or more (its kept session gone), then
// one more right after its answer. The @arg is the task's id: a speed-chat.js run notes it ("TASK <id>") and
// qa/speed-check.mjs prints the command. Run it 15 minutes or more after that run, with nothing else sent meanwhile.
// qa-interval: 1000
// qa-include: lib/speed-probe.js
// A 35 s wait first: the session started ahead for an opened task counts one task opened per person every 30 s.
// qa-gap: 35000
const pg = await qa.open("__TARGET__/#/chats/__ARG__");
await pg.setViewportSize({ width: 1440, height: 900 });
const box = pg.getByRole("textbox", { name: "Message Inhouse" });
await qa.step("The idle task opens, boot settles, probe on", async () => {
  await qa.waitFor(box, "The composer", { timeout: 15000 });
  await qa.waitFor(pg.getByRole("log", { name: "Conversation" }), "The conversation", { timeout: 15000 });
  qa.note("probe " + await inject(pg));
  qa.note("settled, idle ms " + await settled(pg));
});
await qa.step("Send: a follow-up after 15 minutes idle", async () => {
  await sendOnce(pg, "idle-__ARG__", "idle", "QA latency: reply with only the word back.", 30000);
});
await qa.step("Send: a follow-up right after it", async () => {
  await qa.hold(500);
  await sendOnce(pg, "idle-__ARG__", "warm-after-idle", "QA latency: reply with only the word fourth.", 20000);
  await qa.check("The probe saw the chat socket", async () => (await pg.evaluate(() => window.__lat.hooked)) > 0);
});
