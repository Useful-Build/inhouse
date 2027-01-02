// Preview (demo build, no sign-in): the composer's tools menu and the Tools list. Tools has exactly
// a Needs you section and one per category; the composer's count, its "+N" and its menu match
// the tools that have connected; each connected tool shows a logo image, not initials, in the menu and on Tools; each
// menu item is its own per-chat switch; each unfinished entry has its action, and Remove in its menu. This is
// the one place tool counts and logos are checked. Read-only: the menus close with Escape.
const pg = await qa.open("__TARGET__/#/chats/new");
await pg.setViewportSize({ width: 1440, height: 900 });
const main = pg.getByRole("main");
// Logos are <img alt="">; the fallback is initials in a text tile.
const hasLogo = (loc) => loc.evaluate((el) => el.querySelector("img") !== null);
// The demo's invented vendors have no logo file, so initials are right for them.
const NO_LOGO = ["Larkdesk", "Ledgerline", "Tidewell"];
// Per-item checks stop at the first MAX menu items, said in the report; the count check covers all.
const MAX = 12;
let names = [], count = NaN;

await qa.step("The composer's tools menu", async () => {
  const chip = pg.getByRole("button", { name: /^Tools read in this task: / });
  await qa.waitFor(chip, "The composer's tools chip", { timeout: 15000 });
  const label = (await chip.getAttribute("aria-label")) || "";
  qa.note(`chip: ${label}`);
  // "Tools read in this chat: A, B, C +4 7 tools connected"
  const m = /: (.+?)(?: \+(\d+))? (\d+)(?: of \d+)? tools? (?:connected|on in this chat)$/.exec(label);
  await qa.check("The chip names its tools and a count", async () => m !== null);
  count = Number(m?.[3]);
  await qa.check("Its +N counts the tools it doesn't name", async () => !!m && Number(m[2] || 0) === count - m[1].replace(/,$/, "").split(", ").length);
  await qa.click(chip, "Tools");
  const menu = pg.getByRole("menu");
  await qa.waitFor(menu, "The menu", { timeout: 5000 });
  const all = await menu.getByRole("menuitemcheckbox").all();
  await qa.check(`The menu lists all ${count}`, async () => all.length === count);
  if (all.length > MAX) qa.note(`checking the first ${MAX} of ${all.length} menu items`);
  for (const item of all.slice(0, MAX)) {
    const name = (await item.getAttribute("aria-label")) || (await item.innerText()).replace(/\s+/g, " ").trim().replace(/^[A-Z]{1,2} (?=[A-Z])/, "");
    names.push(name);
    await qa.check(`${name}: its own switch for this chat`, async () => ["true", "false"].includes(await item.getAttribute("aria-checked")));
    if (!NO_LOGO.includes(name)) await qa.check(`${name}: logo, not initials`, async () => await hasLogo(item));
  }
  await qa.check("It links to Manage tools", async () => await menu.getByRole("menuitem", { name: /^Manage tools/ }).isVisible());
  await pg.keyboard.press("Escape");
  await qa.waitFor(menu, "The menu closes", { state: "hidden", timeout: 5000 });
});

await qa.step("Tools matches the composer", async () => {
  await pg.goto("__TARGET__/#/tools");
  await qa.waitFor(pg.getByRole("heading", { level: 1, name: "Connectors" }), "Tools", { timeout: 15000 });
  const heads = (await main.getByRole("heading", { level: 2 }).allInnerTexts()).map((h) => h.replace(/\s+/g, " ").trim());
  qa.note(`sections: ${heads.join(" | ")}`);
  const SECTIONS = ["Needs you", "Store and shipping", "Money", "Customers", "Marketing", "Team and files"];
  await qa.check("Exactly Needs you, then a section per category", async () => heads.map((h) => h.replace(/ \d+$/, "")).join("|") === SECTIONS.join("|"));
  // One that needs a look has connected too; Slack's card is the channel, which the composer doesn't count.
  await qa.check(`The tools that have connected match the composer's ${count}`, async () => (await main.locator("[data-tool-row]:not([data-not-connected])").count()) === count);
  for (const name of names) {
    const row = main.locator("[data-tool-row]").filter({ has: pg.getByRole("button", { name, exact: true }) }).first();
    await qa.check(`${name} is listed`, async () => await row.isVisible());
    if (!NO_LOGO.includes(name)) await qa.check(`${name}: logo on Tools`, async () => await hasLogo(row));
  }
});

await qa.step("Unfinished entries have their action, and Remove in their menu", async () => {
  // Under Needs you, only an unfinished connect has Remove in its card's menu (NotConnectedRow.tsx). A working
  // connection's card has it in its menu too (McpRow.tsx); it isn't checked here.
  // Ledgerline's sign-in was refused, so its card reads Try again rather than Sign in.
  const actions = await main.locator("[data-needs][data-not-connected]").getByRole("button", { name: /^(Sign in|Add API key|Finish|Try again), / }).all();
  await qa.check("The demo shows an unfinished entry", async () => actions.length > 0);
  for (const a of actions) {
    const name = (await a.getAttribute("aria-label")).replace(/^[^,]+, /, "");
    await qa.click(main.getByRole("button", { name: `More for ${name}`, exact: true }), `More for ${name}`);
    const menu = pg.getByRole("menu");
    await qa.waitFor(menu, `${name}'s menu`, { timeout: 5000 });
    await qa.check(`${name}: its menu offers Remove`, async () => await menu.getByRole("menuitem", { name: "Remove" }).isVisible());
    await pg.keyboard.press("Escape");
    await qa.waitFor(menu, "The menu closes", { state: "hidden", timeout: 5000 });
  }
});
