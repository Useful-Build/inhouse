// Preview (demo build, no sign-in): "Reorder in time" (docs/features/today.md). Busy morning's low stock card says when the
// stock runs out, when to order, how many and what it costs; its back shows the sum; the product nobody gave facts for is
// named, not guessed. Its button leads to one purchase order, answered alone; the yes makes a file and a message to send,
// and nothing goes to the supplier. The scenario and the answers are saved in the browser: each scenario starts from a
// reset, and the finally puts Normal back.
const pg = await qa.open("__TARGET__/?demo#/today");
await pg.setViewportSize({ width: 1440, height: 900 });
const front = pg.locator("main article[data-front]");
const dock = pg.getByRole("toolbar", { name: "Card actions" });
const log = pg.getByRole("log", { name: "Conversation" });
const waiting = log.locator('[data-action-card="waiting"]');
const says = async (loc) => (await loc.innerText()).replace(/\s+/g, " ").trim();

async function scenario(name) {
  await pg.getByRole("button", { name: /^Demo switches:/ }).click();
  const panel = pg.getByRole("dialog", { name: "Demo switches" });
  await panel.getByRole("button", { name: "Reset demo" }).click();
  await panel.getByRole("button", { name, exact: true }).click();
  await panel.getByRole("button", { name: "Close demo switches" }).click();
  await pg.reload();
}

const CARD = "Canvas Day Pack runs out Nov 20";
try {
  await scenario("Busy morning");
  await qa.step("The card says when to order, how many and the cost", async () => {
    await qa.waitFor(front, "The front card", { timeout: 15000 });
    await qa.click(pg.getByRole("group", { name: "Cards by band" }).getByRole("button", { name: CARD, exact: true }), CARD);
    await qa.waitFor(pg.locator(`main article[data-front][aria-label="${CARD}"]`), "It's in front", { timeout: 4000 });
    await qa.check("Order by today, 96 units, $2,160", async () => {
      const t = await says(front);
      return /Order by Today, Nov 16/.test(t) && t.includes("96 units") && t.includes("$2,160");
    });
  });

  await qa.step("The back shows the sum", async () => {
    await qa.click(front.getByRole("button", { name: "How I found this" }), "How I found this");
    const sum = pg.locator("[data-reorder-sum]");
    await qa.waitFor(sum, "The sum", { timeout: 5000 });
    const t = await says(sum);
    await qa.check("3 a day for 34 days is 102, less 12 in stock: short by 90", async () => /Needed 3 × 34 102/.test(t) && /In stock −12/.test(t) && /Short by 90/.test(t));
    await qa.check("Rounded up to packs of 12: 96", async () => /Order packs of 12, minimum 60 96 units/.test(t));
    await qa.check("The other product that runs low is named", async () => t.includes("Trail Cap, Olive"));
    await qa.hold(900);
    await pg.keyboard.press("Escape");
  });

  await qa.step("Its button leads to one order, and names the missing fact", async () => {
    await qa.click(dock.getByRole("button", { name: "Prepare the order" }), "Prepare the order");
    await qa.waitFor(waiting.getByRole("heading", { name: "Order 96 units from Fieldhouse Goods" }), "The purchase order", { timeout: 12000 });
    await qa.check("It says who makes the cap isn't known", async () => (await says(log)).includes("nobody has told me who makes it yet"));
    await qa.check("Only Approve and No, never a standing yes", async () =>
      (await waiting.locator("[data-card-actions] button").allInnerTexts()).every((t) => !/always/i.test(t)));
    await qa.check("Nothing is sent to the supplier", async () => (await says(waiting)).includes("Nothing is sent to the supplier."));
  });

  await qa.step("One yes makes the file and the message to send", async () => {
    await qa.click(waiting.getByRole("button", { name: /^Approve/ }), "Approve");
    await qa.waitFor(log.getByText("PO-1 is ready, and nothing was sent.", { exact: false }), "PO-1 is ready", { timeout: 15000 });
    // The answer is written out word by word: its file comes last.
    await qa.waitFor(log.getByText("PO-1 Fieldhouse Goods.xlsx", { exact: false }).last(), "The order's file", { timeout: 20000 });
    await qa.check("The message names the order, the units and the day", async () => /order PO-1 attached: 96 Canvas Day Packs \(CDP-24\), \$2,160\.00 in total/.test(await says(log)));
    await qa.check("The message can be copied", async () => await log.getByRole("button", { name: "Copy message" }).isEnabled());
    await qa.hold(1200);
  });
} finally {
  await pg.goto("__TARGET__/?demo#/today");
  await scenario("Normal");
}
