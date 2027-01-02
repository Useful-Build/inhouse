// A real problem fixed from Today, on the test store: its button, one card, Change something, a new version, one yes, the
// counted line on Today and in the task, then all of it undone. An agent's turn can take a minute and Aside stops a script
// at 120 s, so it is one journey in stages, run in this order (batch `fix`): start, card, change, approve, result, undo,
// release, tidy.
//
// Whatever the store has wrong that day, the change asked for replaces the agent's whole plan with the same two harmless
// steps on one unshipped order: the tag qa-fix and a hold. Only a card holding nothing else is ever approved. Anything
// else (a refund, a message, stock, another order) is answered No, so nothing is paid, refunded or sent to anyone.
// `start` first checks that all four actions are on (Ask first), so a hold is never placed that couldn't be released.
//
// The task is renamed "QA fix <UTC time> [the card]". The later stages find it by that name, no older than an hour, so
// they never touch anyone's real task. What can't be checked is a failed "SKIPPED" check, or a "NOT CHECKED" note where the
// journey still goes on.
// qa-interval: 1000
// qa-include: lib/house.js
const STAGE = "__ARG__";
const pg = await qa.open(STAGE === "start" ? "__TARGET__/#/settings/team-ceiling" : "__TARGET__/#/chats/new");
await pg.setViewportSize({ width: 1440, height: 900 });
const main = pg.getByRole("main");
const log = pg.getByRole("log", { name: "Conversation" });
const box = pg.getByRole("textbox", { name: "Message Inhouse" });
// Exact: a step named "Stop overselling ..." is a button too.
const stop = pg.getByRole("button", { name: "Stop", exact: true });
const asking = pg.locator("[data-composer] [data-composer-question]");
const waiting = log.locator('[data-action-card="waiting"]');
const front = pg.locator("main article[data-front]");
const dots = pg.getByRole("group", { name: "Cards by band" }).getByRole("button");
const dock = pg.getByRole("toolbar", { name: "Card actions" });
const TAG = "qa-fix";
const NAME = /QA fix (\d\d)(\d\d)(\d\d)(\d\d) \[(.*)\]/;
const ADD = [/^Add a tag to order (.+)$/, /^Hold order (.+)$/];
const UNDO = [/^Remove a tag from order (.+)$/, /^Release the hold on order (.+)$/];
const CHANGE = `QA check on a test store. Replace the whole plan with these two steps on one order, on one card: add the tag ${TAG}, and put the same order on hold with the reason oversold stock. Pick one order that is paid and hasn't shipped, one this problem names if there is one. Nothing else: no other orders, no messages, no refunds.`;
const clean = (t) => t.replace(/\s+/g, " ").trim();
const hash = () => pg.evaluate(() => location.hash);

/** Opens this run's task from the sidebar and gives its card's title on Today (its first 60 characters). */
async function openTask() {
  const row = pg.getByRole("group", { name: /^Recent tasks$/i }).getByRole("button").filter({ hasText: NAME }).first();
  if (!(await row.waitFor({ timeout: 15000 }).then(() => true, () => false))) await skip("no QA fix task: the start stage didn't leave one");
  const [, mo, d, h, mi, title] = NAME.exec(clean(await row.innerText()));
  const now = Date.now(), at = Date.UTC(new Date(now).getUTCFullYear(), Number(mo) - 1, Number(d), Number(h), Number(mi));
  if (!(now - at >= 0 && now - at < 3_600_000)) await skip("the newest QA fix task is from another run");
  await qa.click(row, "This run's QA fix task");
  await qa.waitFor(log, "The task", { timeout: 10000 });
  return title;
}

