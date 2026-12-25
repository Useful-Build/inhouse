// House: "Results" against the brand's own records (docs/features/today.md). Read-only. Every number of the month's
// sentence opens a list that adds up to it, and no line claims money saved.
const pg = await qa.open("__TARGET__/#/results");
await pg.setViewportSize({ width: 1440, height: 900 });
const main = pg.getByRole("main");
const sentence = pg.locator("[data-results-sentence]");
const proof = pg.getByRole("dialog");
const rows = proof.locator("[data-results-row]");
const says = async (loc) => (await loc.innerText()).replace(/\s+/g, " ").trim();
const leading = (t) => Number(/\d[\d,]*/.exec(t)?.[0].replace(/,/g, "") ?? NaN);

/**
 * What the list adds up to. Problems and fixes are one row each. A change's row says what became of it ("It went
 * through."), and a request that covered several records says so for each ("3 went through, 1 didn't happen."), as the
 * sentence counts them. Behind "went through", a row counts only what went through.
 */
async function total(name) {
  const done = /went through/.test(name);
  if (!done && !/\bchanges?$/.test(name)) return rows.count();
  return (await rows.allInnerTexts()).reduce((sum, row) => {
    const line = row.split("\n").find((l) => /^Approved .* by /.test(l)) ?? "";
    const parts = [...line.matchAll(/(\d[\d,]*) (went through|didn't happen|to check|on the way)/g)]
      .filter((p) => !done || p[2] === "went through");
    if (parts.length > 0) return sum + parts.reduce((n, p) => n + leading(p[1]), 0);
    return sum + (!done || line.trimEnd().endsWith("It went through.") ? 1 : 0);
  }, 0);
}

/** Opens every number of the sentence on screen, at most four: the list behind each adds up to it. */
async function prove() {
  const numbers = sentence.getByRole("button");
  const n = Math.min(await numbers.count(), 4);
  for (let i = 0; i < n; i++) {
    const name = await says(numbers.nth(i));
    await qa.click(numbers.nth(i), name);
    await qa.waitFor(rows.first(), "The records behind it", { timeout: 8000 });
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
  await qa.check("Something was found or done this month", async () => (await sentence.getByRole("button").count()) > 0);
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
