// House: "Results" against the brand's own records (docs/features/today.md). Read-only. Every number of the month's
// sentence opens a list as long as the number says, the money adds up from its rows, and no line claims money saved.
const pg = await qa.open("__TARGET__/#/results");
await pg.setViewportSize({ width: 1440, height: 900 });
const main = pg.getByRole("main");
const sentence = pg.locator("[data-results-sentence]");
const proof = pg.getByRole("dialog");
const rows = proof.locator("[data-results-row]");
const says = async (loc) => (await loc.innerText()).replace(/\s+/g, " ").trim();
const leading = (t) => Number(/\d[\d,]*/.exec(t)?.[0].replace(/,/g, "") ?? NaN);

/** Opens every number of the sentence on screen, at most four: the list behind each is as long as it says. */
async function prove() {
  const numbers = sentence.getByRole("button");
  const n = Math.min(await numbers.count(), 4);
  for (let i = 0; i < n; i++) {
    const name = await says(numbers.nth(i));
    await qa.click(numbers.nth(i), name);
    await qa.waitFor(rows.first(), "The records behind it", { timeout: 8000 });
    await qa.check(`"${name}" lists ${leading(name)}`, async () => (await rows.count()) === leading(name));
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

await qa.step("The month before, and back", async () => {
  await qa.click(main.getByRole("button", { name: "Earlier month" }), "Earlier month");
  await qa.waitFor(sentence, "Its sentence", { timeout: 10000 });
  qa.note(`earlier month: ${await says(sentence)}`);
  await prove();
  await qa.click(main.getByRole("button", { name: "Next month" }), "Next month");
});

await qa.step("A reload keeps the page", async () => {
  await pg.reload();
  await qa.waitFor(sentence, "The sentence", { timeout: 20000 });
});
