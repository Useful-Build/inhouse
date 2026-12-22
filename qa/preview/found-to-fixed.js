// Preview (demo build, no sign-in): "From found to fixed". (a) Today's oversold card: its fix button, one card with its
// steps, Change something, a new version, one yes, the counted line in Handled today. (b) Busy morning's stopped fix: its
// retry stops at step 2 and the card says what was done, what failed and what never ran, then a new card offers what is
// left. (c) Settings: the Slack morning summary asks before it is on, and Actions and limits lists 12 Shopify actions.
// The demo keeps fixes and the summary in memory, so the reload after each scenario switch starts from a clean day. The
// scenario itself is saved: the finally puts Normal back.
const pg = await qa.open("__TARGET__/?demo#/today");
await pg.setViewportSize({ width: 1440, height: 900 });
const main = pg.getByRole("main");
const log = pg.getByRole("log", { name: "Conversation" });
const front = pg.locator("main article[data-front]");
const dock = pg.getByRole("toolbar", { name: "Card actions" });
const waiting = log.locator('[data-action-card="waiting"]');
const texts = async (loc) => (await loc.allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
const answers = () => texts(waiting.locator("[data-card-actions] button"));

async function scenario(name) {
  await pg.getByRole("button", { name: /^Demo switches:/ }).click();
  const panel = pg.getByRole("dialog", { name: "Demo switches" });
  await panel.getByRole("button", { name, exact: true }).click();
  await panel.getByRole("button", { name: "Close demo switches" }).click();
  await pg.reload();
}
async function turnTo(title) {
  if ((await front.getAttribute("aria-label")) !== title) await qa.click(pg.getByRole("group", { name: "Cards by band" }).getByRole("button", { name: title, exact: true }), title);
  await qa.waitFor(pg.locator(`main article[data-front][aria-label="${title}"]`), "It's in front", { timeout: 4000 });
}
async function handled(title, line) {
  await qa.click(pg.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Today" }), "Today");
  await qa.click(pg.getByRole("tab", { name: /^Handled today/ }), "Handled today");
  await qa.waitFor(front.getByText(line), line, { timeout: 5000 });
  await qa.check("It's this problem's card, stamped CLOSED", async () =>
    (await front.getAttribute("aria-label")) === title && (await front.locator("[data-band-chip]").innerText()).trim() === "CLOSED");
}

try {
  await scenario("Normal");
  const OVERSELL = "Trail Shell Jacket (M, Olive) is oversold by 5";
  await qa.step("Today offers a fix by name", async () => {
    await qa.waitFor(front, "The front card", { timeout: 15000 });
    await turnTo(OVERSELL);
    await qa.waitFor(dock.getByRole("button", { name: "Stop overselling" }), "The Stop overselling button", { timeout: 5000 });
    await qa.check("Ask Inhouse is still beside it", async () => await dock.getByRole("button", { name: "Ask Inhouse" }).isVisible());
    await qa.check("It says nothing changes until I approve", async () => (await pg.locator("[data-ring-hint]").innerText()).includes("Nothing changes until you approve it."));
  });

  await qa.step("The button opens a task with one card for the whole fix", async () => {
    await qa.click(dock.getByRole("button", { name: "Stop overselling" }), "Stop overselling");
    await qa.waitFor(waiting.getByRole("heading", { name: "2 changes in Shopify" }), "One card, 2 changes", { timeout: 10000 });
    await qa.check("Approve all 2 steps, Change something, No", async () => (await answers()).join("|") === "Approve all 2 steps|Change something|No");
  });

  await qa.step("Change something brings a new version", async () => {
    await qa.click(waiting.getByRole("button", { name: "Change something" }), "Change something");
    await qa.fill(waiting.getByRole("textbox", { name: "What should change?" }), "QA: hold the big order too", { label: "What should change?" });
    await qa.click(waiting.getByRole("button", { name: "Send change" }), "Send change");
    await qa.waitFor(waiting.getByRole("heading", { name: "3 changes in Shopify" }), "The new version", { timeout: 12000 });
    await qa.check("It's the only card waiting", async () => (await waiting.count()) === 1);
    await qa.click(waiting.locator('[data-step="2"] button[aria-expanded]'), "Open step 2");
    await qa.waitFor(waiting.locator('[data-step="2"] [data-item]').nth(4), "Its 5 orders", { timeout: 5000 });
  });

  await qa.step("One yes runs every step, and Today counts them", async () => {
    await qa.click(waiting.getByRole("button", { name: "Approve all 3 steps" }), "Approve all 3 steps");
    await qa.waitFor(log.getByText("All 3 steps are done.").first(), "All 3 steps are done", { timeout: 12000 });
    await qa.waitFor(log.getByText(/^That's done\./).first(), "The agent reports back", { timeout: 8000 });
    await handled(OVERSELL, "All 7 changes done.");
  });

  await qa.step("A fix that stops halfway says so", async () => {
    await scenario("Busy morning");
    await qa.waitFor(front, "Busy morning's cards", { timeout: 10000 });
    await turnTo("A product has negative stock");
    await qa.click(dock.getByRole("button", { name: "Try again" }), "Try again");
    await qa.waitFor(waiting.getByRole("heading", { name: "3 changes in Shopify" }), "One card, 3 changes", { timeout: 10000 });
    await qa.click(waiting.getByRole("button", { name: "Approve all 3 steps" }), "Approve all 3 steps");
    const stopped = log.locator('[data-action-card="failed"]');
    await qa.waitFor(stopped, "The card stops", { timeout: 12000 });
    const words = await texts(stopped.locator("[data-step-word]"));
    qa.note(`steps: ${words.join(" | ")}`);
    await qa.check("Done, Not all done, Didn't run", async () => words.length === 3 && /Done$/.test(words[0]) && /Not all done$/.test(words[1]) && /Didn't run$/.test(words[2]));
    await qa.check("Why step 2 stopped is said without opening it", async () => (await stopped.locator('[data-step="2"] [data-step-why]').innerText()).includes("3 of 4 went out"));
  });

  await qa.step("A new card offers only what is left", async () => {
    await qa.waitFor(waiting.getByRole("heading", { name: "2 changes in Shopify" }), "What's left", { timeout: 10000 });
    await qa.click(waiting.getByRole("button", { name: "Approve all 2 steps" }), "Approve all 2 steps");
    await qa.waitFor(log.getByText(/^That's done\./).first(), "The agent reports back", { timeout: 12000 });
    await handled("A product has negative stock", "All 6 changes done.");
  });

  await qa.step("Slack: the morning summary asks before it's on", async () => {
    await pg.evaluate(() => { location.hash = "#/settings/team-slack"; });
    await qa.click(main.getByRole("combobox", { name: "Morning summary: None" }), "Morning summary");
    await qa.click(pg.getByRole("option", { name: "#ops-alerts" }), "#ops-alerts");
    const ask = pg.getByRole("dialog", { name: "Post the morning summary in #ops-alerts?" });
    await qa.waitFor(ask, "It asks first", { timeout: 4000 });
    await qa.check("It says it posts once a day without asking", async () => (await ask.innerText()).includes("It posts once a day without asking"));
    await qa.click(ask.getByRole("button", { name: "Post it there" }), "Post it there");
    await qa.waitFor(main.getByRole("combobox", { name: "Morning summary: #ops-alerts" }), "It's set", { timeout: 4000 });
  });

  await qa.step("Actions and limits lists the new Shopify actions", async () => {
    await pg.evaluate(() => { location.hash = "#/settings/team-ceiling"; });
    const shopify = main.getByRole("region", { name: "Shopify" });
    await qa.waitFor(shopify, "Shopify's actions", { timeout: 5000 });
    await qa.check("12 actions", async () => (await shopify.getByRole("listitem").count()) === 12);
    for (const name of ["Stop overselling", "Allow overselling", "Pause selling", "Resume selling", "Hold orders", "Release order holds"]) {
      await qa.check(`${name}, with its switch`, async () => (await shopify.getByRole("switch", { name, exact: true }).count()) === 1);
    }
    await shopify.getByRole("switch", { name: "Release order holds" }).scrollIntoViewIfNeeded();
    await qa.hold(800);
  });
} finally {
  // A step that failed can leave a window open over the switches.
  await pg.reload();
  await scenario("Normal");
}