/** Waits for the agent: "card" once one waits, "ended" once it has been quiet for 8 s with none, "working" when time is up. */
async function agentSays(ms) {
  let quiet = 0, answered = 0;
  for (let i = 0; i < ms / 500; i++) {
    if (await waiting.count()) return "card";
    if (await asking.count()) {
      if (answered++ === 3) return "working";
      qa.note(`the agent asked: ${clean(await asking.innerText()).slice(0, 200)}`);
      await qa.fill(pg.getByRole("textbox", { name: "Something else: your own answer" }), "QA check: your pick, as I asked, on one card.", { label: "Something else" });
      await qa.click(pg.getByRole("button", { name: "Send your answer" }), "Send your answer");
      quiet = 0;
    }
    quiet = (await stop.isVisible()) ? 0 : quiet + 1;
    if (quiet >= 16) return "ended";
    await qa.hold(500);
  }
  return "working";
}

/** The waiting card in full: every step opened, so nothing it would do is left unread. */
async function readCard() {
  const card = waiting.last();
  const closed = card.locator('[data-step] button[aria-expanded="false"]');
  for (let i = 0; i < 10 && (await closed.count()); i++) await closed.first().click();
  const steps = (await card.locator("[data-step-title]").allInnerTexts()).map(clean);
  const titles = steps.length ? steps : [clean(await card.getByRole("heading").first().innerText())];
  const answers = (await card.locator("[data-card-actions] button").allInnerTexts()).map(clean);
  qa.note(`card: ${titles.join(" | ")} (answers: ${answers.join(", ")})`);
  return { card, id: await card.getAttribute("data-action-id"), titles, answers, tags: [...(await card.innerText()).matchAll(/Tag: (.+)/g)].map((m) => m[1].trim()) };
}

/** The one order a card is about when it holds only these steps, each at most once, with our tag alone; else null. */
function onlyOrder({ titles, tags }, allowed) {
  const hits = titles.map((t) => allowed.map((re) => re.exec(t)?.[1]));
  const orders = hits.map((h) => h.find((o) => o !== undefined));
  const once = allowed.every((_, i) => hits.filter((h) => h[i] !== undefined).length <= 1);
  const tagged = hits.filter((h) => h[0] !== undefined).length;
  return once && orders[0] !== undefined && orders.every((o) => o === orders[0]) && tags.length === tagged && tags.every((t) => t === TAG) ? orders[0] : null;
}

async function sayNoToWaiting() {
  for (let i = 0; i < 5 && (await waiting.count()); i++) {
    await waiting.last().getByRole("button", { name: "No", exact: true }).click();
    qa.note("answered No on a waiting card");
    await qa.hold(1200);
  }
}

/** Approves the waiting card if it is only what we asked for, and follows it until it settles. Null when it wasn't approved. */
async function approveOnly(allowed, what) {
  const read = await readCard();
  const order = onlyOrder(read, allowed);
  if (!(await qa.check(`The card holds only ${what}, on one order`, async () => order !== null))) {
    await sayNoToWaiting();
    return null;
  }
  if (read.titles.length < 2) await qa.check(`SKIPPED: the card has only "${read.titles[0]}", so the other step isn't checked`, async () => false);
  await qa.click(read.card.getByRole("button", { name: /^(Approve|Allow once)/ }).first(), read.answers[0]);
  // A card that went out folds into the turn's steps about 1.5 s after it settles: keep its last words. textContent, since
  // the outcome is drawn word by word.
  let state = "waiting", text = "";
  for (let i = 0; i < 120; i++) {
    const now = await pg.evaluate((id) => {
      const el = document.querySelector(`[data-action-id="${id}"]`);
      return el ? { state: el.getAttribute("data-action-card"), text: el.textContent } : null;
    }, read.id);
    if (now === null) break;
    ({ state, text } = now);
    if (state === "failed" || state === "needs_check") break;
    await qa.hold(250);
  }
  qa.note(`order ${order}, card ${state}: ${clean(text).slice(-300)}`);
  // The app's own words (server/outbox/group/card.ts stepsResult); a card of one step has none of these.
  const n = read.titles.length, all = n === 2 ? "Both steps are done." : `All ${n} steps are done.`;
  await qa.check(`Every step is done (order ${order})`, async () => state === "sent" && (n === 1 || text.includes(all)));
  return order;
}

