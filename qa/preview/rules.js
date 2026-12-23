// Preview (demo build, no sign-in): the check learns from a No (docs/features/today.md). Not a problem asks why, a reason
// becomes a rule only once its sentence is confirmed, the rules are listed with who made them, Undo takes the rule back
// with the card; and what a rule left out has its own line on Today, where the rule can be removed.
// The scenario is saved in the browser: the finally puts Normal back.
const pg = await qa.open("__TARGET__/?demo#/today");
await pg.setViewportSize({ width: 1440, height: 900 });
const main = pg.getByRole("main");
const front = pg.locator("main article[data-front]");
const cards = pg.locator("main [data-finding]");
const dock = pg.getByRole("toolbar", { name: "Card actions" });
const hint = pg.locator("[data-ring-hint], [data-list-hint]");
const rules = pg.getByRole("dialog", { name: "Rules for the check" });
const says = async (loc) => (await loc.innerText()).replace(/\s+/g, " ").trim();
const LATE = "Paid orders still not shipped";

async function scenario(name) {
  await pg.getByRole("button", { name: /^Demo switches:/ }).click();
  const panel = pg.getByRole("dialog", { name: "Demo switches" });
  await panel.getByRole("button", { name, exact: true }).click();
  await panel.getByRole("button", { name: "Close demo switches" }).click();
  await pg.reload();
}

try {
  let before = 0;
  await scenario("Busy morning");
  await qa.step("Not a problem asks why", async () => {
    await qa.waitFor(front, "The front card", { timeout: 15000 });
    before = await cards.count();
    if ((await front.getAttribute("aria-label")) !== LATE) await qa.click(pg.getByRole("group", { name: "Cards by band" }).getByRole("button", { name: LATE, exact: true }), LATE);
    await qa.waitFor(pg.locator(`main article[data-front][aria-label="${LATE}"]`), "The late orders are in front", { timeout: 4000 });
    await qa.click(dock.getByRole("button", { name: "Not a problem", exact: true }), "Not a problem");
    await qa.waitFor(front.getByRole("heading", { name: "Why isn't this a problem?" }), "It asks why", { timeout: 4000 });
    await qa.check("One-tap reasons, and my own words", async () => (await front.locator("[data-reason]").count()) === 3 && await front.getByRole("textbox", { name: "Your own words" }).isVisible());
  });

  await qa.step("The reason becomes a rule only when I confirm it", async () => {
    await qa.click(front.getByRole("button", { name: "The customer asked us to wait" }), "The customer asked us to wait");
    await qa.waitFor(front.getByRole("heading", { name: "Leave these out from now on?" }), "It offers a rule", { timeout: 4000 });
    await qa.check("The rule in one sentence", async () => (await says(front.locator("[data-rule-sentence]"))) === "Ignore orders a customer asked us to hold in late orders.");
    await qa.check("Nothing left Today yet", async () => (await cards.count()) === before);
    await qa.hold(800);
    await qa.click(front.getByRole("button", { name: "Save the rule" }), "Save the rule");
    await qa.waitFor(hint.getByText("Rule saved."), "Rule saved", { timeout: 4000 });
    await qa.check("The card is set aside", async () => (await cards.count()) === before - 1);
  });

  await qa.step("The rules are listed, with who made them", async () => {
    await qa.click(hint.getByRole("button", { name: "See the rules" }), "See the rules");
    const mine = rules.locator("[data-check-rule]").filter({ hasText: "Ignore orders a customer asked us to hold in late orders" });
    await qa.waitFor(mine, "My rule", { timeout: 4000 });
    await qa.check("It can be removed", async () => await mine.getByRole("button", { name: /^Remove: / }).isVisible());
    await qa.hold(700);
    await pg.keyboard.press("Escape");
    await qa.waitFor(rules, "The list closes", { state: "hidden", timeout: 4000 });
  });

  await qa.step("Undo brings the card back", async () => {
    await qa.click(hint.getByRole("button", { name: "Undo", exact: true }), "Undo");
    await qa.waitFor(pg.locator(`main article[data-front][aria-label="${LATE}"]`), "The late orders are back", { timeout: 4000 });
  });

  await qa.step("What a rule left out is said on Today, and the rule can go", async () => {
    await scenario("Normal");
    const line = main.getByRole("button", { name: "Left out by your rule: 2 late orders" });
    await qa.waitFor(line, "The line for what was left out", { timeout: 15000 });
    await qa.click(line, "Left out by your rule: 2 late orders");
    const row = rules.locator("[data-check-rule]").filter({ hasText: "Ignore preorders in late orders" });
    await qa.waitFor(row, "The rule behind it", { timeout: 4000 });
    await qa.check("What it left out at the last check", async () => (await says(row)).includes("Left out 2 late orders at the last check"));
    await qa.click(row.getByRole("button", { name: "Remove: Ignore preorders in late orders" }), "Remove");
    await qa.check("It says when the check stops using it", async () => (await says(row)).includes("stops using it."));
    await qa.click(row.getByRole("button", { name: "Undo: Ignore preorders in late orders" }), "Undo");
    await pg.keyboard.press("Escape");
  });
} finally {
  await pg.reload();
  await scenario("Normal");
}
