// Preview (demo build, no sign-in): "Approvals in a minute" (docs/features/approvals.md). The list on the left, the open
// request on the right; three like requests take one answer with one left out; the keyboard moves, opens and answers; a
// refund is never in a group. The browser keeps the demo's answers, so each run resets the demo first and last.
const pg = await qa.open("__TARGET__/?demo#/approvals");
await pg.setViewportSize({ width: 1440, height: 900 });
const requests = pg.locator("[data-request]");
const opened = pg.locator("[data-open-request]");
const said = pg.locator("[data-said]");
const group = pg.locator("[data-like-group]");
const badge = pg.getByRole("navigation", { name: "Main" }).getByRole("button", { name: /^Approvals/ });
const says = async (loc) => (await loc.innerText()).replace(/\s+/g, " ").trim();
const waitingNow = async () => Number(/\d+/.exec(await says(badge))?.[0] ?? 0);

async function reset() {
  await pg.getByRole("button", { name: /^Demo switches:/ }).click();
  const panel = pg.getByRole("dialog", { name: "Demo switches" });
  await panel.getByRole("button", { name: "Reset demo" }).click();
  await panel.getByRole("button", { name: "Close demo switches" }).click();
  await pg.goto("__TARGET__/?demo#/approvals");
  await pg.reload();
}

const GROUP = "Tagging orders “Wholesale”";
const LEFT = "Add a tag to order 4519";

try {
  await reset();
  await qa.step("The list on the left, the whole request on the right", async () => {
    await qa.waitFor(pg.locator("[data-section=answer]"), "What needs an answer", { timeout: 15000 });
    await qa.waitFor(opened, "The open request", { timeout: 5000 });
    await qa.check("The badge counts what waits", async () => (await waitingNow()) > 0);
  });

  const before = await waitingNow();
  await qa.step("Like requests take one answer, with one left out", async () => {
    await qa.click(requests.filter({ hasText: GROUP }), GROUP);
    await qa.waitFor(group.getByRole("heading", { name: GROUP }), "The group", { timeout: 5000 });
    await qa.check("3 requests, each listed", async () => (await group.locator("[data-like-card]").count()) === 3);
    // The orders' own totals show beside their customers; tagging moves no money.
    await qa.check("Only tags, no refund in it", async () => !/refund/i.test(await says(group)));
    await qa.click(group.getByRole("button", { name: `Leave out: ${LEFT}` }), "Leave one out");
    await qa.click(group.getByRole("button", { name: "Approve all 2", exact: true }), "Approve all 2");
    await qa.waitFor(said.filter({ hasText: "2 requests went out." }), "2 requests went out", { timeout: 15000 });
    await qa.check("The one left out still waits on its own", async () => (await requests.filter({ hasText: LEFT }).count()) === 1);
    await qa.check("The badge agrees", async () => (await waitingNow()) === before - 2);
  });

  await qa.step("From the keyboard: move, open, say no", async () => {
    // The last answer opened a request near the end of the list, so the way to this one is up.
    await pg.keyboard.press("ArrowUp");
    const title = "Generate 1 image for 0.15 credits";
    const at = pg.locator("[data-request]:focus");
    for (let i = 0, n = await requests.count(); i < n && !(await says(at)).includes(title); i++) await pg.keyboard.press("ArrowUp");
    await pg.keyboard.press("Enter");
    const card = opened.locator("[data-action-card]");
    await qa.waitFor(card.getByRole("heading", { name: title }), "It opened", { timeout: 5000 });
    await qa.check("The keys are named on the answers", async () => (await card.locator("kbd").allInnerTexts()).join("") === "ACN");
    await qa.hold(700);
    await pg.keyboard.press("n");
    await qa.waitFor(said.filter({ hasText: "You said no. Nothing went out." }), "You said no", { timeout: 8000 });
    await qa.check("One fewer waits", async () => (await waitingNow()) === before - 3);
  });

  await qa.step("A refund is opened and answered alone", async () => {
    await qa.click(requests.filter({ hasText: /refund/i }).first(), "A refund");
    await qa.waitFor(opened.getByRole("heading", { name: /refund/i }).first(), "The refund", { timeout: 5000 });
    await qa.check("It isn't in a group", async () => (await group.count()) === 0);
  });
} finally {
  await reset();
}
