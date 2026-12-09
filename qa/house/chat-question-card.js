// G. A question card from the real model: the agent asks Red or Blue, Approvals lists the same
// question, answering Blue in the chat lets it carry on, and the answer survives a reload. Whatever
// happens, the finally answers a question still waiting, so none is left on Approvals.
// qa-interval: 500
let pg = null, chatHash = "";

try {
  pg = await qa.open("__TARGET__/#/chats/new");
  await pg.setViewportSize({ width: 1440, height: 900 });
  const box = pg.getByRole("textbox", { name: "Message Inhouse" });
  const stop = pg.getByRole("button", { name: "Stop" });
  const log = pg.getByRole("log", { name: "Conversation" });
  const blue = log.getByRole("button", { name: "Blue", exact: true });
  // Aside's pg.url() can drop the #route, so the page's own hash is the chat's address.
  const hash = () => pg.evaluate(() => location.hash);

  await qa.step("Ask the agent to ask a question", async () => {
    await qa.waitFor(box, "The composer", { timeout: 10000 });
    await qa.fill(box, "QA check: ask me a multiple choice question using your question tool, with options Red and Blue.", { label: "Message" });
    await qa.click(pg.getByRole("button", { name: "Send" }), "Send");
    await qa.waitFor(blue, "The question card", { timeout: 30000 });
    await qa.check("The card offers Red too", async () => await log.getByRole("button", { name: "Red", exact: true }).isVisible());
    chatHash = await hash();
  });

  await qa.step("Approvals lists the same question", async () => {
    // The row's name changes when it carries a count ("1 waiting"), so match its text.
    await qa.click(pg.getByRole("navigation", { name: "Main" }).getByRole("button").filter({ hasText: "Approvals" }), "Approvals");
    const asks = pg.getByRole("region", { name: /^Needs your answer/ });
    await qa.waitFor(asks, "Needs your answer", { timeout: 8000 });
    await qa.check("It holds the Red or Blue question", async () => (await asks.getByRole("group").filter({ has: pg.getByRole("button", { name: "Blue", exact: true }) }).count()) > 0);
  });

  await qa.step("Answer Blue in the chat", async () => {
    // A hash route: Playwright's goBack waits for a page load that never comes.
    await pg.evaluate(() => history.back());
    await qa.waitFor(blue, "Back in the chat", { timeout: 8000 });
    await qa.check("Back on the same chat", async () => (await hash()) === chatHash);
    await qa.click(blue, "Blue");
    await qa.waitFor(log.getByText("You answered: Blue"), "The card shows the answer", { timeout: 8000 });
    await qa.waitFor(stop, "The agent carries on and finishes", { state: "hidden", timeout: 22000 });
  });

  await qa.step("Reload keeps the answered question", async () => {
    await pg.reload();
    await qa.waitFor(log.getByText("You answered: Blue"), "The answered card after reload", { timeout: 8000 });
    await qa.check("No option buttons are left on it", async () => !(await blue.count()));
  });
} finally {
  // Leave no question waiting on Approvals: answer Blue in this chat if it's still open.
  if (pg && chatHash) {
    if ((await pg.evaluate(() => location.hash)) !== chatHash) await pg.goto(`__TARGET__/${chatHash}`);
    const left = pg.getByRole("log", { name: "Conversation" }).getByRole("button", { name: "Blue", exact: true });
    if (await left.waitFor({ timeout: 4000 }).then(() => true, () => false)) { await left.click(); qa.note("cleanup: answered the waiting question Blue"); }
  }
}
