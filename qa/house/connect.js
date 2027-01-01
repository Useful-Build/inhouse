// A real vendor connect, one run per vendor (qa/run.mjs: connect.js@Klaviyo, @Customer.io):
// resume its unfinished entry (or start one from its address), pass the vendor's consent with the
// session already open in Aside, let it connect with the default levels (a first connect has no
// review), see its Permissions, then remove any extra unfinished entry for it so one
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
// The lists have loaded once a section heading shows ("Needs you N", or a category's, as "Marketing N").
const listed = main.getByRole("heading", { level: 2, name: /^(Needs you|Store and shipping|Money|Customers|Marketing|Team and files) ?\d/ }).first();
// The vendor's cards, wherever they are in the list, each with how it stands: a card's name is its button, and one with
// no page yet is named by its "+". A long section folds, so each is opened first.
const cards = async () => {
  const folded = main.getByRole("button", { name: /^Show all, / });
  for (let i = 0; i < 6 && (await folded.count()); i++) await qa.click(folded.first(), "Show all");
  return main.evaluate((m, v) => [...m.querySelectorAll("[data-tool-row]")]
    .filter((c) => c.querySelector("[data-card-open]")?.textContent.trim() === v || [...c.querySelectorAll("button")].some((b) => b.getAttribute("aria-label") === `Connect, ${v}`))
    .map((c) => (c.querySelector('[role=img][aria-label="Connected"]') ? "connected" : c.hasAttribute("data-needs") ? "needs you" : c.hasAttribute("data-not-connected") ? "offered" : "other")), VENDOR);
};
const countOf = async (how) => (await cards()).filter((c) => c === how).length;
// A first connect sends the default levels by itself, so the next thing after consent is this heading.
const done = pg.getByRole("heading", { name: `${VENDOR} is connected`, exact: true });
const signIn = pg.getByRole("button", { name: /^(Sign in|Continue to )/ });
const v = VENDOR.replace(".", "\\.");
const onInhouse = () => new URL(pg.url()).origin === ORIGIN;

let already = false;
await qa.step(`Start ${VENDOR}'s connect`, async () => {
  await qa.check(`${VENDOR} has a known address`, async () => typeof ADDRESS === "string");
  await qa.waitFor(pg.getByRole("heading", { level: 1, name: "Connectors" }), "Tools", { timeout: 6000 });
  await qa.waitFor(listed, "The tools lists", { timeout: 6000 });
  already = (await countOf("connected")) > 0;
  if (already) {
    await qa.check(`SKIPPED: ${VENDOR} is already connected, so the connect wasn't exercised (disconnect it on house first)`, async () => false);
  } else {
    const resume = main.getByRole("button", { name: new RegExp(`^(Finish|Sign in|Sign in again|Add API key|Add key|Try again|Connect), ${v}$`) }).first();
    if (await resume.count()) await qa.click(resume, await resume.getAttribute("aria-label"));
    else {
      qa.note(`no entry for ${VENDOR}: connecting from its address`);
      await qa.click(main.getByRole("button", { name: "Add by address" }), "Add by address");
      await qa.fill(pg.getByRole("textbox", { name: "Address" }), ADDRESS, { label: "Address" });
      await qa.click(pg.getByRole("button", { name: /^(Continue|Check (the )?address)$/ }), "Check the address");
    }
  }
});

if (!already) {
  await qa.step("Vendor consent, then connected", async () => {
    // Any of: the Connected step, a "Sign in at <host>" step to press, or the vendor's own page.
    for (const end = Date.now() + 12000; Date.now() < end && onInhouse() && !(await done.isVisible());) {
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
    // Back on Inhouse it may land on the connect dialog, on Tools with the entry now to finish, or
    // on the tools-read error. The page navigates under the wait, so each look is retried (capped at 20 s).
    const failed = pg.getByText("We couldn't read its actions");
    const review = main.getByRole("button", { name: `Finish, ${VENDOR}`, exact: true });
    let reason = "";
    for (const end = Date.now() + 20000; Date.now() < end;) {
      try {
        if (await done.isVisible()) break;
        if (await failed.isVisible()) { reason = ((await pg.getByText(/^Reason /).first().innerText().catch(() => "")) || "no reason shown").replace(/\s+/g, " "); break; }
        if (onInhouse() && (await review.isVisible())) await qa.click(review, "Finish");
      } catch (e) {
        if (!/context|navigat|detached/i.test(String(e))) throw e;
      }
      await qa.hold(500);
    }
    if (reason) qa.note(`Inhouse couldn't read ${VENDOR}'s actions: ${reason}`);
    if (reason || !(await done.isVisible())) throw new Error(reason ? `Inhouse couldn't read ${VENDOR}'s actions (${reason})` : `"${VENDOR} is connected" never showed within 20 s`);
  });

  await qa.step(`${VENDOR} is connected: Overview and Permissions`, async () => {
    const text = await pg.getByRole("dialog").innerText();
    await qa.check("No version_unsupported", async () => !/version_unsupported/i.test(text));
    await qa.check("The connect page says it can be used", async () => /Inhouse can use it from your next task/.test(text));
    await qa.click(pg.getByRole("button", { name: `Open ${VENDOR}`, exact: true }), `Open ${VENDOR}`);
    const tabs = pg.getByRole("tablist", { name: VENDOR });
    await qa.waitFor(tabs, `${VENDOR}'s page`, { timeout: 6000 });
    await qa.click(tabs.getByRole("tab", { name: "Permissions" }), "Permissions");
    await qa.waitFor(pg.getByRole("tabpanel", { name: "Permissions" }), "Permissions", { timeout: 5000 });
  });

  await qa.step(`One ${VENDOR} entry is left`, async () => {
    await pg.goto("__TARGET__/#/tools");
    await qa.waitFor(listed, "The tools lists", { timeout: 6000 });
    await qa.check(`${VENDOR} is connected`, async () => (await countOf("connected")) === 1);
    // An unfinished one is removed on its own page, opened by its card's name.
    if ((await countOf("needs you")) > 0) {
      qa.note(`removing an extra unfinished ${VENDOR} entry`);
      await qa.click(main.locator("[data-needs]").getByRole("button", { name: VENDOR, exact: true }).first(), `The unfinished ${VENDOR}`);
      await qa.click(main.getByRole("button", { name: `Remove ${VENDOR}`, exact: true }), "Remove the extra entry");
      const dialog = pg.getByRole("dialog", { name: `Remove ${VENDOR}`, exact: true });
      await qa.waitFor(dialog, "Remove asks first", { timeout: 5000 });
      await qa.click(dialog.getByRole("button", { name: "Remove", exact: true }), "Remove");
      await qa.waitFor(dialog, "The dialog closes", { state: "hidden", timeout: 5000 });
      // The page stays until the removal answers, then goes back to the list.
      await qa.waitFor(pg.getByRole("heading", { level: 1, name: "Connectors" }), "Back on Connectors", { timeout: 15000 });
      await qa.waitFor(listed, "The tools lists", { timeout: 6000 });
    }
    await qa.check(`Exactly one ${VENDOR} entry, and it's connected`, async () => (await cards()).length === 1 && (await countOf("connected")) === 1);
  });
}
