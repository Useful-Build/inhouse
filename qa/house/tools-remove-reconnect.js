// Remove a connected tool for good, then connect it again (qa/run.mjs: tools-remove-reconnect.js@Klaviyo). On its page
// Remove asks first ("Remove Klaviyo?"); Remove takes it off Tools altogether (no unfinished entry is left, and the catalog row offers Connect again; #1909). The
// connect again starts clean: the default levels are sent by themselves and the Connected step drafts the "What it's for"
// line from the tool's own list ("Drafted from Klaviyo's tools.", #1911) with the trust offer ticked (#1186). Done
// saves, and the tool's page shows the saved line. Only for a vendor that's connected and signs in with the session
// already open in Aside: a vendor sign-in form stops it (never typed), and then Wasim must connect it again himself.
// qa-interval: 500
const VENDOR = "__ARG__";
const ADDRESS = { Klaviyo: "https://mcp.klaviyo.com/mcp", Mailchimp: "https://mcp.mailchimp.com/mcp", "Customer.io": "https://mcp.customer.io/mcp" }[VENDOR];
const pg = await qa.open("__TARGET__/#/tools");
await pg.setViewportSize({ width: 1440, height: 900 });
const ORIGIN = new URL("__TARGET__").origin;
const main = pg.getByRole("main");
const v = VENDOR.replace(".", "\\.");
const listed = main.getByRole("heading", { level: 2, name: /^(Needs you|Not connected|Connected) \d/ }).first();
// The vendor's rows in one section: the grid after that section's heading (plugin-card.tsx PluginSection), read in the page.
const rowsIn = (section) => main.evaluate((m, [v, section]) => {
  const h = [...m.querySelectorAll("h2")].find((x) => new RegExp(`^${section}`).test(x.textContent.trim()));
  const grid = h?.parentElement?.parentElement?.nextElementSibling;
  return grid ? [...grid.querySelectorAll("button")].map((b) => b.textContent.replace(/\s+/g, " ").trim()).filter((t) => t.startsWith(v)) : [];
}, [VENDOR, section]);
const connected = async () => (await rowsIn("Connected")).filter((t) => !/Finish connecting|Needs review|Being connected|Waiting on an admin/.test(t)).length;
const onInhouse = () => new URL(pg.url()).origin === ORIGIN;
// A first connect sends the default levels by itself, so the next thing after consent is this heading.
const done = pg.getByRole("heading", { name: `${VENDOR} is connected`, exact: true });
const signIn = pg.getByRole("button", { name: /^(Sign in|Continue to )/ });

let ready = false, drafted = "";
await qa.step(`Remove ${VENDOR}: it asks first`, async () => {
  await qa.check(`${VENDOR} has a known address`, async () => typeof ADDRESS === "string");
  await qa.waitFor(listed, "The tools lists", { timeout: 10000 });
  ready = (await connected()) === 1;
  // Not connected (an earlier run removed it and stopped): Remove isn't tested, but the connect below puts it back.
  await qa.check(`${VENDOR} is connected (else Remove can't be tested)`, async () => ready);
  if (!ready) return;
  await qa.click(main.getByRole("button", { name: new RegExp(`^${v}`) }).first(), VENDOR);
  await qa.waitFor(pg.getByRole("tablist", { name: VENDOR }), `${VENDOR}'s page`, { timeout: 8000 });
  await qa.click(main.getByRole("button", { name: "Remove", exact: true }), "Remove");
  const dialog = pg.getByRole("dialog", { name: `Remove ${VENDOR}` });
  await qa.waitFor(dialog, "Remove asks first", { timeout: 5000 });
  await qa.check(`It asks "Remove ${VENDOR}?"`, async () => await dialog.getByText(`Remove ${VENDOR}?`, { exact: true }).isVisible());
  qa.note(`the question: ${(await dialog.innerText()).replace(/\s+/g, " ").slice(0, 300)}`);
  await qa.click(dialog.getByRole("button", { name: "Remove", exact: true }), "Remove");
});

if (ready) {
  await qa.step(`${VENDOR} leaves Tools`, async () => {
    await qa.waitFor(pg.getByRole("heading", { level: 1, name: "Connectors" }), "Back on Tools", { timeout: 15000 });
    await qa.waitFor(listed, "The tools lists", { timeout: 8000 });
    await qa.waitFor(pg.getByText(new RegExp(`^${v} is removed`)).first(), "The removed notice", { timeout: 5000 });
    await qa.check(`${VENDOR} is gone from Connected`, async () => (await connected()) === 0);
    await qa.check("Only the removed notice, no \"That page doesn't exist\"", async () => !(await pg.getByText("That page doesn't exist", { exact: false }).count()));
    const offered = [...await rowsIn("Needs you"), ...await rowsIn("Not connected")];
    qa.note(`left of it: ${JSON.stringify(offered)}`);
    await qa.check(`No unfinished ${VENDOR} entry is left`, async () => offered.length === 0);
  });
}

