// A. A new chat: the answer streams in, finishes, and is still there after a reload.
// qa-interval: 500
const pg = await qa.open("__TARGET__/#/chats/new");
await pg.setViewportSize({ width: 1440, height: 900 });
const box = pg.getByRole("textbox", { name: "Message Inhouse" });
const stop = pg.getByRole("button", { name: "Stop" });
const log = pg.getByRole("log", { name: "Conversation" });
const ASK = "QA check: in two sentences, what can you help me with here?";

await qa.step("Send a question in a new chat", async () => {
  await qa.waitFor(box, "The composer", { timeout: 15000 });
  await qa.fill(box, ASK, { label: "Message" });
  await qa.click(pg.getByRole("button", { name: "Send" }), "Send");
  await qa.waitFor(stop, "The answer starts", { timeout: 20000 });
  await qa.check("The question shows in the conversation", async () => (await log.innerText()).includes(ASK));
  await qa.check("The chat has its own address", async () => /#\/chats\/(?!new)[^/]+$/.test(pg.url()));
});

await qa.step("The answer finishes", async () => {
  await qa.waitFor(stop, "The answer finished", { state: "hidden", timeout: 75000 });
  await qa.check("Send is back", async () => await pg.getByRole("button", { name: "Send" }).isVisible());
  await qa.check("An answer follows the question", async () => {
    const text = await log.innerText();
    return text.length - (text.indexOf(ASK) + ASK.length) > 60;
  });
  await qa.check("No error shows in the conversation", async () => !(await log.getByText(/something went wrong|couldn.t answer/i).count()));
});

await qa.step("Reload keeps the chat", async () => {
  const url = pg.url();
  await pg.reload();
  await qa.waitFor(log, "The conversation after reload", { timeout: 15000 });
  await qa.check("Same chat address", async () => pg.url() === url);
  await qa.check("The question and answer are still there", async () => {
    const text = await log.innerText();
    return text.includes(ASK) && text.length - (text.indexOf(ASK) + ASK.length) > 60;
  });
});
