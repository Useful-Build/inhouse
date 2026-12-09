// Owned by the PR sandbox (VERIFY.md §5). A draft written against house: its first sandbox run adapts the data it expects.
// G. A question card: the agent asks Red or Blue, Approvals lists the same question, answering
// Blue in the chat lets it carry on, and the answer survives a reload.
// qa-interval: 500
const pg = await qa.open("__TARGET__/#/chats/new");
await pg.setViewportSize({ width: 1440, height: 900 });
const box = pg.getByRole("textbox", { name: "Message Inhouse" });
const stop = pg.getByRole("button", { name: "Stop" });
const log = pg.getByRole("log", { name: "Conversation" });
const blue = log.getByRole("button", { name: "Blue", exact: true });
let chatUrl = "";

await qa.step("Ask the agent to ask a question", async () => {
  await qa.waitFor(box, "The composer", { timeout: 15000 });
  await qa.fill(box, "QA check: ask me a multiple choice question using your question tool, with options Red and Blue.", { label: "Message" });
  await qa.click(pg.getByRole("button", { name: "Send" }), "Send");
  await qa.waitFor(blue, "The question card", { timeout: 50000 });
  await qa.check("The card offers Red too", async () => await log.getByRole("button", { name: "Red", exact: true }).isVisible());
  chatUrl = pg.url();
});

await qa.step("Approvals lists the same question", async () => {
  await qa.click(pg.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Approvals" }), "Approvals");
  const asks = pg.getByRole("region", { name: /^Needs your answer/ });
  await qa.waitFor(asks, "Needs your answer", { timeout: 10000 });
  await qa.check("It holds the Red or Blue question", async () => (await asks.getByRole("group").filter({ has: pg.getByRole("button", { name: "Blue", exact: true }) }).count()) > 0);
});

await qa.step("Answer Blue in the chat", async () => {
  await pg.goBack();
  await qa.waitFor(blue, "Back in the chat", { timeout: 10000 });
  await qa.check("Back on the same chat", async () => pg.url() === chatUrl);
  await qa.click(blue, "Blue");
  await qa.waitFor(log.getByText("You answered: Blue"), "The card shows the answer", { timeout: 10000 });
  await qa.waitFor(stop, "The agent carries on and finishes", { state: "hidden", timeout: 45000 });
});

await qa.step("Reload keeps the answered question", async () => {
  await pg.reload();
  await qa.waitFor(log.getByText("You answered: Blue"), "The answered card after reload", { timeout: 15000 });
  await qa.check("No option buttons are left on it", async () => !(await blue.count()));
});
