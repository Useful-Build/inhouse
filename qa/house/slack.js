// Inhouse in Slack, as a teammate uses it: one stage per thing a person does (batch `slack`, in this order): settings, ask,
// followup, dm, file, approve, change, refund. `summary` is on its own, since it needs a morning summary in the channel
// that `--slack` names. Slack's page is https://app.slack.com/client/<team>/<channel>, given to run.mjs as `--slack`.
//
// Every message starts "QA Slack <stage>", so a later stage finds the thread it goes on in, no older than an hour. What goes
// out is only the qa-check tag on the test store's newest orders, where it changes nothing after the first run. The refund
// and whatever a fix proposes are answered No. The `finally` answers No to a card a stopped stage left waiting.
// Times are Slack's own (a message's `data-ts`), so a slow page can't make Inhouse look slow or fast.
// qa-interval: 1000
const STAGE = "__ARG__";
/** The conversation the stage works in: the channel, or for `dm` the one with Inhouse itself. */
let room = "__SLACK__";
const pg = await qa.open(STAGE === "settings" ? "__TARGET__/#/tools/slack" : room);
await pg.setViewportSize({ width: 1440, height: 900 });
const clean = (t) => t.replace(/\s+/g, " ").trim();
const message = '[data-qa="message_container"]';
const thread = pg.getByRole("dialog", { name: /^Thread in / });
const DM = STAGE === "dm";
let asked = null;

/** Every message under `root`, oldest first: its time by Slack's clock and its words. */
const messagesIn = (root) => root.locator(message).evaluateAll((all) => all.map((m) => ({ ts: Number(m.querySelector("[data-ts]")?.getAttribute("data-ts")), id: m.querySelector("[data-ts]")?.getAttribute("data-ts"), text: m.innerText.replace(/\s+/g, " ").trim() })).filter((m) => m.ts > 0));
/** What came in the thread after `asked`, but for our own message. */
const answers = async () => (await messagesIn(thread)).filter((m) => m.ts > asked.ts);

async function until(label, ms, read) {
  for (let i = 0; i < ms / 500; i++) {
    const got = await read();
    if (got) return got;
    await qa.hold(500);
  }
  await qa.check(label, async () => false);
  throw new Error(label);
}

async function openThread(m) {
  await pg.goto(`${room}/thread/${room.split("/").at(-1)}-${m.id}`);
  await qa.waitFor(thread, "The thread", { timeout: 20000 });
}

/** Types in Slack's own composer, tag first where there's one, and gives the message as Slack has it. */
async function say(root, words, { tag }) {
  const box = root.getByRole("textbox", { name: /^(Message|Reply) to / }).last();
  await qa.waitFor(box, "Slack's composer", { timeout: 20000 });
  await box.click();
  if (tag) {
    await box.pressSequentially("@Inhouse", { delay: 60 });
    const app = pg.getByRole("option", { name: /^Inhouse/ }).filter({ hasText: "APP" }).first();
    await qa.waitFor(app, "Inhouse in Slack's list", { timeout: 8000 });
    await app.click();
  }
  await box.pressSequentially(` ${words}`, { delay: 8 });
  await qa.click(root.getByRole("button", { name: "Send now" }).last(), "Send");
  return until("Slack shows the message as sent", 10000, async () => (await messagesIn(root)).findLast((m) => m.text.includes(words.slice(0, 60))));
}

/** Asks in a new thread and opens it. */
async function ask(words) {
  asked = await say(pg, `QA Slack ${STAGE}: ${words}`, { tag: !DM });
  await openThread(asked);
}

/** Within 3 seconds of the ask, by Slack's clock, the thread says it's being worked on. */
const working = () => qa.step("It shows it's working within 3 seconds", async () => {
  // Its own words, not the first of anyone's: someone else may write in the thread meanwhile.
  const first = await until("It says it's working, or answers", 15000, async () => (await answers()).find((m) => /Working on it\.|Open the task in Inhouse/.test(m.text)));
  const took = first.ts - asked.ts;
  qa.note(`first word after ${took.toFixed(1)} s: ${first.text.slice(0, 80)}`);
  await qa.check("Within 3 seconds", async () => took <= 3);
});

/** The answer: "Working on it" is gone, and the last message links the task. */
async function answered(ms = 85000) {
  const all = await until("The answer is in the thread", ms, async () => {
    const now = await answers();
    return now.length > 0 && now.some((m) => /Open the task in Inhouse/.test(m.text)) && !now.some((m) => /Working on it\./.test(m.text)) ? now : null;
  });
  const text = all.map((m) => m.text).join(" ");
  qa.note(`answer: ${text.slice(0, 300)}`);
  await qa.check("It isn't an error", async () => !/Couldn.t finish this|couldn.t get to this one|Slack didn.t take/.test(text));
  return text;
}

