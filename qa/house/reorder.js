// House: reorder in time (docs/features/today.md), in stages: plan, facts, order, message, close. In one task the agent
// reads the plan, asks for what it doesn't know, keeps my answers, makes one purchase order on a card I approve, and
// writes the supplier's message for me to send. Nothing is sent to anyone: the order is a record and a file in Inhouse.
// `close` marks it as never sent, so its units stop counting as on their way. Run it after a store check has read stock.
// STAYS: the task, the file in the Library, the closed order and the supply facts of one test product.
// qa-interval: 1000
const STAGE = "__ARG__";
const pg = await qa.open("__TARGET__/#/chats/new");
await pg.setViewportSize({ width: 1440, height: 900 });
const log = pg.getByRole("log", { name: "Conversation" });
const box = pg.getByRole("textbox", { name: "Message Inhouse" });
const stop = pg.getByRole("button", { name: "Stop", exact: true });
const waiting = log.locator('[data-action-card="waiting"]');
const answer = log.locator("[data-answer-card]").last();
const says = async (loc) => (await loc.innerText()).replace(/\s+/g, " ").trim();
const NAME = "QA reorder";
async function skip(why) {
  await qa.check(`SKIPPED: ${why}`, async () => false);
  throw new Error(why);
}
async function openTask() {
  const row = pg.getByRole("group", { name: "Recent tasks" }).getByRole("button").filter({ hasText: NAME }).first();
  if (!(await row.waitFor({ timeout: 15000 }).then(() => true, () => false))) await skip("no QA reorder task: the plan stage didn't leave one");
  await qa.click(row, "The QA reorder task");
  await qa.waitFor(log, "The task", { timeout: 10000 });
}
async function send(text) {
  await qa.fill(box, text, { label: "Message" });
  await qa.click(pg.getByRole("button", { name: "Send", exact: true }), "Send");
  await qa.waitFor(stop, "The agent starts", { timeout: 20000 });
}
const ends = (ms) => qa.waitFor(stop, "The agent is done", { state: "hidden", timeout: ms });

/** The agent may ask for the missing facts before it answers, all in one question: say it in my own words, so none waits on Approvals. */
async function answerIfAsked(words) {
  const asking = pg.locator("[data-composer] [data-composer-question]");
  // It can land a moment after the agent stops.
  if (!(await asking.first().waitFor({ timeout: 6000 }).then(() => true, () => false))) return;
  const question = await says(asking);
  qa.note(`it asks: ${question.slice(0, 600)}`);
  await qa.check("One question names the missing facts and offers a spreadsheet", async () => /delivery days/i.test(question) && /spreadsheet/i.test(question));
  await qa.fill(pg.getByRole("textbox", { name: "Something else: your own answer" }), words, { label: "Something else" });
  await qa.click(pg.getByRole("button", { name: "Send your answer" }), "Send your answer");
  await qa.waitFor(asking, "The question is answered", { state: "hidden", timeout: 15000 });
  await qa.waitFor(stop, "The agent goes on", { timeout: 20000 });
  await ends(60000);
}

/**
 * A quantity said as one ("quantity 12", "24 units"), of 12 or more in packs of 6, and after it, before the next quantity,
 * the money for that many at 10.00 each. A date's day is no quantity, and another line's cost isn't this one's.
 */
function pricedInPacks(said) {
  const money = /(?:\b[A-Z]{3}|[$€£])\s?(\d[\d,]*(?:\.\d\d)?)|(\d[\d,]*(?:\.\d\d)?)\s?(?:[A-Z]{3}\b|€)/g;
  const quantities = [...said.matchAll(/\b(?:quantity|qty)\b[^\d.]{0,12}(\d[\d,]*)|(?<![\d.,])(\d[\d,]*)\s?(?:units?|pcs|pieces)\b/gi)];
  const number = (m) => Number((m[1] ?? m[2]).replace(/,/g, ""));
  return quantities.some((q, i) => {
    const units = number(q), own = said.slice(q.index + q[0].length, quantities[i + 1]?.index);
    return units >= 12 && units % 6 === 0 && [...own.matchAll(money)].some((m) => number(m) === units * 10);
  });
}

