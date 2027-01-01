// House: "Results" against the brand's own records (docs/features/today.md). Read-only. Every figure of the month that
// opens a list adds up to it, and no line claims money saved. The line above the figures is words only, never a button.
const pg = await qa.open("__TARGET__/#/results");
await pg.setViewportSize({ width: 1440, height: 900 });
const main = pg.getByRole("main");
const sentence = pg.locator("[data-results-sentence]");
const proof = pg.getByRole("dialog");
// A figure with records is a button named by its label, then its number and a note. One with none isn't a button.
const figures = main.getByRole("button", { name: /^(Problems found|Changes approved|Went through|Fixes held)/ });
// A long list shows its first fifteen rows: the rest wait behind this button.
const more = proof.getByRole("button", { name: /^Show (all [\d,]+|\d+ more)/ });
const rows = proof.locator("[data-results-row]");
const says = async (loc) => (await loc.innerText()).replace(/\s+/g, " ").trim();
const leading = (t) => Number(/\d[\d,]*/.exec(t)?.[0].replace(/,/g, "") ?? NaN);

/**
 * What the list adds up to. Problems and fixes are one row each. A change's row says what became of it ("It went
 * through."), and a request that covered several records says so for each ("3 went through, 1 didn't happen."), as the
 * sentence counts them. Behind "went through", a row counts only what went through.
 */
async function total(name) {
  const done = name.startsWith("Went through");
  if (!done && !name.startsWith("Changes approved")) return rows.count();
  return (await rows.allInnerTexts()).reduce((sum, row) => {
    const line = row.split("\n").find((l) => /^Approved .* by /.test(l)) ?? "";
    const parts = [...line.matchAll(/(\d[\d,]*) (went through|didn't happen|to check|on the way)/g)]
      .filter((p) => !done || p[2] === "went through");
    if (parts.length > 0) return sum + parts.reduce((n, p) => n + leading(p[1]), 0);
    return sum + (!done || line.trimEnd().endsWith("It went through.") ? 1 : 0);
  }, 0);
}

/** Every figure with a number above 0 is a button, and the list behind each button adds up to it. */
async function prove() {
  for (const cell of await main.locator("[data-results-figure]").all()) {
    const text = (await says(cell)).replace("chevron_right", "");
    if (/^(Problems found|Changes approved|Went through|Fixes held)\s*[1-9]/.test(text))
      await qa.check(`"${text}" opens a list`, async () => (await cell.getByRole("button").count()) === 1);
  }
  const n = await figures.count();
  for (let i = 0; i < n; i++) {
    const name = await says(figures.nth(i));
    await qa.click(figures.nth(i), name);
    await qa.waitFor(rows.first(), "The records behind it", { timeout: 8000 });
    // Capped, so a button that never goes away can't hang the flow: rows still hidden then fail the count below.
    for (let k = 0; k < 30 && (await more.count()); k++) await more.click();
    await qa.check(`"${name}" lists ${leading(name)}`, async () => (await total(name)) === leading(name));
    await qa.hold(600);
    await pg.keyboard.press("Escape");
    await qa.waitFor(proof, "The list closes", { state: "hidden", timeout: 4000 });
  }
  return n;
}

await qa.step("This month, counted from the records", async () => {
  await qa.waitFor(main.getByRole("heading", { name: "Results", level: 1 }), "Results", { timeout: 20000 });
  await qa.click(main.getByRole("radio", { name: "Month", exact: true }), "Month");
  await qa.waitFor(sentence, "The month in one sentence", { timeout: 10000 });
  qa.note(`month: ${await says(sentence)}`);
  await qa.check("Something was found or done this month", async () => (await figures.count()) > 0);
  await prove();
});

await qa.step("No estimate of money saved", async () => {
  const text = await says(main);
  qa.note(`page: ${text.slice(0, 700)}`);
  await qa.check("Nothing says saved, recovered or estimated", async () => !/\b(saved|recovered|estimat\w*)\b/i.test(text));
});

await qa.step("An earlier period, and back", async () => {
  // The arrows stop at the month of the store's first check: with no month before this one, last week and the one before do.
  const month = await main.getByRole("button", { name: "Earlier month" }).isEnabled();
  if (!month) {
    qa.note("the first check was this month, so there is no month before it: going by week");
    await qa.click(main.getByRole("radio", { name: "Week", exact: true }), "Week");
    await qa.waitFor(sentence, "The week's sentence", { timeout: 10000 });
    qa.note(`week: ${await says(sentence)}`);
    await prove();
  }
  const unit = month ? "month" : "week";
  if (!(await main.getByRole("button", { name: `Earlier ${unit}` }).isEnabled())) {
    await qa.check("SKIPPED: the first check was this week, so there is no earlier period to open", async () => false);
    throw new Error("no earlier period");
  }
  await qa.click(main.getByRole("button", { name: `Earlier ${unit}` }), `Earlier ${unit}`);
  await qa.waitFor(sentence, "Its sentence", { timeout: 10000 });
  qa.note(`earlier ${unit}: ${await says(sentence)}`);
  await prove();
  await qa.click(main.getByRole("button", { name: `Next ${unit}` }), `Next ${unit}`);
});

await qa.step("A reload keeps the page", async () => {
  await pg.reload();
  await qa.waitFor(sentence, "The sentence", { timeout: 20000 });
});
