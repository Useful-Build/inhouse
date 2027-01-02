// Preview (demo build, no sign-in): "Results" (docs/features/today.md). Monday's line on Today opens last week; October
// says the most pressing thing in one line, over four figures; each figure opens the records behind it, and the refunds
// listed add up to the amount beside them. The scenario is saved in the browser: the finally puts Normal back.
// qa-include: lib/demo.js
const pg = await qa.open("__TARGET__/?demo#/today");
await pg.setViewportSize({ width: 1440, height: 900 });
const main = pg.getByRole("main");
const sentence = pg.locator("[data-results-sentence]");
const period = pg.locator("[data-results-period]");
const proof = pg.getByRole("dialog");
const rows = proof.locator("[data-results-row]");

/** Opens a figure: it says its number, and the list behind it is that long. */
async function proves(label, number, count) {
  const figure = main.getByRole("button", { name: new RegExp(`^${label}`) });
  const name = `${label} ${number}`;
  await qa.check(`The figure reads "${name}"`, async () => (await says(figure)).replace(/chevron_right\s*/, "").startsWith(name));
  await qa.click(figure, name);
  await qa.waitFor(rows.first(), "The records behind it", { timeout: 4000 });
  await qa.check(`${count} records for "${name}"`, async () => (await rows.count()) === count);
  await qa.hold(700);
  await pg.keyboard.press("Escape");
  await qa.waitFor(proof, "The list closes", { state: "hidden", timeout: 4000 });
}

try {
  await scenario("Normal");
  await qa.step("Today says on Monday what last week achieved", async () => {
    const line = pg.locator("[data-last-week]");
    await qa.waitFor(line, "Last week's line", { timeout: 15000 });
    await qa.check("Found, approved and held, in one line", async () => (await says(line)).includes("Last week: 6 problems found, 8 changes made, 4 of 5 earlier fixes held."));
    await qa.click(line.getByRole("button", { name: "Open Results" }), "Open Results");
    await qa.waitFor(main.getByRole("heading", { name: "Results", level: 1 }), "Results", { timeout: 5000 });
    await qa.check("It opened last week", async () => (await says(period)) === "Nov 9 to Nov 15");
    await qa.check("Fixes under 7 days old aren't called held", async () => (await main.getByText(/^Check after /).count()) === 4);
  });

  await qa.step("Any month: October in one line", async () => {
    await qa.click(main.getByRole("radio", { name: "Month", exact: true }), "Month");
    await qa.click(main.getByRole("button", { name: "Earlier month" }), "Earlier month");
    await qa.check("October", async () => (await says(period)) === "Oct 2026");
    await qa.check("The most pressing thing", async () => (await says(sentence)) === "2 fixes came back.");
    await qa.check("A fix that came back says so", async () => (await main.getByText("Came back", { exact: true }).count()) === 2);
    await qa.check("No estimate of money saved", async () => !/saved|recovered|estimat/i.test(await says(main)));
  });

  await qa.step("Each figure opens its records", async () => {
    await proves("Problems found", "14", 14);
    await proves("Fixes held", "8 of 11", 8);
  });

  await qa.step("The refunds listed add up to the amount", async () => {
    const money = main.getByRole("region", { name: "Money on your records" }).getByRole("button");
    await qa.check("$605.50 in refunds", async () => (await says(money)).includes("$605.50"));
    await qa.click(money, "The refunds");
    await qa.waitFor(rows.first(), "The refunds, one by one", { timeout: 4000 });
    const amounts = (await rows.allInnerTexts()).map((t) => Number(/\$([\d.]+)\s*$/.exec(t.trim())?.[1]));
    qa.note(`refunds: ${amounts.join(" + ")}`);
    await qa.check("They add up to it", async () => amounts.reduce((a, b) => a + b, 0) === 605.5);
    await pg.keyboard.press("Escape");
  });

  await qa.step("Before the first check there's nothing to claim", async () => {
    await scenario("First day");
    await pg.evaluate(() => { location.hash = "#/results"; });
    await qa.waitFor(sentence, "The sentence", { timeout: 10000 });
    await qa.check("It says so, with no zeros", async () => (await says(sentence)) === "No checks ran in this time, so there is nothing to show.");
  });
} finally {
  await pg.reload();
  await scenario("Normal");
}
