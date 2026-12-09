// Owned by the PR sandbox (VERIFY.md §5). A draft written against house: its first sandbox run adapts the data it expects.
// B. The composer's tools menu: every connected tool listed with its logo image (not initials),
// each with its own per-chat on/off, and the stacked chip's "+N" matching the count. Read-only:
// the menu is opened and closed with Escape, nothing is switched.
const pg = await qa.open("__TARGET__/#/chats/new");
await pg.setViewportSize({ width: 1440, height: 900 });
const chip = pg.getByRole("button", { name: /^Tools read in this chat: / });

let label = "";
await qa.step("The composer's tool chip", async () => {
  await qa.waitFor(chip, "The tools chip", { timeout: 15000 });
  label = (await chip.getAttribute("aria-label")) || "";
  qa.note(`chip: ${label}`);
  // "Tools read in this chat: A, B, C +4 7 tools connected"
  const m = /: (.+?)(?: \+(\d+))? (\d+)(?: of (\d+))? tools? (?:connected|on in this chat)$/.exec(label);
  await qa.check("The chip names its tools and a count", async () => m !== null);
  if (m) await qa.check("The +N count matches the tools not named", async () => Number(m[2] || 0) === Number(m[3]) - m[1].split(", ").length);
});

await qa.step("Open the tools menu", async () => {
  await qa.click(chip, "Tools");
  const menu = pg.getByRole("menu");
  await qa.waitFor(menu, "The menu", { timeout: 5000 });
  const items = await menu.getByRole("menuitemcheckbox").all();
  qa.note(`menu lists ${items.length} tools`);
  await qa.check("It lists the connected tools", async () => items.length > 0);
  for (const item of items) {
    const name = (await item.innerText()).replace(/\s+/g, " ").trim();
    // Logos are <img alt="">; the fallback is initials in a text tile.
    await qa.check(`${name}: shows a logo, not initials`, async () => await item.evaluate((el) => el.querySelector("img") !== null));
    await qa.check(`${name}: has its own on/off for this chat`, async () => ["true", "false"].includes(await item.getAttribute("aria-checked")));
  }
  await qa.check("It links to Manage tools", async () => await menu.getByRole("menuitem", { name: /^Manage tools/ }).isVisible());
  await pg.keyboard.press("Escape");
  await qa.waitFor(menu, "The menu closes", { state: "hidden", timeout: 5000 });
});
