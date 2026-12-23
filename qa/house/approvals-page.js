// House: approvals in a minute (docs/features/approvals.md), in stages: ask1, ask2, answer. Two tasks each ask to tag one
// unshipped test order, so two like requests wait. On Approvals they are one row and one card; the keyboard moves and
// opens; and No to all sends both back, so nothing on the store changes. Only a group holding our tag is answered.
// qa-interval: 1000
const STAGE = "__ARG__";
const pg = await qa.open(STAGE === "answer" ? "__TARGET__/#/approvals" : "__TARGET__/#/chats/new");
await pg.setViewportSize({ width: 1440, height: 900 });
const log = pg.getByRole("log", { name: "Conversation" });
const waiting = log.locator('[data-action-card="waiting"]');
const rows = pg.locator("[data-request]");
const open = pg.locator("[data-open-request]");
const said = pg.locator("[data-said]");
const TAG = "qa-like";
const says = async (loc) => (await loc.innerText()).replace(/\s+/g, " ").trim();
async function skip(why) {
  await qa.check(`SKIPPED: ${why}`, async () => false);
  throw new Error(why);
}
async function ask(which) {
  await qa.step(`A task asks to tag the ${which} order`, async () => {
    await qa.fill(pg.getByRole("textbox", { name: "Message Inhouse" }), `QA check on a test store: list the two newest paid orders that haven't shipped, then propose adding the tag ${TAG} to the ${which} of the two, as one change for me to approve. Nothing else.`, { label: "Message" });
    await qa.click(pg.getByRole("button", { name: "Send", exact: true }), "Send");
    await qa.waitFor(waiting, "Its card waits", { timeout: 90000 });
    qa.note(`card: ${(await says(waiting.last())).slice(0, 300)}`);
  });
}

const STAGES = {
  ask1: () => ask("newest"),
  ask2: () => ask("older"),
  async answer() {
    const group = pg.locator("[data-like-group]");
    await qa.step("A list on the left, the request in full on the right", async () => {
      await qa.waitFor(rows.first(), "The list", { timeout: 20000 });
      await qa.check("The first request is open", async () => await open.isVisible());
      qa.note(`list: ${(await rows.allInnerTexts()).map((t) => t.replace(/\s+/g, " ")).join(" | ").slice(0, 600)}`);
    });
    await qa.step("The keyboard moves down the list and opens the like requests", async () => {
      const ours = rows.filter({ hasText: TAG }).first();
      if (!(await ours.count())) await skip(`no row holds ${TAG}: the ask stages left no group`);
      for (let i = 0, n = await rows.count(); i <= n && !(await ours.evaluate((el) => el === document.activeElement)); i++) await pg.keyboard.press("ArrowDown");
      await qa.check("The arrows reach it", async () => await ours.evaluate((el) => el === document.activeElement));
      await pg.keyboard.press("Enter");
      await qa.waitFor(group, "One card for both", { timeout: 5000 });
      await qa.check("Two like requests on one card", async () => (await group.locator("[data-like-card]").count()) === 2 && (await says(group)).includes(TAG));
      await qa.check("The answers show their keys", async () => (await open.locator("kbd").count()) >= 2);
      await qa.hold(900);
    });
    await qa.step("One No answers both", async () => {
      await qa.click(group.getByRole("button", { name: "No to all" }), "No to all");
      await qa.waitFor(said, "What came of it", { timeout: 15000 });
      qa.note(`said: ${await says(said)}`);
      await qa.waitFor(rows.filter({ hasText: TAG }), "Both left the list", { state: "hidden", timeout: 15000 });
    });
    await qa.step("A reload agrees", async () => {
      await pg.reload();
      await qa.hold(4000);
      await qa.check("Neither waits any more", async () => (await rows.filter({ hasText: TAG }).count()) === 0);
      qa.note("STAYS: the two QA tasks and their lines in Activity. No order was tagged.");
    });
  },
};
if (!Object.hasOwn(STAGES, STAGE)) throw new Error(`no stage "${STAGE}": ${Object.keys(STAGES).join(", ")}`);
await STAGES[STAGE]();
