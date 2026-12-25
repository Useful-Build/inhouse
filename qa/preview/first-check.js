// Preview (demo build, no sign-in): "The first check starts by itself" (docs/features/today.md), as its three moments:
// before Shopify is connected, just after, and while the check reads. The demo shows each as a scene of its own; that one
// leads to the next with no reload is proven in e2e/api/today.spec.ts against the real hub, since house's store is
// connected already. The scenario is saved in the browser: the finally puts Normal back.
const pg = await qa.open("__TARGET__/?demo#/today");
await pg.setViewportSize({ width: 1440, height: 900 });
const setup = pg.locator("[data-setup]");
const step = (name) => setup.locator(`[data-setup-step=${name}]`);
const says = async (loc) => (await loc.innerText()).replace(/\s+/g, " ").trim();

async function scenario(name) {
  await pg.getByRole("button", { name: /^Demo switches:/ }).click();
  const panel = pg.getByRole("dialog", { name: "Demo switches" });
  await panel.getByRole("button", { name, exact: true }).click();
  await panel.getByRole("button", { name: "Close demo switches" }).click();
  await pg.reload();
}

try {
  await qa.step("Day one: the check waits for Shopify, not for a time", async () => {
    await scenario("First day");
    await qa.waitFor(setup, "The steps", { timeout: 15000 });
    await qa.check("It runs as soon as Shopify is connected", async () => (await says(pg.locator("[data-today-header] [data-check-line]"))) === "The first check runs as soon as Shopify is connected.");
    await qa.check("No scheduled time is promised", async () => !/\d:\d\d/.test(await says(step("check"))));
  });

  await qa.step("Shopify is connected: it starts soon", async () => {
    await scenario("First check due");
    await qa.waitFor(step("check"), "The first check", { timeout: 15000 });
    await qa.check("Shopify is done", async () => (await step("store").getAttribute("data-state")) === "done");
    await qa.check("Starting soon", async () => (await says(step("check"))).includes("Starting soon"));
  });

  await qa.step("Live progress, tool by tool", async () => {
    await scenario("Checking now");
    const card = pg.locator("[data-scene-card=checking]");
    await qa.waitFor(card, "The live card", { timeout: 15000 });
    await qa.check("2 of 5 tools, and what's being read", async () => {
      const t = await says(card);
      return t.includes("2 of 5 tools") && t.includes("reading shipments");
    });
    await qa.check("The tool it can't read is named", async () => (await says(card.locator("[data-source-tool=gorgias]"))).includes("Sign-in expired, skipped"));
    await qa.check("What it found so far", async () => (await says(card.getByRole("status"))).startsWith("1 found so far"));
    await qa.hold(900);
  });
} finally {
  await scenario("Normal");
}
