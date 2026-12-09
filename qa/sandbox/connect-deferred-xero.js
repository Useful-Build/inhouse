// Owned by the PR sandbox (VERIFY.md §5). A draft written against house: its first sandbox run adapts the data it expects.
// D. A deferred vendor (Xero): checking its address gives the calm "isn't available in Inhouse
// yet" notice, with no vendor sign-in. Then back out. Connects nothing.
const pg = await qa.open("__TARGET__/#/tools/connect");
await pg.setViewportSize({ width: 1440, height: 900 });
const address = pg.getByRole("textbox", { name: "Address" });

await qa.step("Open Connect a tool", async () => {
  await qa.waitFor(pg.getByRole("heading", { level: 1, name: "Connect a tool" }), "Connect a tool", { timeout: 15000 });
  const grid = await pg.getByRole("region", { name: "Popular tools" }).isVisible();
  qa.note(grid ? "the one-click Popular tools grid shows" : "no one-click catalog grid");
  await qa.check("No one-click catalog grid (hidden for now)", async () => !grid);
});

await qa.step("Check Xero's address", async () => {
  await qa.fill(address, "https://mcp.xero.com/mcp/", { label: "Address" });
  await qa.click(pg.getByRole("button", { name: "Check address" }), "Check address");
  const notice = pg.getByRole("alert").filter({ hasText: "This tool isn't available in Inhouse yet." });
  await qa.waitFor(notice, "The not-available notice", { timeout: 20000 });
  await qa.check("It says it's on the list for later", async () => (await notice.innerText()).includes("It's on our list for later."));
  await qa.check("No vendor sign-in: still on Inhouse", async () => pg.url().startsWith("__TARGET__"));
  await qa.check("No Review the tools step opened", async () => !(await pg.getByRole("button", { name: "Confirm and connect" }).count()));
});

await qa.step("Back out to Tools", async () => {
  await qa.click(pg.getByRole("main").getByRole("button", { name: "Tools", exact: true }), "Back to Tools");
  await qa.waitFor(pg.getByRole("heading", { level: 1, name: "Tools" }), "Tools", { timeout: 10000 });
  await qa.check("Xero isn't listed as connected", async () => !(await pg.getByRole("button", { name: /^Xero\b.*Connected$/ }).count()));
});