if ((await connected()) === 0) {
  await qa.step(`Connect ${VENDOR} again, past its consent`, async () => {
    const start = main.getByRole("button", { name: new RegExp(`^(Connect|Continue), ${v}$`) }).first();
    if (await start.count()) await qa.click(start, await start.getAttribute("aria-label"));
    else {
      qa.note(`no Connect button on its row: connecting from its address`);
      await qa.click(main.getByRole("button", { name: "Add by address" }), "Add by address");
      await qa.fill(pg.getByRole("textbox", { name: "Address" }), ADDRESS, { label: "Address" });
      await qa.click(pg.getByRole("button", { name: /^Check (the )?address/ }), "Check the address");
    }
    // Pressing "Continue to <Vendor>" navigates away under the loop: a look that meets the navigation is tried again.
    let pressed = false;
    for (const end = Date.now() + 15000; Date.now() < end && onInhouse();) {
      try {
        if (await done.isVisible()) break;
        if (!pressed && (await signIn.first().isVisible())) { await qa.click(signIn.first(), (await signIn.first().innerText()).trim()); pressed = true; }
      } catch (e) { if (!/context|navigat|detached|closed/i.test(String(e))) throw e; }
      await qa.hold(500);
    }
    if (!onInhouse()) {
      await pg.waitForLoadState("domcontentloaded").catch(() => {});
      qa.note(`at the vendor: ${new URL(pg.url()).host}`);
      if (await pg.getByLabel(/password/i).count()) throw new Error(`BLOCKED: ${VENDOR} asks for a sign-in; Wasim must sign in and connect ${VENDOR} again`);
      const allow = pg.getByRole("button", { name: /^(Allow|Allow access|Authorize|Approve|Accept|Grant access|Continue)$/i }).first();
      await qa.waitFor(allow, "The vendor's consent button", { timeout: 10000 });
      await qa.click(allow, "Allow");
      // Approving can lead on to the vendor's own login (email, password, CAPTCHA): a flow never types those.
      await pg.waitForLoadState("domcontentloaded").catch(() => {});
      await qa.hold(1500);
      if (!onInhouse() && (await pg.getByLabel(/password/i).count())) throw new Error(`BLOCKED: ${VENDOR} asks for a sign-in after consent; Wasim must sign in and connect ${VENDOR} again`);
    }
    const review = main.getByRole("button", { name: `Review tools, ${VENDOR}`, exact: true });
    for (const end = Date.now() + 20000; Date.now() < end;) {
      try {
        if (await done.isVisible()) break;
        if (onInhouse() && (await review.isVisible())) await qa.click(review, "Review tools");
      } catch (e) { if (!/context|navigat|detached|closed/i.test(String(e))) throw e; }
      await qa.hold(500);
    }
    await qa.check("It connects", async () => await done.isVisible());
  });

  await qa.step("Connected: the line is drafted and the trust offer ticked", async () => {
    const line = pg.getByRole("textbox", { name: "What it's for" });
    await qa.waitFor(line, "What it's for", { timeout: 10000 });
    await qa.waitFor(pg.getByText(`Drafted from ${VENDOR}'s tools.`, { exact: false }), "The drafted line", { timeout: 20000 });
    drafted = (await line.inputValue()).trim();
    qa.note(`drafted: "${drafted}"`);
    await qa.check("The line is a real sentence", async () => drafted.length >= 15 && !/[*#`]/.test(drafted));
    const trust = pg.getByRole("checkbox", { name: new RegExp(`^Trust ${v} with your other tools' data`) });
    await qa.check("The trust offer is there and ticked", async () => (await trust.count()) === 1 && (await trust.getAttribute("aria-checked")) === "true");
    await qa.click(pg.getByRole("button", { name: "Done", exact: true }), "Done");
  });

  await qa.step(`${VENDOR}'s page shows the saved line, and it's trusted`, async () => {
    await pg.goto("__TARGET__/#/tools");
    await qa.waitFor(listed, "The tools lists", { timeout: 10000 });
    await qa.check(`${VENDOR} is connected again, once`, async () => (await connected()) === 1 && (await rowsIn("Needs you")).length === 0);
    await qa.click(main.getByRole("button", { name: new RegExp(`^${v}`) }).first(), VENDOR);
    await qa.waitFor(pg.getByRole("tablist", { name: VENDOR }), `${VENDOR}'s page`, { timeout: 8000 });
    await qa.check("The page shows the saved line", async () => drafted !== "" && (await main.innerText()).replace(/\s+/g, " ").includes(drafted.replace(/\s+/g, " ")));
    await qa.check("Trusted with the other tools' data", async () =>
      (await pg.getByRole("switch", { name: `Trust ${VENDOR} with your other tools' data` }).getAttribute("aria-checked")) === "true");
  });
}