const STAGES = {
  async plan() {
    await qa.step("Ask what to reorder and by when", async () => {
      await send("What should I reorder, and by when? Show the sum for the first product, and name any fact you don't know. Don't order anything yet.");
      await ends(80000);
      await answerIfAsked("I'll type them here, for one product at a time. First show what you know now: the first product's sum, and which facts are missing.");
      const said = await says(answer);
      qa.note(`plan (judge the dates against the sum): ${said.slice(0, 900)}`);
      await qa.check("It answers from the plan", async () => said.length > 40 && !/hasn't read this store/.test(said));
    });
    await qa.step("The task gets a QA name", async () => {
      const bar = pg.getByRole("banner");
      await qa.click(bar.getByRole("button", { name: "Task actions" }), "Task actions");
      await qa.click(pg.getByRole("menuitem", { name: "Rename" }), "Rename");
      await qa.fill(bar.getByRole("textbox", { name: "Task title" }), NAME, { label: "Task title" });
      await pg.keyboard.press("Enter");
      await qa.hold(1000);
    });
  },

  async facts() {
    await qa.step("Tell it the facts once", async () => {
      await openTask();
      await send("For the first product on that list: the supplier is QA Test Supplier, delivery takes 60 days, the minimum order is 12, it comes in packs of 6 and one unit costs 10.00 in the shop's own currency. Save that and show its new run-out date, order-by date, quantity and cost.");
      await ends(80000);
      await answerIfAsked("Only that product for now. Show its new run-out date, order-by date, quantity and cost.");
      const said = await says(answer);
      qa.note(`after saving: ${said.slice(0, 900)}`);
      // The supplier's name is checked on the order's card.
      await qa.check("It gives the order-by date, and a quantity in packs of 6 whose cost is 10.00 each", async () => /order.by/i.test(said) && pricedInPacks(said));
    });
  },

  async order() {
    await qa.step("One purchase order waits for my yes", async () => {
      await openTask();
      await send("Make the purchase order for that product with the quantity from the plan, or 12 units when the plan has none.");
      await qa.waitFor(waiting, "The purchase order's card", { timeout: 80000 });
      const card = await says(waiting.last());
      qa.note(`card: ${card.slice(0, 500)}`);
      await qa.check("One card, with the total and the day it's expected", async () => (await waiting.count()) === 1 && /Total/.test(card) && /Expected/.test(card));
      await qa.check("It never offers Always allow", async () => (await waiting.last().getByRole("button", { name: /^Always allow/ }).count()) === 0);
    });
  },

  async message() {
    await qa.step("One yes makes the order", async () => {
      await openTask();
      await qa.waitFor(waiting, "The card", { timeout: 15000 });
      if (!/from QA Test Supplier/.test(await says(waiting.last()))) await skip("the waiting card isn't the QA order, so it wasn't approved");
      await qa.click(waiting.last().getByRole("button", { name: /^Approve/ }), "Approve");
      await qa.waitFor(log.getByText(/PO-\d+ is ready\. Nothing was sent to/).first(), "The order is ready, and nothing was sent", { timeout: 30000 });
    });
    await qa.step("The supplier's message is mine to send", async () => {
      const message = log.locator("[data-md-message]").last();
      await qa.waitFor(message, "Message to send", { timeout: 60000 });
      await ends(30000);
      qa.note(`message: ${(await says(message)).slice(0, 700)}`);
      await qa.check("It can be copied", async () => await message.getByRole("button", { name: "Copy message" }).isVisible());
      await qa.check("The file is in the task", async () => (await log.getByText(/PO-\d+ QA Test Supplier\.xlsx/).count()) > 0);
      await qa.check("It never says it sent it", async () => !/\bI(?:'ve| have)? (?:sent|emailed)\b/i.test(await says(answer)));
    });
  },

  async close() {
    await qa.step("The order is closed as never sent", async () => {
      await openTask();
      await send("I never sent that purchase order. Close it.");
      await ends(60000);
      const said = await says(answer);
      qa.note(`closed: ${said.slice(0, 400)}`);
      await qa.check("It says the order is closed", async () => /PO-\d+/.test(said) && /clos/i.test(said));
    });
  },
};
if (!Object.hasOwn(STAGES, STAGE)) throw new Error(`no stage "${STAGE}": ${Object.keys(STAGES).join(", ")}`);
await STAGES[STAGE]();
