// D. A deferred vendor (Xero) on house's real server: checking its address gives the calm "isn't
// available in Inhouse yet" notice, with no vendor sign-in. Then back out. Connects nothing.
// (The demo build has no connect flow, so the preview can't show this.)
const pg = await qa.open("__TARGET__/#/tools/connect");
await pg.setViewportSize({ width: 1440, height: 900 });
const ORIGIN = new URL("__TARGET__").origin;

// The connect is one dialog (UI polish): its address step, then the server's answer in the same dialog.
const dialog = pg.getByRole("dialog", { name: /^(Add a connector|Connect )/ });

await qa.step("Open Connect a tool", async () => {
  await qa.waitFor(dialog, "The connect dialog", { timeout: 10000 });
  await qa.check("It asks for an address", async () => await dialog.getByRole("textbox", { name: "Address" }).isVisible());
});

await qa.step("Check Xero's address", async () => {
  await qa.fill(dialog.getByRole("textbox", { name: "Address" }), "https://mcp.xero.com/mcp/", { label: "Address" });
  await qa.click(dialog.getByRole("button", { name: /^(Continue|Check (the )?address)$/ }), "Check the address");
  const notice = pg.getByText("It's on our list for later.", { exact: false }).first();
  await qa.waitFor(notice, "The not-available notice", { timeout: 20000 });
  await qa.check("It says it isn't available yet", async () => /isn.t available/i.test(await dialog.innerText()));
  await qa.check("No vendor sign-in: still on Inhouse", async () => new URL(pg.url()).origin === ORIGIN);
});

await qa.step("Back out to Tools", async () => {
  await qa.click(dialog.getByRole("button", { name: "Cancel", exact: true }), "Cancel");
  await qa.waitFor(pg.getByRole("heading", { level: 1, name: "Connectors" }), "Tools", { timeout: 10000 });
  const connected = pg.locator("[data-tool-row]").filter({ hasText: /^Xero/ }).getByRole("img", { name: "Connected" });
  await qa.waitFor(pg.getByRole("heading", { level: 2, name: /^Store and shipping/ }), "The list", { timeout: 10000 });
  await qa.check("No Xero entry is left", async () => (await pg.getByRole("main").getByRole("button", { name: "Xero", exact: true }).count()) === 0);
  await qa.check("Xero isn't connected", async () => (await connected.count()) === 0);
});
