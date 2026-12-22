// F2. A write that always needs approval: adding a tag to the newest order on the test store.
// The approval card must appear (no card is a FAIL); approving sends it at once, with no countdown
// and no Undo. Change something sits beside No (fix-from-today.js presses it). The write is the
// qa-check tag on the test store's newest order: adding a tag the order already has changes nothing,
// so runs don't pile up. If the flow stops before the answer, the finally answers a waiting card No,
// so nothing is left pending.
// qa-interval: 500
let pg = null;

try {
  pg = await qa.open("__TARGET__/#/chats/new");
  await pg.setViewportSize({ width: 1440, height: 900 });
  const box = pg.getByRole("textbox", { name: "Message Inhouse" });
  const stop = pg.getByRole("button", { name: "Stop" });
  const log = pg.getByRole("log", { name: "Conversation" });
  const APPROVE = /^(Approve|Allow once)$/;
  const approve = log.getByRole("button", { name: APPROVE }).first();

  await qa.step("Ask for a store write", async () => {
    await qa.waitFor(box, "The composer", { timeout: 10000 });
    await qa.fill(box, "QA check: using Shopify, add the tag qa-check to the newest order.", { label: "Message" });
    await qa.click(pg.getByRole("button", { name: "Send" }), "Send");
    await qa.waitFor(stop, "The agent starts", { timeout: 15000 });
  });

  await qa.step("The approval card", async () => {
    await qa.waitFor(approve, "The approval card", { timeout: 40000 });
    // Aside's filter({ has }) takes a page-rooted locator, not one already inside the log.
    const words = (await log.getByRole("group").filter({ has: pg.getByRole("button", { name: APPROVE }) }).first().innerText()).replace(/\s+/g, " ");
    qa.note(`card: ${words.slice(0, 200)}`);
    await qa.check("The card names the tool once (no doubled name like shopify_shopify_)", async () => !/\b([a-z]+)_\1_/i.test(words));
    await qa.check("Change something is offered beside No", async () =>
      (await log.getByRole("button", { name: "Change something" }).count()) === 1 && (await log.getByRole("button", { name: "No", exact: true }).count()) === 1);
  });

  await qa.step("Approve: it goes out at once, with no countdown and no Undo", async () => {
    await qa.click(approve, "Approve");
    await qa.waitFor(log.getByText(/going out now|^Done/).first(), "The card says it's going out", { timeout: 10000 });
    await qa.check("No countdown on the card", async () => (await log.getByRole("timer").count()) === 0);
    await qa.check("No Undo on the card", async () => (await log.getByRole("button", { name: /^Undo/ }).count()) === 0);
    await qa.waitFor(stop, "The chat settles", { state: "hidden", timeout: 30000 });
    qa.note("The qa-check tag is on the test store's newest order (adding it again changes nothing).");
  });
} finally {
  // Leave nothing pending: answer No on any card still waiting.
  if (pg) {
    const no = pg.getByRole("log", { name: "Conversation" }).getByRole("button", { name: "No", exact: true });
    for (let i = 0; i < 5 && (await no.count()); i++) { await no.first().click(); qa.note("cleanup: answered No on a waiting card"); await pg.waitForTimeout(800); }
  }
}