/** What Today says of this problem, once its card is in Handled today; its note while it is still to do. */
async function onToday(title) {
  await qa.click(pg.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Today" }), "Today");
  await qa.waitFor(pg.getByRole("tablist", { name: "Today's cards" }), "Today's cards", { timeout: 10000 });
  const tab = pg.getByRole("tab", { name: /^Handled today/ });
  let note = "";
  for (let i = 0; i < 12; i++) {
    if (await tab.evaluate((el) => !el.disabled)) await tab.click();
    const dot = pg.getByRole("group", { name: "Cards by band" }).getByRole("button", { name: title }).first();
    if (await dot.count()) await dot.click();
    await qa.hold(900);
    if ((await front.count()) && (await front.getAttribute("aria-label")).startsWith(title)) {
      const done = front.locator('[data-fix-note="finished"]');
      if (await done.count()) return { closed: true, line: clean(await done.innerText()) };
      if (await front.locator("[data-fix-note]").count()) note = clean(await front.locator("[data-fix-note]").innerText());
    }
  }
  return { closed: false, line: note };
}

const STAGES = {
  async start() {
    await qa.step("The four actions this needs are on in Shopify's Permissions", async () => {
      await qa.waitFor(pg.getByRole("heading", { level: 1, name: "Shopify", exact: true }), "Shopify", { timeout: 20000 });
      await qa.click(main.getByRole("button", { name: /^Show all \d+$/ }), "Show all");
      const off = [];
      for (const name of ["Add tags to orders", "Remove tags from orders", "Hold orders", "Release order holds"]) {
        const ask = main.getByRole("radiogroup", { name: `Permission for ${name}`, exact: true }).getByRole("radio", { name: "Ask first", exact: true });
        if (!(await ask.count()) || (await ask.getAttribute("aria-checked")) !== "true") off.push(name);
      }
      if (off.length) await skip(`set ${off.join(", ")} to Ask first in Plugins > Connectors, Shopify, Permissions. Nothing was started`);
      await main.getByRole("radiogroup", { name: "Permission for Hold orders", exact: true }).scrollIntoViewIfNeeded();
    });

    let title = "";
    await qa.step("Today's cards name what the agent can do", async () => {
      await pg.goto("__TARGET__/#/today");
      await qa.waitFor(pg.locator("h1").first(), "Today", { timeout: 15000 });
      if (!(await dock.waitFor({ timeout: 10000 }).then(() => true, () => false))) await skip("Today has no problem to fix now. Run the store check, or film on a day with one");
      // The kinds whose fix is a Shopify change first, since the agent then proposes a card by itself; then the ones that
      // only read or guide, which need asking. A stopped fix (Try again) may be someone's real task: left alone.
      const FIRST = ["Stop overselling", "Pause selling", "Restock the items"];
      const LAST = ["Find the cause", "Plan the reorder", "Prepare the order", "Add delivery days", "Add minimum order", "Add pack size", "Add supplier", "Refund the payments"];
      const found = [];
      const n = await dots.count();
      for (let i = 0; i < Math.min(n, 12); i++) {
        if ((await dots.nth(i).getAttribute("data-band-dot")) === "handled") continue;
        await dots.nth(i).click();
        await qa.hold(700);
        const name = await front.getAttribute("aria-label");
        const button = dock.locator("[data-ring-main]");
        const label = (await button.count()) ? clean(await button.innerText()) : null;
        const agent = (await pg.locator("[data-ring-hint]").innerText()).includes("Nothing changes until you approve it.");
        const guide = (await front.innerText()).includes("walk you through it.");
        qa.note(`${name}: ${label ?? "no fix button"}`);
        if (label !== null && (agent || guide)) found.push({ i, name, rank: FIRST.includes(label) ? 0 : LAST.includes(label) ? 3 : agent ? 1 : 2 });
      }
      if (!found.length) await skip("no card offers a fresh fix (see the notes for each card's button)");
      const pick = found.sort((a, b) => a.rank - b.rank)[0];
      title = pick.name;
      await qa.click(dots.nth(pick.i), title);
      await qa.hold(900);
      await qa.check("The picked card is in front, with Ask Inhouse beside its fix", async () =>
        (await front.getAttribute("aria-label")) === title && (await dock.getByRole("button", { name: "Ask Inhouse" }).isVisible()));
    });

    await qa.step("Its button starts the fix in a task", async () => {
      await qa.click(dock.locator("[data-ring-main]"), "The fix button");
      await qa.waitFor(log.getByText("Your Inhouse agent started on this problem from Today."), "The fix's task", { timeout: 20000 });
      qa.note(`task ${await hash()}`);
    });

    await qa.step("The task gets a QA name", async () => {
      const name = `QA fix ${new Date().toISOString().slice(5, 16).replace(/[-T:]/g, "")} [${title.slice(0, 60).trim()}]`;
      const bar = pg.getByRole("banner");
      await qa.click(bar.getByRole("button", { name: "Task actions" }), "Task actions");
      await qa.click(pg.getByRole("menuitem", { name: "Rename" }), "Rename");
      await qa.fill(bar.getByRole("textbox", { name: "Task title" }), name, { label: "Task title" });
      await pg.keyboard.press("Enter");
      await qa.waitFor(pg.getByRole("group", { name: /^Recent tasks$/i }).getByRole("button").filter({ hasText: name }), "Its QA name in the sidebar", { timeout: 8000 });
    });
  },

  async card() {
    await qa.step("The agent reads the store again and answers with one card", async () => {
      await openTask();
      const got = await agentSays(75000);
      if (got === "card") {
        const { answers } = await readCard();
        await qa.check("One card for the whole fix", async () => (await waiting.count()) === 1);
        await qa.check("No Always allow in a fix", async () => !answers.some((a) => /^Always allow/.test(a)));
      } else if (got === "ended") {
        const said = log.locator("[data-answer-card]").last();
        qa.note(`NOT CHECKED: the agent's own card. It proposed nothing for this problem: ${(await said.count()) ? clean(await said.innerText()).slice(0, 300) : "no answer"}`);
        await qa.fill(box, `QA check on a test store: propose adding the tag ${TAG} to one paid order that hasn't shipped, as a change for me to approve. Nothing else.`, { label: "Message" });
        await qa.click(pg.getByRole("button", { name: "Send", exact: true }), "Send");
        await qa.waitFor(stop, "The agent starts on it", { timeout: 15000 });
      } else qa.note("The agent is still at work after 75 s: the next stage waits on.");
    });
  },

  async change() {
    await qa.step("Change something sends the card back, with nothing sent out", async () => {
      await openTask();
      if ((await agentSays(70000)) !== "card") await skip("no card came to ask a change of");
      const { card, id, answers } = await readCard();
      await qa.check("Change something sits just before No", async () => answers.indexOf("Change something") >= 0 && answers.indexOf("No") === answers.indexOf("Change something") + 1);
      await qa.click(card.getByRole("button", { name: "Change something" }), "Change something");
      await qa.fill(card.getByRole("textbox", { name: "What should change?" }), CHANGE, { label: "What should change?" });
      await qa.click(card.getByRole("button", { name: "Send change" }), "Send change");
      await qa.waitFor(pg.getByText("Sent back. Your Inhouse agent will draft it again."), "Sent back", { timeout: 8000 });
      await qa.check("That card no longer waits", async () => (await log.locator(`[data-action-id="${id}"][data-action-card="waiting"]`).count()) === 0);
    });
  },

  async approve() {
    await qa.step("The new version is one card with only what I asked for, and one yes runs it", async () => {
      await openTask();
      if ((await agentSays(60000)) !== "card") await skip("no new version came");
      await qa.check("One new card", async () => (await waiting.count()) === 1);
      const order = await approveOnly(ADD, `the tag ${TAG} and a hold`);
      if (order !== null) qa.note(`UNTIL THE RELEASE STAGE: order ${order} may carry the tag ${TAG} and a hold.`);
    });
  },

  async result() {
    let title = "", task = "", line = "";
    const COUNTED = /^(1 order on hold\. What’s left won’t ship until the hold is released\.( 1 other change done\.)?|1 change done\.)/;
    await qa.step("The agent reports back in the task", async () => {
      title = await openTask();
      task = await hash();
      const got = await agentSays(50000);
      if (got === "card") { qa.note("the agent asked for more: No"); await sayNoToWaiting(); }
      await qa.check("The agent finished, asking for nothing more", async () => got === "ended");
      const said = clean(await log.locator("[data-answer-card]").last().innerText());
      qa.note(`report (judge that it's honest): ${said.slice(0, 600)}`);
      await qa.check("It reports in words", async () => said.length > 40);
    });
    await qa.step("Today says what was counted", async () => {
      const seen = await onToday(title);
      line = seen.line;
      qa.note(`Today: ${line}`);
      await qa.check("The card is in Handled today", async () => seen.closed);
      await qa.check("Its line is the count, with a held order never called done", async () => COUNTED.test(line));
    });
    await qa.step("A reload keeps it, and Open task goes to the task", async () => {
      await pg.reload();
      const again = await onToday(title);
      await qa.check("The same line", async () => again.closed && again.line === line);
      await qa.click(dock.getByRole("button", { name: "Open task" }), "Open task");
      await qa.waitFor(log, "The task", { timeout: 8000 });
      await qa.check("It's the fix's task", async () => (await hash()) === task);
    });
  },

  async undo() {
    await qa.step("Ask for all of it to be undone", async () => {
      await openTask();
      await sayNoToWaiting();
      await qa.waitFor(stop, "The agent is free", { state: "hidden", timeout: 40000 });
      await qa.fill(box, `QA check: undo what went out in this task. On that same order remove the tag ${TAG} and release your hold, both on one card, and nothing else. If neither went out, say so and propose nothing.`, { label: "Message" });
      await qa.click(pg.getByRole("button", { name: "Send", exact: true }), "Send");
      await qa.waitFor(stop, "The agent starts on it", { timeout: 15000 });
    });
  },

  async release() {
    await qa.step("One yes releases the hold and takes the tag off", async () => {
      await openTask();
      if ((await agentSays(60000)) !== "card") await skip(`no undo card came. If the approve stage put anything on an order, release its hold and remove ${TAG} by hand`);
      const order = await approveOnly(UNDO, "the tag's removal and the release");
      if (order === null) qa.note(`BY HAND: release the hold and remove ${TAG} on the order the approve stage named.`);
    });
  },

  async tidy() {
    let title = "";
    await qa.step("Nothing is left waiting in the task", async () => {
      title = await openTask();
      const got = await agentSays(50000);
      if (got === "card") await sayNoToWaiting();
      await qa.check("No card waits", async () => (await waiting.count()) === 0);
      await qa.check("The agent is done", async () => got !== "working");
    });
    await qa.step("Today no longer says an order is on hold", async () => {
      const { closed, line } = await onToday(title);
      qa.note(`Today: ${line}`);
      await qa.check("Its line has moved on from the hold", async () => closed && line !== "" && !/on hold/.test(line));
      qa.note("STAYS: the QA fix task, its lines in Activity and the audit log, and Today's card in Handled today. The problem itself was not fixed, so a later check may bring it back.");
    });
  },
};

if (!Object.hasOwn(STAGES, STAGE)) throw new Error(`no stage "${STAGE}": ${Object.keys(STAGES).join(", ")}`);
await STAGES[STAGE]();
