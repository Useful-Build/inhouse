// Google's Workspace servers list their tools to anyone but sign in for calls, so connecting one by address must ask
// for a sign-in and never say it's connected before an account signs in (#1910). Google's login server takes no app
// registration from Inhouse, so the sign-in starts with the team's own app: "Register an app at <name>" (at
// accounts.google.com), then its ID and secret, then the sign-in. Either that or a plain "Sign in at" is the ask.
// Uses Google Drive's official address
// (developers.google.com/workspace/guides/configure-mcp-servers), stops at the sign-in (nothing is signed in), closes
// the dialog, and removes any unfinished entry it left, so Tools ends as it started.
// qa-interval: 500
const ADDRESS = "https://drivemcp.googleapis.com/mcp/v1";
const pg = await qa.open("__TARGET__/#/tools");
await pg.setViewportSize({ width: 1440, height: 900 });
const ORIGIN = new URL("__TARGET__").origin;
const main = pg.getByRole("main");
const listed = main.getByRole("heading", { level: 2, name: /^(Needs you|Not connected|Connected) \d/ }).first();
const heads = () => main.getByRole("heading", { level: 2 }).allInnerTexts();
// Unfinished entries carry their own Remove on Tools ("Remove, <name>"); connected ones don't.
const removes = main.getByRole("button", { name: /^Remove, / });
let before = [], sections = [];

try {
  await qa.step("Connect Google Drive by its address", async () => {
    await qa.waitFor(listed, "The tools lists", { timeout: 10000 });
    before = await removes.evaluateAll((bs) => bs.map((b) => b.getAttribute("aria-label")));
    sections = await heads();
    await qa.click(main.getByRole("button", { name: "Add by address" }), "Add by address");
    const dialog = pg.getByRole("dialog", { name: /^Connect a tool/ });
    await qa.waitFor(dialog, "The connect dialog", { timeout: 8000 });
    await qa.fill(dialog.getByRole("textbox", { name: "Address" }), ADDRESS, { label: "Address" });
    await qa.click(dialog.getByRole("button", { name: /^Check (the )?address/ }), "Check the address");
  });

  await qa.step("It asks for a sign-in, never says connected", async () => {
    const signIn = pg.getByRole("heading", { name: /^(Sign in at|Register an app at) / });
    const refused = pg.getByRole("alert").filter({ hasText: /couldn.t check that address/i });
    for (let i = 0; i < 30 && !(await signIn.count()) && !(await refused.count()) && new URL(pg.url()).origin === ORIGIN; i++) await qa.hold(500);
    const dialogText = (await pg.getByRole("dialog").first().innerText().catch(() => "")).replace(/\s+/g, " ");
    if (await refused.count()) qa.note(`refused: ${(await refused.first().innerText()).replace(/\s+/g, " ").replace(/content_copy|Copy details|error/g, "").trim()}`);
    if (await signIn.count()) qa.note(`asks: ${(await signIn.first().innerText()).trim()}`);
    await qa.check("Still on Inhouse (no sign-in opened by itself)", async () => new URL(pg.url()).origin === ORIGIN);
    await qa.check("It asks for a sign-in", async () => (await signIn.count()) > 0);
    await qa.check("It never says connected", async () => !/is connected|Your Inhouse agent can read/i.test(dialogText) && !(await pg.getByRole("button", { name: "Confirm and connect" }).count()));
    await qa.hold(1500); // the reel's still of what it said
  });
} finally {
  // Cancel at the sign-in: close the dialog, then remove any entry this left.
  await qa.step("Cancel, and leave nothing half-made", async () => {
    if (new URL(pg.url()).origin !== ORIGIN) await pg.goto("__TARGET__/#/tools");
    const close = pg.getByRole("dialog").first().getByRole("button", { name: "Close" }).first();
    if (await close.count()) await qa.click(close, "Close");
    await pg.goto("__TARGET__/#/tools");
    await qa.waitFor(listed, "The tools lists", { timeout: 10000 });
    for (let i = 0; i < 3; i++) {
      const now = await removes.evaluateAll((bs) => bs.map((b) => b.getAttribute("aria-label")));
      const extra = now.find((n) => !before.includes(n) || now.filter((x) => x === n).length > before.filter((x) => x === n).length);
      if (!extra) break;
      qa.note(`removing the entry it left: ${extra}`);
      await qa.click(main.getByRole("button", { name: extra, exact: true }).last(), "Remove");
      const dialog = pg.getByRole("dialog", { name: `Remove ${extra.replace(/^Remove, /, "")}` });
      await qa.waitFor(dialog, "Remove asks first", { timeout: 5000 });
      await qa.click(dialog.getByRole("button", { name: "Remove", exact: true }), "Remove");
      await qa.waitFor(dialog, "The dialog closes", { state: "hidden", timeout: 8000 });
      await qa.hold(1500);
    }
    await qa.check("Tools' sections read as before", async () => JSON.stringify(await heads()) === JSON.stringify(sections));
    await qa.check("No new unfinished entry", async () =>
      JSON.stringify(await removes.evaluateAll((bs) => bs.map((b) => b.getAttribute("aria-label")))) === JSON.stringify(before));
  });
}
