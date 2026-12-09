// The connect retry for Customer.io: Continue (or Review tools) on its unfinished row, the vendor's consent
// with the session already open in Aside, Review the tools with the defaults left as they come,
// Confirm and connect, then its Overview and Permissions. Stops at a vendor sign-in form: a flow
// never types a password or code (ask Wasim to sign in to Customer.io in Aside, then run it again).
// If Customer.io ends up listed twice after a retry, remove only the extra unfinished entry by hand.
// qa-interval: 500
const VENDOR = "Customer.io";
const pg = await qa.open("__TARGET__/#/tools");
await pg.setViewportSize({ width: 1440, height: 900 });
const main = pg.getByRole("main");
const confirm = pg.getByRole("button", { name: "Confirm and connect" });
const RAW = /`|\*\*|^#{1,4} |<\/?[a-z_]+>|[❌✅]/m;
const onInhouse = () => pg.url().startsWith("__TARGET__");

let already = false;
await qa.step(`Find ${VENDOR} on Tools`, async () => {
  await qa.waitFor(pg.getByRole("heading", { level: 1, name: "Tools" }), "Tools", { timeout: 15000 });
  const resume = main.getByRole("button", { name: new RegExp(`^(Continue|Review tools|Try again|Connect), ${VENDOR.replace(".", "\\.")}$`) });
  already = !(await resume.count());
  if (already) {
    qa.note(`${VENDOR} has no unfinished entry`);
    await qa.check(`${VENDOR} is already connected`, async () => (await main.getByRole("button", { name: new RegExp(`^${VENDOR.replace(".", "\\.")}\\b`) }).count()) > 0);
    return;
  }
  await qa.check(`${VENDOR} has one unfinished entry`, async () => (await resume.count()) === 1);
  await qa.click(resume.first(), (await resume.first().innerText()).trim());
});

if (!already) {
  await qa.step("Vendor consent, then back to Review the tools", async () => {
    // Either the review screen comes straight back, or the tab goes to the vendor first.
    for (const end = Date.now() + 30000; Date.now() < end && onInhouse() && !(await confirm.isVisible());) await qa.hold(500);
    if (!onInhouse()) {
      qa.note(`at the vendor: ${new URL(pg.url()).host}`);
      if (await pg.getByLabel(/password/i).count()) throw new Error(`${VENDOR} asks for a sign-in: ask Wasim to sign in to it in Aside, then run this again`);
      const allow = pg.getByRole("button", { name: /^(Allow|Allow access|Authorize|Approve|Accept|Grant access|Continue)$/i }).first();
      await qa.waitFor(allow, "The vendor's consent button", { timeout: 15000 });
      await qa.click(allow, "Allow");
    }
    await qa.waitFor(confirm, "Review the tools", { timeout: 40000 });
  });

  await qa.step("Review the tools, defaults left as they come", async () => {
    const text = await main.innerText();
    await qa.check("It lists tools (no 'offers no tools we can list')", async () => !/offers no tools we can list/i.test(text));
    await qa.check("No version_unsupported", async () => !/version_unsupported/i.test(text));
    for (const head of await main.getByRole("heading", { name: /^(Read-only|Write\/delete) tools · \d+$/ }).allInnerTexts()) qa.note(head.replace(/\s+/g, " "));
    await qa.check("Descriptions have no raw markdown, emoji or tags", async () => !RAW.test(text));
    await qa.check("Confirm and connect is in view", async () => { const b = await confirm.boundingBox(); return !!b && b.y + b.height <= 900; });
    await qa.click(confirm, "Confirm and connect");
  });
}

await qa.step(`${VENDOR} is connected: Overview and Permissions`, async () => {
  if (already) await qa.click(main.getByRole("button", { name: new RegExp(`^${VENDOR.replace(".", "\\.")}\\b`) }).first(), VENDOR);
  const tabs = pg.getByRole("tablist", { name: VENDOR });
  await qa.waitFor(tabs, `${VENDOR}'s page`, { timeout: 30000 });
  await qa.check("It says Connected", async () => (await main.innerText()).includes("Connected"));
  await qa.check("Overview reads clean", async () => !RAW.test(await pg.getByRole("tabpanel").innerText()));
  await qa.click(tabs.getByRole("tab", { name: "Permissions" }), "Permissions");
  const panel = pg.getByRole("tabpanel", { name: "Permissions" });
  await qa.waitFor(panel, "Permissions", { timeout: 5000 });
  await qa.check("Permissions read clean", async () => !RAW.test(await panel.innerText()));
});
