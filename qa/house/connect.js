// A real vendor connect, one run per vendor (qa/run.mjs: connect.js@Klaviyo, @Customer.io):
// resume its unfinished entry (or start one from its address), pass the vendor's consent with the
// session already open in Aside, Review the tools with the defaults left as they come, Confirm and
// connect, see its Overview and Permissions, then remove any extra unfinished entry for it so one
// is left. A vendor that's already connected is reported SKIPPED as a failed check: disconnect it
// on house first to test the connect. Stops at a vendor sign-in form: a flow never types a password
// or code (ask Wasim to sign in to the vendor in Aside, then run it again).
// qa-interval: 500
const VENDOR = "__ARG__";
const ADDRESS = { Klaviyo: "https://mcp.klaviyo.com/mcp", "Customer.io": "https://mcp.customer.io/mcp" }[VENDOR];
const pg = await qa.open("__TARGET__/#/tools");
await pg.setViewportSize({ width: 1440, height: 900 });
const ORIGIN = new URL("__TARGET__").origin;
const main = pg.getByRole("main");
// The Connected section's rows: the grid right after the "Connected · N" heading's header (Tools.tsx,
// SectionHeader), so a Not connected row that names the vendor can't count as connected.
const connected = main.getByRole("heading", { level: 2, name: /^Connected/ }).locator("xpath=../../following-sibling::div[1]");
const confirm = pg.getByRole("button", { name: "Confirm and connect" });
const signIn = pg.getByRole("button", { name: /^(Sign in|Continue to the tools)/ });
const v = VENDOR.replace(".", "\\.");
// A vendor's row names itself first; an unfinished one also says what it waits for.
const entries = main.getByRole("button", { name: new RegExp(`^${v}`) });
const connectedRow = connected.getByRole("button", { name: new RegExp(`^${v}(?![\\s\\S]*(Finish connecting|Needs review|Being connected|Waiting on an admin|Not connected))`) });
const onInhouse = () => new URL(pg.url()).origin === ORIGIN;

let already = false;
await qa.step(`Start ${VENDOR}'s connect`, async () => {
  await qa.check(`${VENDOR} has a known address`, async () => typeof ADDRESS === "string");
  await qa.waitFor(pg.getByRole("heading", { level: 1, name: "Tools" }), "Tools", { timeout: 10000 });
  already = (await connectedRow.count()) > 0;
  if (already) {
    await qa.check(`SKIPPED: ${VENDOR} is already connected, so the connect wasn't exercised (disconnect it on house first)`, async () => false);
  } else {
    const resume = main.getByRole("button", { name: new RegExp(`^(Continue|Review tools|Try again|Connect), ${v}$`) }).first();
    if (await resume.count()) await qa.click(resume, (await resume.innerText()).trim());
    else {
      qa.note(`no entry for ${VENDOR}: connecting from its address`);
      await qa.click(main.getByRole("button", { name: "Connect a tool" }), "Connect a tool");
      await qa.fill(pg.getByRole("textbox", { name: "Address" }), ADDRESS, { label: "Address" });
      await qa.click(pg.getByRole("button", { name: "Check address" }), "Check address");
    }
  }
});

if (!already) {
  await qa.step("Vendor consent, then back to Review the tools", async () => {
    // Any of: the review screen, a "Sign in at <host>" step to press, or the vendor's own page.
    for (const end = Date.now() + 15000; Date.now() < end && onInhouse() && !(await confirm.isVisible());) {
      if (await signIn.isVisible()) await qa.click(signIn.first(), (await signIn.first().innerText()).trim());
      else await qa.hold(500);
    }
    if (!onInhouse()) {
      qa.note(`at the vendor: ${new URL(pg.url()).host}`);
      if (await pg.getByLabel(/password/i).count()) throw new Error(`${VENDOR} asks for a sign-in: ask Wasim to sign in to it in Aside, then run this again`);
      const allow = pg.getByRole("button", { name: /^(Allow|Allow access|Authorize|Approve|Accept|Grant access|Continue)$/i }).first();
      await qa.waitFor(allow, "The vendor's consent button", { timeout: 10000 });
      await qa.click(allow, "Allow");
    }
    await qa.waitFor(confirm, "Review the tools", { timeout: 25000 });
  });

  await qa.step("Review the tools, defaults left as they come", async () => {
    const text = await main.innerText();
    await qa.check("It lists tools (no 'offers no tools we can list')", async () => !/offers no tools we can list/i.test(text));
    await qa.check("No version_unsupported", async () => !/version_unsupported/i.test(text));
    for (const head of await main.getByRole("heading", { name: /^(Read-only|Write\/delete) tools/ }).allInnerTexts()) qa.note(head.replace(/\s+/g, " "));
    await qa.check("Confirm and connect is in view", async () => { const b = await confirm.boundingBox(); return !!b && b.y + b.height <= 900; });
    await qa.click(confirm, "Confirm and connect");
  });

  await qa.step(`${VENDOR} is connected: Overview and Permissions`, async () => {
    const tabs = pg.getByRole("tablist", { name: VENDOR });
    await qa.waitFor(tabs, `${VENDOR}'s page`, { timeout: 15000 });
    await qa.check("It says Connected", async () => (await main.innerText()).includes("Connected"));
    await qa.click(tabs.getByRole("tab", { name: "Permissions" }), "Permissions");
    await qa.waitFor(pg.getByRole("tabpanel", { name: "Permissions" }), "Permissions", { timeout: 5000 });
  });

  await qa.step(`One ${VENDOR} entry is left`, async () => {
    await pg.goto("__TARGET__/#/tools");
    await qa.waitFor(connectedRow.first(), `${VENDOR} under Connected`, { timeout: 10000 });
    const remove = main.getByRole("button", { name: `Remove, ${VENDOR}`, exact: true });
    const extras = await remove.count();
    if ((await entries.count()) > 1 && extras) {
      qa.note(`removing an extra unfinished ${VENDOR} entry`);
      await qa.click(remove.first(), "Remove the extra entry");
      const dialog = pg.getByRole("dialog", { name: `Remove ${VENDOR}`, exact: true });
      await qa.waitFor(dialog, "Remove asks first", { timeout: 5000 });
      await qa.click(dialog.getByRole("button", { name: "Remove", exact: true }), "Remove");
      await qa.waitFor(dialog, "The dialog closes", { state: "hidden", timeout: 5000 });
      // The dialog closes before the removal finishes (Tools.tsx remove), so wait until one fewer
      // Remove button is left (the last one is gone) before counting.
      await qa.waitFor(remove.nth(extras - 1), "The extra entry is gone", { state: "detached", timeout: 10000 });
    }
    await qa.check(`Exactly one ${VENDOR} entry, and it's connected`, async () => (await entries.count()) === 1 && (await connectedRow.count()) === 1);
  });
}
