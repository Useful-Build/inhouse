// House: the store check learns from a No (docs/features/today.md), in stages: rule, check, after. The first calm card
// gets a rule, a real check runs with it, and Today says what the rule left out; then the rule is removed, so nothing
// of the run stays but its Activity lines. Only a card that is not red is set aside. `rule` keeps the id of the rule its
// Save made in the page's storage, under one QA key (the only one read here); `after` removes that rule alone, or none.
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
const KEY = "qa-check-rule";
// What the rules route answers the page, held in the page until its next load: Save's answer (POST) and the list the
// rules window draws (GET). The page's own fetch is wrapped for it, as the speed probe wraps the chat socket.
const watch = () => pg.evaluate(() => {
  const real = window.fetch, seen = (window.__qaRules = {});
  window.fetch = async (url, init) => {
    const res = await real.call(window, url, init);
    if (res.ok && String(url).endsWith("/api/today/rules")) res.clone().json().then((body) => { seen[init?.method ?? "GET"] = body; }, () => {});
    return res;
  };
});
async function answered(method) {
  for (let i = 0; i < 16; i++) {
    const body = await pg.evaluate((m) => window.__qaRules[m] ?? null, method);
    if (body) return body;
    await qa.hold(250);
  }
  await skip(`the rules route gave the page no ${method} answer`);
}

const STAGES = {
  async rule() {
    let sentence = "";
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
      await watch();
      await qa.click(front.getByRole("button", { name: "Save the rule" }), "Save the rule");
      await qa.waitFor(hint.getByText("Rule saved."), "Rule saved", { timeout: 10000 });
      const saved = await answered("POST");
      // The same rule, open already, is answered instead of a new one: it isn't this run's, so `after` gets no id for it.
      if (saved.added !== true) await skip("the same rule was open already, so this run made none of its own");
      await pg.evaluate(([key, id]) => localStorage.setItem(key, id), [KEY, saved.rule.id]);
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
    let row;
    await qa.step("The check ended, and followed the rule", async () => {
      const id = await pg.evaluate((key) => localStorage.getItem(key), KEY);
      if (!id) await skip("the rule stage kept no rule of this run, so none is removed");
      const left = main.locator("[data-left-out]");
      await qa.waitFor(left, "What the rule left out", { timeout: 90000 });
      qa.note(`Today: ${await says(left)}`);
      await watch();
      await qa.click(left, "What was left out");
      // The window draws the list it read, row for row, so this run's rule is the row at its id's place in that list.
      const list = (await answered("GET")).rules;
      const at = list.findIndex((r) => r.id === id);
      if (at < 0) await skip("this run's rule isn't open any more, so none is removed");
      const all = rules.locator("[data-check-rule]");
      row = all.nth(at);
      await qa.waitFor(row, "This run's rule", { timeout: 4000 });
      const text = await says(row);
      if ((await all.count()) !== list.length || ![list[at].words, ...list[at].skus].every((w) => text.includes(w))) await skip("the window's rows aren't the list it read, so none is removed");
      await qa.waitFor(row.getByText(/Left out .+ at the last check/), "The rule says what it left out", { timeout: 8000 });
      await qa.hold(900);
    });
    await qa.step("The rule can be removed", async () => {
      const button = row.getByRole("button", { name: /^Remove: / });
      qa.note(`removes ${await button.getAttribute("aria-label")}`);
      await qa.click(button, "Remove");
      await qa.waitFor(row.getByRole("button", { name: /^Undo: / }), "Removed", { timeout: 8000 });
      await pg.evaluate((key) => localStorage.removeItem(key), KEY);
      await qa.check("It says when the check stops using it", async () => (await says(row)).includes("stops using it."));
    });
  },
};
if (!Object.hasOwn(STAGES, STAGE)) throw new Error(`no stage "${STAGE}": ${Object.keys(STAGES).join(", ")}`);
await STAGES[STAGE]();
