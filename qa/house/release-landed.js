// The release landed, part 1: house opens through its real Access sign-in (Wasim's session in
// Aside), the app loads signed in, and Tools shows the real connected vendors in main's current
// layout. This alone can't prove which build is live: VERIFY.md §5 makes each house run add a
// step for the release's own visible change (a copy of this flow, kept in the run folder). Read-only.
const pg = await qa.open("__TARGET__/#/tools");
await pg.setViewportSize({ width: 1440, height: 900 });
const ORIGIN = new URL("__TARGET__").origin;

await qa.step("House opens signed in", async () => {
  await qa.waitFor(pg.getByRole("heading", { level: 1, name: "Connectors" }), "Tools", { timeout: 20000 });
  await qa.check("Still on house, not an Access sign-in page", async () => new URL(pg.url()).origin === ORIGIN);
  await qa.check("The account menu is there", async () => await pg.getByRole("button", { name: /account and settings$/ }).isVisible());
});

await qa.step("Tools shows the real connections in main's layout", async () => {
  // The list draws after the page title, once the connections read lands: wait for it, don't race it.
  await qa.waitFor(pg.getByRole("heading", { level: 2, name: /^Store and shipping/ }), "Store and shipping section", { timeout: 15000 });
  await qa.check("A section per category", async () => { const h = await pg.getByRole("heading", { level: 2 }).allInnerTexts(); qa.note(h.join(" / ")); return h.length >= 4; });
  await qa.check("Shopify is connected", async () => (await pg.locator("[data-tool-row]").filter({ has: pg.getByRole("button", { name: "Shopify", exact: true }) }).getByRole("img", { name: "Connected" }).count()) > 0);
});
