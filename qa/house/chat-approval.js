// F2. A write that always needs approval: adding a tag to the newest order on the test store.
// The approval card must appear (no card is a FAIL); approving starts the chat's 5 second hold,
// and Undo stops it before it goes out, so the store isn't changed. If the flow stops before that,
// the finally answers a waiting card No, so nothing is left pending or goes out.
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
  const timer = log.getByRole("timer").first();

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
  });

  // Approve, read the hold and press Undo in one step: the hold is only 5 seconds.
  await qa.step("Approve, then Undo inside the 5 second hold", async () => {
    await qa.click(approve, "Approve");
    await qa.waitFor(timer, "The hold line", { timeout: 5000 });
    const first = (await timer.innerText()).trim();
    await qa.click(log.getByRole("button", { name: /^Undo: / }).first(), "Undo");
    qa.note(`hold line: ${first}`);
    await qa.check("The hold started at 5 seconds (4 by the time it was read)", async () => /^Goes out in [45] seconds$/.test(first));
    await qa.waitFor(timer, "The hold stops", { state: "hidden", timeout: 5000 });
    const wentOut = (await log.getByText("Going out now").count()) > 0;
    if (wentOut) qa.note("CLEANUP NEEDED: the qa-check tag reached the store. Remove it from the newest order's Tags in the test store's Shopify admin.");
    await qa.check("It never went out", async () => !wentOut);
    await qa.waitFor(stop, "The chat settles", { state: "hidden", timeout: 15000 });
  });
} finally {
  // Leave nothing pending: answer No on any card still waiting.
  if (pg) {
    const no = pg.getByRole("log", { name: "Conversation" }).getByRole("button", { name: "No", exact: true });
    for (let i = 0; i < 5 && (await no.count()); i++) { await no.first().click(); qa.note("cleanup: answered No on a waiting card"); await pg.waitForTimeout(800); }
  }
}
