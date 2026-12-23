// Preview (demo build, no sign-in): "Approvals in a minute" (docs/features/approvals.md). Every request in full, two
// to a row, each answered in one press; three like requests take one answer with one left out; the keyboard moves and
// answers; a refund is answered alone; Activity opens from the account menu. The browser keeps the demo's answers, so each run resets the demo first and last.
const pg = await qa.open("__TARGET__/?demo#/approvals");
await pg.setViewportSize({ width: 1440, height: 900 });
const requests = pg.locator("[data-request]");
const said = pg.locator("[data-said]");
const group = pg.locator("[data-like-group]");
const refund = requests.filter({ has: pg.getByRole("heading", { name: /^Refund/ }) }).first();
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
  await qa.step("Every request in full, two to a row", async () => {
    await qa.waitFor(pg.locator("[data-section=answer]").first(), "What needs an answer", { timeout: 15000 });
    await qa.check("Two cards share the first row", async () => {
      const [a, b] = await Promise.all([0, 1].map((i) => requests.nth(i).boundingBox()));
      return a.y === b.y && b.x > a.x;
    });
    await qa.check("The refund shows its answers without a click", async () => await refund.getByRole("button", { name: "Approve", exact: true }).isVisible());
    await qa.check("The badge counts what waits", async () => (await waitingNow()) > 0);
  });

  const before = await waitingNow();
  await qa.step("Like requests take one answer, with one left out", async () => {
    await group.scrollIntoViewIfNeeded();
    await qa.waitFor(group.getByRole("heading", { name: GROUP }), "The group", { timeout: 5000 });
    await qa.check("3 requests, each listed", async () => (await group.locator("[data-like-card]").count()) === 3);
    // The orders' own totals show beside their customers; tagging moves no money.
    await qa.check("Only tags, no refund in it", async () => !/refund/i.test(await says(group)));
    await qa.click(group.getByRole("button", { name: `Leave out: ${LEFT}` }), "Leave one out");
    await qa.click(group.getByRole("button", { name: "Approve all 2", exact: true }), "Approve all 2");
    await qa.waitFor(said.filter({ hasText: "2 requests went out." }), "2 requests went out", { timeout: 15000 });
    await qa.check("The one left out still waits on its own", async () => (await requests.filter({ has: pg.getByRole("heading", { name: LEFT, exact: true }) }).count()) === 1);
    await qa.check("The badge agrees", async () => (await waitingNow()) === before - 2);
  });

  await qa.step("From the keyboard: move to a request and say no", async () => {
    // The cards take no answer for a moment after they move, and the keyboard then goes on to the next one.
    await qa.hold(700);
    await pg.keyboard.press("ArrowDown");
    const title = "Generate 1 image for 0.15 credits";
    const at = pg.locator("[data-request]:focus");
    for (let i = 0, n = await requests.count(); i < n && !(await says(at)).includes(title); i++) await pg.keyboard.press("ArrowDown");
    const card = pg.locator("[data-action-card]").filter({ has: pg.getByRole("heading", { name: title }) });
    await qa.check("The keyboard is on it", async () => (await says(at)).includes(title));
    await qa.check("The keys are named on the answers", async () => (await card.locator("kbd").allInnerTexts()).join("") === "ACN");
    await qa.hold(700);
    await pg.keyboard.press("n");
    await qa.waitFor(said.filter({ hasText: "You said no. Nothing went out." }), "You said no", { timeout: 8000 });
    await qa.check("One fewer waits", async () => (await waitingNow()) === before - 3);
  });

  await qa.step("A refund is answered alone, in one press", async () => {
    await qa.check("It isn't in a group", async () => (await refund.locator("[data-like-group]").count()) === 0);
    await qa.hold(700);
    await qa.click(refund.getByRole("button", { name: "No", exact: true }), "No to the refund");
    await qa.waitFor(said.filter({ hasText: /^\s*Refund.*Nothing went out\./ }), "The refund: nothing went out", { timeout: 8000 });
    await qa.check("One fewer waits", async () => (await waitingNow()) === before - 4);
  });

  await qa.step("Activity opens from the account menu", async () => {
    await qa.click(pg.getByRole("button", { name: /account and settings/i }), "The account menu");
    await qa.click(pg.getByRole("menuitem", { name: "Activity", exact: true }), "Activity");
    await qa.waitFor(pg.getByRole("heading", { level: 1, name: "Activity" }), "Activity", { timeout: 8000 });
  });
} finally {
  await reset();
}
