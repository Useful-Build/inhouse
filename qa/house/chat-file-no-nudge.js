// I. A task on the store's real data runs to the end with no nudge: asked for a CSV of last week's orders, the agent
// reads the orders, saves the file and ends the turn without asking "shall I go ahead?" in plain text. A question card
// is allowed only when it's needed (it's noted, and the finally answers it with its first option so none is left).
// qa-interval: 1000
let pg = null, chatHash = "";
const FILE = "qa-orders-by-day.csv";
const ASK = `QA check: make a CSV of last week's orders by day from the store and save it as ${FILE}.`;

try {
  pg = await qa.open("__TARGET__/#/chats/new");
  await pg.setViewportSize({ width: 1440, height: 900 });
  const box = pg.getByRole("textbox", { name: "Message Inhouse" });
  const stop = pg.getByRole("button", { name: "Stop" });
  const log = pg.getByRole("log", { name: "Conversation" });
  const asking = pg.locator("[data-composer] [data-composer-question]");

  await qa.step("Ask for a CSV of last week's orders", async () => {
    await qa.waitFor(box, "The composer", { timeout: 10000 });
    await qa.fill(box, ASK, { label: "Message" });
    await qa.click(pg.getByRole("button", { name: "Send" }), "Send");
    await qa.waitFor(stop, "The agent starts", { timeout: 15000 });
    chatHash = await pg.evaluate(() => location.hash);
    await qa.waitFor(stop, "The turn ends", { state: "hidden", timeout: 85000 });
  });

  await qa.step("It finished the job without a nudge", async () => {
    if (await asking.count()) qa.note(`a question card was asked: ${(await asking.innerText()).replace(/\s+/g, " ").slice(0, 200)}`);
    await qa.check(`The thread holds ${FILE}`, async () => (await log.getByRole("button", { name: `Open ${FILE}`, exact: true }).count()) > 0);
    const t = await log.innerText();
    // The answer's last lines, less the icons' ligature words under it (content_copy, refresh).
    const end = t.slice(t.lastIndexOf("Worked for")).split("\n").map((l) => l.trim()).filter((l) => l && !/^[a-z_]+$/.test(l)).slice(-3).join(" ");
    qa.note(`the turn ends: ${end.slice(-240)}`);
    await qa.check("The turn doesn't end asking to go ahead in plain text", async () =>
      !/(shall i|should i|want me to|would you like me to|go ahead|ready when you are|do you want)[^.]*\?\s*$/i.test(end));
    await qa.check("No error shows in the conversation", async () => !(await log.getByText(/something went wrong|couldn't answer/i).count()));
  });

  await qa.step(`${FILE} opens with rows`, async () => {
    const panel = pg.getByRole("region", { name: `File: ${FILE}` });
    if (!(await panel.isVisible())) await qa.click(log.getByRole("button", { name: `Open ${FILE}`, exact: true }).last(), `Open ${FILE}`);
    await qa.waitFor(panel.getByRole("row").nth(1), "A row of the table", { timeout: 10000 });
    await qa.check("The table has a header and data rows", async () => (await panel.getByRole("row").count()) >= 2);
  });
} finally {
  // Leave no card waiting on Approvals: pick the first option of each step left in this chat.
  if (pg && chatHash) {
    const left = pg.locator("[data-composer] [data-composer-question]");
    for (let i = 0; i < 6 && (await left.waitFor({ timeout: 2000 }).then(() => true, () => false)); i++) {
      await left.getByRole("button").filter({ hasNotText: /^(Back|Skip)$/ }).first().click();
      qa.note("cleanup: answered a waiting step with its first option");
      await qa.hold(500);
    }
  }
}
