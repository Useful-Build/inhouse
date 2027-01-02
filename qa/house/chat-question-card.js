// G. A question from the real model: the agent asks Red or Blue and the composer becomes the question
// (its options as numbered rows, the field its "Something else…"), Approvals lists the same question,
// answering in the person's own words in the chat lets it carry on, and the answer survives a reload.
// Whatever happens, the finally answers a question still waiting, so none is left on Approvals.
// qa-interval: 500
let pg = null, chatHash = "";

try {
  pg = await qa.open("__TARGET__/#/chats/new");
  await pg.setViewportSize({ width: 1440, height: 900 });
  const box = pg.getByRole("textbox", { name: "Message Inhouse" });
  const stop = pg.getByRole("button", { name: "Stop" });
  const log = pg.getByRole("log", { name: "Conversation" });
  const worked = log.locator("[data-steps][data-folded]").getByRole("button", { name: /^Worked\b/ }).last();
  const asking = pg.locator("[data-composer] [data-composer-question]");
  const blue = asking.getByRole("button", { name: /Blue/ });
  const own = pg.getByRole("textbox", { name: "Something else: your own answer" });
  const WORDS = "Blue, a dark one";
  // Aside's pg.url() can drop the #route, so the page's own hash is the chat's address.
  const hash = () => pg.evaluate(() => location.hash);
  // A settled question folds into the turn's steps (UI polish). The steps can fold shut again as the turn ends,
  // so open them until they stay open (at most 3 tries), then read how the question ended.
  const openSteps = async (label) => {
    const answered = log.getByText(`You answered: ${WORDS}`);
    for (let i = 0; i < 3 && !(await answered.isVisible()); i++) {
      if ((await worked.getAttribute("aria-expanded")) !== "true") await qa.click(worked, "Open the steps");
      await answered.waitFor({ timeout: 3000 }).catch(() => {});
    }
    await qa.check(label, async () => await answered.isVisible());
  };

  await qa.step("Ask the agent to ask a question", async () => {
    await qa.waitFor(box, "The composer", { timeout: 10000 });
    await qa.fill(box, "QA check: ask me a multiple choice question using your question tool, with options Red and Blue.", { label: "Message" });
    await qa.click(pg.getByRole("button", { name: "Send" }), "Send");
    await qa.waitFor(blue, "The composer asks the question", { timeout: 30000 });
    await qa.check("It offers Red too", async () => await asking.getByRole("button", { name: /Red/ }).isVisible());
    await qa.check("The thread shows no second copy", async () => !(await log.getByRole("button", { name: /Blue/ }).count()));
    chatHash = await hash();
  });

  await qa.step("Approvals lists the same question", async () => {
    // The row's name changes when it carries a count ("1 waiting"), so match its text.
    await qa.click(pg.getByRole("navigation", { name: "Main" }).getByRole("button").filter({ hasText: "Approvals" }), "Approvals");
    const asks = pg.locator('main [data-request][data-section="answer"]');
    await qa.waitFor(asks.first(), "Needs your answer", { timeout: 8000 });
    await qa.check("It holds the Red or Blue question", async () => (await asks.filter({ hasText: /Red[\s\S]*Blue/ }).count()) > 0);
  });

  await qa.step("Answer in my own words in the chat", async () => {
    // A hash route: Playwright's goBack waits for a page load that never comes.
    await pg.evaluate(() => history.back());
    await qa.waitFor(blue, "Back in the chat", { timeout: 8000 });
    await qa.check("Back on the same chat", async () => (await hash()) === chatHash);
    await qa.fill(own, WORDS, { label: "Something else" });
    await qa.click(pg.getByRole("button", { name: "Send your answer" }), "Send your answer");
    await qa.waitFor(asking, "The composer is back to normal", { state: "hidden", timeout: 8000 });
    // The resume starts a moment after the card leaves: wait for it to start, then to end. Waiting for the end alone
    // passed before the resume began, and opening the steps then raced the resumed turn redrawing them.
    await qa.waitFor(stop, "The agent carries on", { timeout: 15000 });
    await qa.waitFor(stop, "The agent finishes", { state: "hidden", timeout: 22000 });
    // A settled question folds into the turn's steps (UI polish): open them to read how it ended.
    await openSteps("The steps show the answer");
  });

  await qa.step("Reload keeps the answered question", async () => {
    await pg.reload();
    // The first steps row can be replaced when the stored answer and its folded question arrive.
    await qa.waitFor(log.locator("[data-answer-card]").last(), "The reply after reload", { timeout: 10000 });
    await qa.waitFor(worked, "The thread after reload", { timeout: 10000 });
    await openSteps("The answered question after reload");
    await qa.check("The composer doesn't ask it again", async () => !(await asking.count()));
  });
} finally {
  // Leave no question waiting on Approvals: answer Blue in this chat if it's still open.
  if (pg && chatHash) {
    if ((await pg.evaluate(() => location.hash)) !== chatHash) await pg.goto(`__TARGET__/${chatHash}`);
    const left = pg.locator("[data-composer] [data-composer-question]").getByRole("button", { name: /Blue/ });
    if (await left.waitFor({ timeout: 4000 }).then(() => true, () => false)) { await left.click(); qa.note("cleanup: answered the waiting question Blue"); }
  }
}
