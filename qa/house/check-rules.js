// House: the store check learns from a No (docs/features/today.md), in stages: rule, check, after. The first calm card
// gets a rule, a real check runs with it, and Today says what the rule left out; then the rule is removed, so nothing
// of the run stays but its Activity lines. Only a card that is not red is set aside.
// qa-interval: 1000
const STAGE = "__ARG__";
const pg = await qa.open(STAGE === "check" ? "__TARGET__/#/routines" : "__TARGET__/#/today");
await pg.setViewportSize({ width: 1440, height: 900 });
const main = pg.getByRole("main");
const front = pg.locator("main article[data-front]");
const dock = pg.getByRole("toolbar", { name: "Card actions" });
const dots = pg.getByRole("group", { name: "Cards by band" }).getByRole("button");
const hint = pg.locator("[data-ring-hint], [data-list-hint]");
const rules = pg.getByRole("dialog", { name: "Rules for the check" });
const says = async (loc) => (await loc.innerText()).replace(/\s+/g, " ").trim();
async function skip(why) {
  await qa.check(`SKIPPED: ${why}`, async () => false);
  throw new Error(why);
}

const STAGES = {
  async rule() {
    let sentence = "";
    // `after` removes the one open rule, so there may be none before this run's.
    await qa.step("No rule is open yet", async () => {
      await pg.goto("__TARGET__/#/routines");
      await qa.click(main.getByRole("button", { name: /Store check/ }).first(), "Store check");
      await qa.click(pg.locator("[data-check-rules]"), "Rules");
      const none = rules.getByText(/^No rules yet\./);
      if (!(await none.waitFor({ timeout: 8000 }).then(() => true, () => false))) await skip("a rule is open already: this run could remove a teammate's");
      await pg.goto("__TARGET__/#/today");
      await pg.reload();
    });
    await qa.step("Not a problem asks why", async () => {
      if (!(await dock.waitFor({ timeout: 20000 }).then(() => true, () => false))) await skip("Today has no card to set aside");
      let picked = false;
      for (let i = 0, n = Math.min(await dots.count(), 12); i < n && !picked; i++) {
        if ((await dots.nth(i).getAttribute("data-band-dot")) === "handled") continue;
        await dots.nth(i).click();
        await qa.hold(700);
        if (/now/i.test(await says(front.locator("[data-band-chip]")))) continue;
        await dock.getByRole("button", { name: "Not a problem", exact: true }).click();
        await qa.hold(900);
        picked = (await front.locator("[data-reason]").count()) > 0;
        // A card no rule can be made from goes at once: bring it back.
        if (!picked && (await hint.getByRole("button", { name: "Undo", exact: true }).count())) await hint.getByRole("button", { name: "Undo", exact: true }).click();
      }
      if (!picked) await skip("no calm card a rule can be made from");
      qa.note(`card: ${await front.getAttribute("aria-label")}`);
      await qa.check("One-tap reasons, and my own words", async () => (await front.locator("[data-reason]").count()) === 3 && await front.getByRole("textbox", { name: "Your own words" }).isVisible());
    });
    await qa.step("The reason becomes a rule I confirm", async () => {
      await qa.click(front.locator("[data-reason]").first(), "The first reason");
      sentence = await says(front.locator("[data-rule-sentence]"));
      qa.note(`rule: ${sentence}`);
      await qa.click(front.getByRole("button", { name: "Save the rule" }), "Save the rule");
      await qa.waitFor(hint.getByText("Rule saved."), "Rule saved", { timeout: 10000 });
    });
    await qa.step("It's listed, and a reload keeps it", async () => {
      await qa.click(hint.getByRole("button", { name: "See the rules" }), "See the rules");
      await qa.waitFor(rules.locator('[data-check-rule="open"]').filter({ hasText: sentence.replace(/\.$/, "") }).first(), "My rule", { timeout: 8000 });
      await qa.hold(800);
      await pg.reload();
      await qa.waitFor(main.locator("h1").first(), "Today", { timeout: 20000 });
      await qa.check("The card stays set aside", async () => (await hint.count()) === 0 || !(await says(hint)).includes("Rule saved."));
    });
  },

  async check() {
    await qa.step("A real check runs with the rule", async () => {
      const row = main.getByRole("button", { name: /Store check/ }).first();
      await qa.waitFor(row, "The store check", { timeout: 20000 });
      await qa.click(row, "Store check");
      await qa.click(pg.getByRole("button", { name: "Run now", exact: true }), "Run now");
      await pg.goto("__TARGET__/#/today");
      await qa.waitFor(main.getByText(/Checking/).first(), "Today shows the check at work", { timeout: 60000 });
      await qa.hold(8000);
      qa.note(`progress: ${(await says(main)).slice(0, 400)}`);
    });
  },

  async after() {
    await qa.step("The check ended, and followed the rule", async () => {
      const left = main.locator("[data-left-out]");
      await qa.waitFor(left, "What the rule left out", { timeout: 90000 });
      qa.note(`Today: ${await says(left)}`);
      await qa.click(left, "What was left out");
      await qa.waitFor(rules.getByText(/Left out .+ at the last check/).first(), "The rule says what it left out", { timeout: 8000 });
      await qa.hold(900);
    });
    await qa.step("The rule can be removed", async () => {
      const open = rules.locator('[data-check-rule="open"]');
      // With another rule open there's no telling which one is this run's: a person removes it by hand.
      if ((await open.count()) !== 1) await skip("more than one rule is open");
      const mine = open.filter({ hasText: /Left out .+ at the last check/ });
      const button = mine.getByRole("button", { name: /^Remove: / });
      qa.note(`removes ${await button.getAttribute("aria-label")}`);
      await qa.click(button, "Remove");
      await qa.waitFor(rules.locator('[data-check-rule="removed"]'), "Removed", { timeout: 8000 });
      await qa.check("It says when the check stops using it", async () => (await says(rules)).includes("stops using it."));
    });
  },
};
if (!Object.hasOwn(STAGES, STAGE)) throw new Error(`no stage "${STAGE}": ${Object.keys(STAGES).join(", ")}`);
await STAGES[STAGE]();
