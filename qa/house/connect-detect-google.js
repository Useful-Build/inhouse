// Google's Workspace servers list their tools to anyone but sign in for calls, so connecting one by address must ask
// for a sign-in and never say it's connected before an account signs in (#1910). Google's login server takes no app
// registration from Inhouse, so the sign-in starts with the team's own app: "Register an app at <name>" (at
// accounts.google.com), then its ID and secret, then the sign-in. Either that or a plain "Sign in at" is the ask.
// Uses Google Drive's official address
// (developers.google.com/workspace/guides/configure-mcp-servers), stops at the sign-in (nothing is signed in), closes
// the dialog, and checks that Tools ends as it started. It removes nothing: an entry left behind fails the check.
// qa-interval: 500
const ADDRESS = "https://drivemcp.googleapis.com/mcp/v1";
const pg = await qa.open("__TARGET__/#/tools");
await pg.setViewportSize({ width: 1440, height: 900 });
const ORIGIN = new URL("__TARGET__").origin;
const main = pg.getByRole("main");
const listed = main.getByRole("heading", { level: 2, name: /^(Needs you|Store and shipping|Money) ?\d/ }).first();
const heads = () => main.getByRole("heading", { level: 2 }).allInnerTexts();
// Every card that is an entry of its own: connected, unfinished or on offer. Its key says which tool it is.
const entries = main.locator("[data-not-connected], [data-needs], [data-mcp-row]");
let before = [], sections = [];

try {
  await qa.step("Connect Google Drive by its address", async () => {
    await qa.waitFor(listed, "The tools lists", { timeout: 10000 });
    before = await entries.evaluateAll((bs) => bs.map((b) => (b.getAttribute("data-needs") || b.getAttribute("data-mcp-row") || b.getAttribute("data-not-connected"))));
    sections = await heads();
    await qa.click(main.getByRole("button", { name: "Add by address" }), "Add by address");
    const dialog = pg.getByRole("dialog", { name: /^(Add a connector|Connect )/ });
    await qa.waitFor(dialog, "The connect dialog", { timeout: 8000 });
    await qa.fill(dialog.getByRole("textbox", { name: "Address" }), ADDRESS, { label: "Address" });
    await qa.click(dialog.getByRole("button", { name: /^(Continue|Check (the )?address)$/ }), "Check the address");
  });

  await qa.step("It asks for a sign-in, never says connected", async () => {
    const signIn = pg.getByRole("dialog").getByText(/^(Sign in at|Sign in to|Register an app at) /);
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
  // Cancel at the sign-in: close the dialog, then check no entry was left.
  await qa.step("Cancel, and leave nothing half-made", async () => {
    if (new URL(pg.url()).origin !== ORIGIN) await pg.goto("__TARGET__/#/tools");
    const close = pg.getByRole("dialog").first().getByRole("button", { name: "Close" }).first();
    if (await close.count()) await qa.click(close, "Close");
    await pg.goto("__TARGET__/#/tools");
    await qa.waitFor(listed, "The tools lists", { timeout: 10000 });
    await qa.check("Tools' sections read as before", async () => JSON.stringify(await heads()) === JSON.stringify(sections));
    await qa.check("No new unfinished entry", async () =>
      JSON.stringify(await entries.evaluateAll((bs) => bs.map((b) => (b.getAttribute("data-needs") || b.getAttribute("data-mcp-row") || b.getAttribute("data-not-connected"))))) === JSON.stringify(before));
  });
}
