// Preview (demo build, no sign-in): "Results" (docs/features/today.md). Monday's line on Today opens last week; October
// says in one sentence what was found, approved, done and held; each number opens the records behind it, and the refunds
// listed add up to the amount beside them. The scenario is saved in the browser: the finally puts Normal back.
const pg = await qa.open("__TARGET__/?demo#/today");
await pg.setViewportSize({ width: 1440, height: 900 });
const main = pg.getByRole("main");
const sentence = pg.locator("[data-results-sentence]");
const period = pg.locator("[data-results-period]");
const proof = pg.getByRole("dialog");
const rows = proof.locator("[data-results-row]");
const says = async (loc) => (await loc.innerText()).replace(/\s+/g, " ").trim();

async function scenario(name) {
  await pg.getByRole("button", { name: /^Demo switches:/ }).click();
  const panel = pg.getByRole("dialog", { name: "Demo switches" });
  await panel.getByRole("button", { name, exact: true }).click();
  await panel.getByRole("button", { name: "Close demo switches" }).click();
  await pg.reload();
}
/** Opens a number of the sentence: the list behind it is as long as the number says. */
async function proves(name, count) {
  await qa.click(sentence.getByRole("button", { name }), name);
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
    await qa.check("Found, approved and held, in one line", async () => (await says(line)).includes("Last week I found 6 problems and made 8 changes your team approved. 4 of 5 fixes from the week before held."));
    await qa.click(line.getByRole("button", { name: "Open Results" }), "Open Results");
    await qa.waitFor(main.getByRole("heading", { name: "Results", level: 1 }), "Results", { timeout: 5000 });
    await qa.check("It opened last week", async () => (await says(period)) === "Nov 9 to Nov 15");
    await qa.check("Fixes under 7 days old aren't called held", async () => (await main.getByText("Too early to say.").count()) === 4);
  });

  await qa.step("Any month: October in one sentence", async () => {
    await qa.click(main.getByRole("radio", { name: "Month", exact: true }), "Month");
    await qa.click(main.getByRole("button", { name: "Earlier month" }), "Earlier month");
    await qa.check("October", async () => (await says(period)) === "Oct 2026");
    await qa.check("What was found, approved, done and held", async () => (await says(sentence)) === "I found 14 problems. Your team approved 33 changes and 32 went through. A week later, 8 of 11 fixes had held.");
    await qa.check("A fix that came back says so", async () => (await main.getByText("Came back.").count()) === 2);
    await qa.check("No estimate of money saved", async () => !/saved|recovered|estimat/i.test(await says(main)));
  });

  await qa.step("Each number opens its records", async () => {
    await proves("14 problems", 14);
    await proves("8 of 11 fixes had held", 8);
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
