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
// The lists have loaded once a section heading shows ("Connected · N" or "Not connected · N").
const listed = main.getByRole("heading", { level: 2, name: /^(Not connected|Connected) · / }).first();
// The vendor's rows in the Connected section only: the grid right after the "Connected · N" heading's
// header (Tools.tsx, SectionHeader). Read in the page, as Aside's locators take no relative xpath.
const connectedCount = () => main.evaluate((m, v) => {
  const h = [...m.querySelectorAll("h2")].find((x) => /^Connected/.test(x.textContent.trim()));
  const grid = h?.parentElement?.parentElement?.nextElementSibling;
  return grid ? [...grid.querySelectorAll("button")].map((b) => b.textContent.replace(/\s+/g, " ").trim())
    .filter((t) => t.startsWith(v) && !/Finish connecting|Needs review|Being connected|Waiting on an admin|Not connected/.test(t)).length : 0;
}, VENDOR);
const confirm = pg.getByRole("button", { name: "Confirm and connect" });
const signIn = pg.getByRole("button", { name: /^(Sign in|Continue to )/ });
const v = VENDOR.replace(".", "\\.");
// A vendor's row names itself first; an unfinished one also says what it waits for.
const entries = main.getByRole("button", { name: new RegExp(`^${v}`) });
const onInhouse = () => new URL(pg.url()).origin === ORIGIN;

let already = false;
await qa.step(`Start ${VENDOR}'s connect`, async () => {
  await qa.check(`${VENDOR} has a known address`, async () => typeof ADDRESS === "string");
  await qa.waitFor(pg.getByRole("heading", { level: 1, name: "Plugins" }), "Tools", { timeout: 6000 });
  await qa.waitFor(listed, "The tools lists", { timeout: 6000 });
  already = (await connectedCount()) > 0;
  if (already) {
    await qa.check(`SKIPPED: ${VENDOR} is already connected, so the connect wasn't exercised (disconnect it on house first)`, async () => false);
  } else {
    const resume = main.getByRole("button", { name: new RegExp(`^(Continue|Review tools|Try again|Connect), ${v}$`) }).first();
    if (await resume.count()) await qa.click(resume, (await resume.innerText()).trim());
    else {
      qa.note(`no entry for ${VENDOR}: connecting from its address`);
      await qa.click(main.getByRole("button", { name: "Connect a tool" }), "Connect a tool");
      await qa.fill(pg.getByRole("textbox", { name: "Address" }), ADDRESS, { label: "Address" });
      await qa.click(pg.getByRole("button", { name: /^Check (the )?address/ }), "Check the address");
    }
  }
});

if (!already) {
  await qa.step("Vendor consent, then back to Review the tools", async () => {
    // Any of: the review screen, a "Sign in at <host>" step to press, or the vendor's own page.
    for (const end = Date.now() + 12000; Date.now() < end && onInhouse() && !(await confirm.isVisible());) {
      if (await signIn.isVisible()) await qa.click(signIn.first(), (await signIn.first().innerText()).trim());
      else await qa.hold(500);
    }
    if (!onInhouse()) {
      qa.note(`at the vendor: ${new URL(pg.url()).host}`);
      if (await pg.getByLabel(/password/i).count()) throw new Error(`${VENDOR} asks for a sign-in: ask Wasim to sign in to it in Aside, then run this again`);
      const allow = pg.getByRole("button", { name: /^(Allow|Allow access|Authorize|Approve|Accept|Grant access|Continue)$/i }).first();
      await qa.waitFor(allow, "The vendor's consent button", { timeout: 8000 });
      await qa.click(allow, "Allow");
    }
    // Back on Inhouse it may land on Review the tools, on Tools with the entry now "Needs review", or
    // on the tools-read error. The page navigates under the wait, so each look is retried (capped at 20 s).
    const failed = pg.getByText("We couldn't read the tools");
    const review = main.getByRole("button", { name: `Review tools, ${VENDOR}`, exact: true });
    let reason = "";
    for (const end = Date.now() + 20000; Date.now() < end;) {
      try {
        if (await confirm.isVisible()) break;
        if (await failed.isVisible()) { reason = ((await pg.getByText(/^Reason /).first().innerText().catch(() => "")) || "no reason shown").replace(/\s+/g, " "); break; }
        if (onInhouse() && (await review.isVisible())) await qa.click(review, "Review tools");
      } catch (e) {
        if (!/context|navigat|detached/i.test(String(e))) throw e;
      }
      await qa.hold(500);
    }
    if (reason) qa.note(`Inhouse couldn't read ${VENDOR}'s tools: ${reason}`);
    if (reason || !(await confirm.isVisible())) throw new Error(reason ? `Inhouse couldn't read ${VENDOR}'s tools (${reason})` : "Review the tools never showed within 20 s");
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
    // The connect page ends on its "Connected" step, with "Open <Vendor>" to its own page.
    const open = main.getByRole("button", { name: `Open ${VENDOR}`, exact: true });
    await qa.waitFor(open, "The Connected step", { timeout: 10000 });
    await qa.check("The connect page says it's connected", async () => /Your Inhouse agent can read/.test(await main.innerText()));
    await qa.click(open, `Open ${VENDOR}`);
    const tabs = pg.getByRole("tablist", { name: VENDOR });
    await qa.waitFor(tabs, `${VENDOR}'s page`, { timeout: 6000 });
    await qa.click(tabs.getByRole("tab", { name: "Permissions" }), "Permissions");
    await qa.waitFor(pg.getByRole("tabpanel", { name: "Permissions" }), "Permissions", { timeout: 5000 });
  });

  await qa.step(`One ${VENDOR} entry is left`, async () => {
    await pg.goto("__TARGET__/#/tools");
    await qa.waitFor(listed, "The tools lists", { timeout: 6000 });
    await qa.check(`${VENDOR} is under Connected`, async () => (await connectedCount()) === 1);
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
    await qa.check(`Exactly one ${VENDOR} entry, and it's connected`, async () => (await entries.count()) === 1 && (await connectedCount()) === 1);
  });
}
