// F. A real vendor read, one run per vendor (qa/run.mjs: chat-read.js@Notion, @PayPal, @Stripe):
// the agent reads from __ARG__ with no approval card, and its steps show the vendor. Only the read
// is checked here; the answer itself is chat-answer.js's job. The steps call each tool use "Using
// a tool" in words, so the vendor is proven by its logo on those steps (/logos/<vendor>.svg). A
// "N sources" line only comes with a table answer (step-data.ts sourcesOf), so it isn't required.
// A read that raises an approval card fails at once, and the finally answers it No.
// qa-interval: 500
const VENDOR = "__ARG__";
const SLUG = VENDOR.toLowerCase().replace(/[^a-z0-9]/g, "");
let pg = null;

try {
  pg = await qa.open("__TARGET__/#/chats/new");
  await pg.setViewportSize({ width: 1440, height: 900 });
  const box = pg.getByRole("textbox", { name: "Message Inhouse" });
  const stop = pg.getByRole("button", { name: "Stop" });
  const log = pg.getByRole("log", { name: "Conversation" });
  // Every waiting approval card offers No (ask-card.ts buttonsOf).
  const card = log.getByRole("button", { name: "No", exact: true });

  await qa.step(`Ask for a read from ${VENDOR}`, async () => {
    await qa.waitFor(box, "The composer", { timeout: 10000 });
    await qa.fill(box, `QA check: using ${VENDOR}, list 3 recent items you can read, read only, changing nothing.`, { label: "Message" });
    await qa.click(pg.getByRole("button", { name: "Send" }), "Send");
    await qa.waitFor(stop, "The agent starts", { timeout: 15000 });
    // Until the answer finishes, watch for an approval card: a read must never ask (capped at 60 s).
    let asked = false;
    for (const end = Date.now() + 60000; Date.now() < end && (await stop.isVisible());) {
      if (await card.count()) { asked = true; break; }
      await qa.hold(500);
    }
    if (asked) qa.note(`an approval card came up for a ${VENDOR} read: ${(await log.getByRole("group").filter({ has: pg.getByRole("button", { name: "No", exact: true }) }).first().innerText()).replace(/\s+/g, " ").slice(0, 160)}`);
    await qa.check("No approval card for a read", async () => !asked);
    await qa.check("The answer finished within 60 s", async () => !(await stop.isVisible()));
  });

  await qa.step(`The steps show ${VENDOR}`, async () => {
    const steps = log.getByRole("button", { name: /\d+ steps?/ }).last();
    // The steps line settles a moment after Stop goes.
    await qa.waitFor(steps, "The answer's steps", { timeout: 8000 });
    await qa.click(steps, "Open the steps");
    await qa.check(`The steps carry ${VENDOR}'s logo`, async () => (await log.locator(`img[src*="/logos/${SLUG}."]`).count()) > 0);
  });
} finally {
  // Leave nothing pending: answer No on any card this read raised.
  if (pg) {
    const no = pg.getByRole("log", { name: "Conversation" }).getByRole("button", { name: "No", exact: true });
    for (let i = 0; i < 5 && (await no.count()); i++) { await no.first().click(); qa.note("cleanup: answered No on an approval card"); await pg.waitForTimeout(800); }
  }
}
