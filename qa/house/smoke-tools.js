// Smoke: the flows run against house. Opens Tools and checks its two sections. Read-only.
const pg = await qa.open("__TARGET__/#/tools");
await pg.setViewportSize({ width: 1440, height: 900 });

await qa.step("Open Tools", async () => {
  await qa.waitFor(pg.getByRole("heading", { level: 1, name: "Tools" }), "Tools heading", { timeout: 15000 });
  await qa.check("Connect a tool is offered", async () => await pg.getByRole("button", { name: "Connect a tool" }).isVisible());
});

await qa.step("Tools has a Connected and a Not connected section", async () => {
  await qa.check("Connected section", async () => await pg.getByRole("heading", { level: 2, name: /^Connected\b/ }).isVisible());
  await qa.check("Not connected section", async () => await pg.getByRole("heading", { level: 2, name: /^Not connected\b/ }).isVisible());
});
