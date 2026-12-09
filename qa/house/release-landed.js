// The release landed: house opens through its real Access sign-in (Wasim's session in Aside),
// the app loads signed in, and Tools shows the real connected vendors in main's current layout
// (Connected and Not connected). A release with its own visible change adds a step for it in a
// copy of this flow. Read-only.
const pg = await qa.open("__TARGET__/#/tools");
await pg.setViewportSize({ width: 1440, height: 900 });

await qa.step("House opens signed in", async () => {
  await qa.waitFor(pg.getByRole("heading", { level: 1, name: "Tools" }), "Tools", { timeout: 20000 });
  await qa.check("Still on house, not an Access sign-in page", async () => pg.url().startsWith("__TARGET__"));
  await qa.check("The account menu is there", async () => await pg.getByRole("button", { name: /account and settings$/ }).isVisible());
});

await qa.step("Tools shows the real connections in main's layout", async () => {
  await qa.check("Connected section", async () => await pg.getByRole("heading", { level: 2, name: /^Connected\b/ }).isVisible());
  await qa.check("Not connected section", async () => await pg.getByRole("heading", { level: 2, name: /^Not connected\b/ }).isVisible());
  await qa.check("Shopify is connected", async () => (await pg.getByRole("main").getByRole("button", { name: /^Shopify\b/ }).count()) > 0);
  await qa.check("Connect a tool is offered", async () => await pg.getByRole("button", { name: "Connect a tool" }).isVisible());
});
