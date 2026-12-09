// A. A real model answer: a new chat's answer streams in, finishes, and is still there after a
// reload. This is the one real-answer check; the other chat flows check their own feature.
// qa-interval: 500
const pg = await qa.open("__TARGET__/#/chats/new");
await pg.setViewportSize({ width: 1440, height: 900 });
const box = pg.getByRole("textbox", { name: "Message Inhouse" });
const stop = pg.getByRole("button", { name: "Stop" });
const log = pg.getByRole("log", { name: "Conversation" });
const ASK = "QA check: in two sentences, what can you help me with here?";
const answered = async () => { const t = await log.innerText(); return t.includes(ASK) && t.length - (t.indexOf(ASK) + ASK.length) > 60; };

await qa.step("Send a question in a new chat", async () => {
  await qa.waitFor(box, "The composer", { timeout: 10000 });
  await qa.fill(box, ASK, { label: "Message" });
  await qa.click(pg.getByRole("button", { name: "Send" }), "Send");
  await qa.waitFor(stop, "The answer starts", { timeout: 15000 });
  await qa.check("The chat has its own address", async () => /#\/chats\/(?!new)[^/]+$/.test(pg.url()));
});

await qa.step("The answer finishes", async () => {
  await qa.waitFor(stop, "The answer finished", { state: "hidden", timeout: 50000 });
  await qa.check("An answer follows the question", answered);
  await qa.check("No error shows in the conversation", async () => !(await log.getByText(/something went wrong|couldn't answer/i).count()));
});

await qa.step("Reload keeps the chat", async () => {
  // Read the address from the page: Aside's pg.url() drops the #route after a reload.
  const hash = () => pg.evaluate(() => location.hash);
  const before = await hash();
  await pg.reload();
  await qa.waitFor(log, "The conversation after reload", { timeout: 10000 });
  // The answer renders after the log does; its steps line means it's there.
  await qa.waitFor(log.getByRole("button", { name: /\d+ steps?/ }).last(), "The answer after reload", { timeout: 10000 });
  await qa.check("Same chat address", async () => (await hash()) === before);
  await qa.check("The question and answer are still there", answered);
});