const lastCard = () => thread.locator(message).filter({ has: pg.getByRole("button", { name: "No", exact: true }) }).last();
async function card(ms = 85000) {
  const c = lastCard();
  await qa.waitFor(c, "The card", { timeout: ms });
  const words = clean(await c.innerText());
  qa.note(`card: ${words.slice(0, 300)}`);
  await qa.check("Approve, No and Change something", async () =>
    (await c.getByRole("button", { name: /^Approve/ }).count()) === 1 && (await c.getByRole("button", { name: "Change something" }).count()) === 1);
  return { c, words };
}
const says = (pattern, label, ms = 30000) => qa.waitFor(thread.getByText(pattern).last(), label, { timeout: ms });

/** The thread an earlier stage started, no older than an hour. */
async function goOn(stage) {
  await qa.waitFor(pg.getByRole("textbox", { name: /^Message to / }), "The channel", { timeout: 20000 });
  const from = await until(`The ${stage} stage's thread`, 15000, async () => (await messagesIn(pg)).findLast((m) => m.text.includes(`QA Slack ${stage}:`) && Date.now() / 1000 - m.ts < 3600));
  await openThread(from);
}

const TAG = "add the tag qa-check to the two newest orders in Shopify, on one card. The tag may be there already: add it anyway";
const stages = {
  async settings() {
    await qa.step("Tools > Slack is on, with its channel and my link", async () => {
      await qa.waitFor(pg.getByRole("heading", { level: 1, name: "Slack" }), "The page", { timeout: 20000 });
      await qa.waitFor(pg.getByText(/^Linked as /), "My Slack account is linked", { timeout: 15000 });
      await qa.check("Inhouse in Slack is on", async () => (await pg.getByRole("switch", { name: "Inhouse in Slack" }).getAttribute("aria-checked")) === "true");
      await qa.check("A channel is picked", async () => (await pg.getByRole("button", { name: /^Remove #/ }).count()) > 0);
    });
  },
  async ask() {
    await qa.step("Tag Inhouse in the channel", () => ask("how many orders came in over the last 7 days? One sentence."));
    await working();
    await qa.step("The answer is in the thread, with a link to its task", async () => {
      const text = await answered();
      await qa.check("It gives a number", async () => /\d/.test(text.replace(/\d+ (seconds?|minutes?) ago/g, "")));
      await qa.check("The link opens the task in Inhouse", async () => (await thread.getByRole("link", { name: "Open the task in Inhouse" }).last().getAttribute("href")).startsWith("__TARGET__/#/chats/"));
    });
  },
  async followup() {
    await qa.step("Go on in the same thread, without the tag", async () => {
      await goOn("ask");
      asked = await say(thread, "QA Slack followup: and which day had the most of them?", { tag: false });
    });
    await working();
    await qa.step("It follows up from its last answer", async () => {
      const text = await answered();
      await qa.check("It names a day", async () => /day\b|\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)/i.test(text));
    });
  },
  async dm() {
    await qa.step("Open Inhouse's own messages", async () => {
      await qa.click(pg.getByRole("tree", { name: "Channels and direct messages" }).getByRole("treeitem", { name: "Inhouse", exact: true }), "Inhouse, under Apps");
      await qa.waitFor(pg.getByRole("textbox", { name: "Message to Inhouse" }), "Inhouse's composer", { timeout: 15000 });
      room = await pg.evaluate(() => location.origin + location.pathname);
    });
    await qa.step("Message Inhouse directly", () => ask("which product sold best over the last 30 days? One sentence."));
    await working();
    await qa.step("The answer is in the message's thread", () => answered());
  },
  async file() {
    await qa.step("Ask for a chart and a file", () => ask("chart the orders per day for the last 7 days, and save the same numbers as a CSV file called qa-slack-orders.csv."));
    await working();
    await qa.step("The file and the chart arrive in the thread", async () => {
      await answered(70000);
      await qa.waitFor(thread.getByText("qa-slack-orders").last(), "The file", { timeout: 15000 });
      qa.note("Judge the chart from the stills: a drawn chart, or a table where Slack can't draw one.");
    });
  },
  async approve() {
    await qa.step("Ask for a change", () => ask(`${TAG}.`));
    await qa.step("The card says exactly what", async () => {
      const { words } = await card(60000);
      await qa.check("It names the tag", async () => words.includes("qa-check"));
      await qa.click(lastCard().getByRole("button", { name: /^Approve/ }), "Approve");
    });
    await qa.step("The card says who answered and the counted result", async () => {
      await says(/Approved by .+ 2 of 2 done\./, "Approved by, 2 of 2 done", 25000);
      await qa.check("No button is left on it", async () => (await lastCard().count()) === 0);
    });
  },
  async change() {
    await qa.step("Ask for a change", () => ask(`${TAG}.`));
    await qa.step("Change something", async () => {
      const { c } = await card(45000);
      await qa.click(c.getByRole("button", { name: "Change something" }), "Change something");
      const form = pg.getByRole("dialog", { name: "Change something" });
      await qa.waitFor(form, "Slack's form", { timeout: 8000 });
      await qa.fill(form.getByRole("textbox", { name: /What should be different/ }), "Only the newest order, not two.", { label: "What should be different?" });
      await qa.click(form.getByRole("button", { name: "Send" }), "Send");
      await says(/asked for a change\. Nothing changed yet\./, "The old card is closed", 15000);
    });
    await qa.step("A new card comes, and No ends it", async () => {
      const { c } = await card(30000);
      await qa.click(c.getByRole("button", { name: "No", exact: true }), "No");
      await says(/said no\. Nothing changed\./, "Who said no", 15000);
    });
  },
  async refund() {
    await qa.step("Ask for a refund", () => ask("refund 1.00 of the newest paid order in Shopify, on a card. Don't tell the customer."));
    let url = "";
    await qa.step("Slack shows only that it waits, and a button to Inhouse", async () => {
      await says(/^A refund is waiting for/, "A refund is waiting", 60000);
      await qa.check("No Approve in Slack", async () => (await thread.getByRole("button", { name: /^Approve/ }).count()) === 0);
      const open = thread.getByRole("link", { name: "Review in Inhouse" }).or(thread.getByRole("button", { name: "Review in Inhouse" })).last();
      url = (await open.getAttribute("href")) ?? (await open.getAttribute("data-qa-url")) ?? "";
      await qa.check("It leads to Inhouse", async () => url.startsWith("__TARGET__/#/"));
    });
    await qa.step("The whole card is in Inhouse, and No ends it there", async () => {
      await pg.goto(url);
      // Every waiting request is on this page: only our own refund is answered, and none if it can't be told apart.
      const ours = pg.locator("[data-request]").filter({ has: pg.getByRole("heading", { name: /^Refund \D*1\.00 \(/ }) });
      await qa.waitFor(ours.first(), "Our refund's card", { timeout: 20000 });
      if ((await ours.count()) !== 1) throw new Error(`${await ours.count()} refunds of 1.00 wait, not one: nothing is answered`);
      await qa.click(ours.getByRole("button", { name: "No", exact: true }), "No");
      await qa.waitFor(ours, "The card is answered", { state: "hidden", timeout: 15000 });
    });
  },
  async summary() {
    await qa.step("Press Fix this on the morning summary", async () => {
      const fix = pg.getByRole("button", { name: "Fix this" });
      await qa.waitFor(fix.last(), "A summary line with its button", { timeout: 20000 });
      const summary = pg.locator(message).filter({ has: fix }).last();
      asked = { ts: Date.now() / 1000 - 5 };
      await qa.click(summary.getByRole("button", { name: "Fix this" }).first(), "Fix this");
    });
    await qa.step("The fix starts in its thread", async () => {
      const started = await until("Someone started this fix", 20000, async () => (await messagesIn(pg)).findLast((m) => /started this fix:/.test(m.text) && m.ts > asked.ts));
      qa.note(started.text.slice(0, 200));
      await openThread(started);
      await qa.waitFor(thread.getByText(/started this fix:/).first(), "What it's about", { timeout: 10000 });
      asked = started;
      await until("A card or an answer", 70000, async () => (await lastCard().count()) > 0 || (await answers()).some((m) => /Open the task in Inhouse|waiting for/.test(m.text) && !/Working on it\./.test(m.text)));
    });
  },
};
if (!Object.hasOwn(stages, STAGE)) throw new Error(`no such stage: ${STAGE}`);
try {
  await stages[STAGE]();
} finally {
  // Leave nothing waiting that this run asked for.
  for (let i = 0; i < 3 && (await lastCard().count()); i++) {
    await lastCard().getByRole("button", { name: "No", exact: true }).click();
    qa.note("cleanup: answered No on a waiting card");
    await qa.hold(2500);
  }
}
