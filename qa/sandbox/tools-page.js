// Owned by the PR sandbox (VERIFY.md §5). A draft written against house: its first sandbox run adapts the data it expects.
// C. Tools: exactly a Connected and a Not connected section, Connected's count matching the
// composer's, each unfinished connect with its action and Remove, Slack's address named "Slack
// workspace", and each connected tool's Overview and Permissions tabs clean. Read-only: no switch,
// dropdown or Remove is touched.
const pg = await qa.open("__TARGET__/#/tools");
await pg.setViewportSize({ width: 1440, height: 900 });
const main = pg.getByRole("main");
const RAW = /`|\*\*|^#{1,4} |^-{3,}$|<\/?[a-z_]+>|[❌✅⚠️]/m;
let connected = 0, names = [];

await qa.step("Tools has its two sections", async () => {
  await qa.waitFor(pg.getByRole("heading", { level: 1, name: "Tools" }), "Tools", { timeout: 15000 });
  const heads = (await main.getByRole("heading", { level: 2 }).allInnerTexts()).map((h) => h.replace(/\s+/g, " ").trim());
  qa.note(`sections: ${heads.join(" | ")}`);
  await qa.check("Exactly Connected and Not connected", async () => heads.length === 2 && /^Connected · /.test(heads[0]) && /^Not connected · /.test(heads[1]));
  connected = Number(/^Connected · (\d+)/.exec(heads[0] || "")?.[1] ?? NaN);
  await qa.check("Slack's address is named Slack workspace", async () => (await main.getByRole("button", { name: /^Slack workspace\b/ }).count()) === 1);
});

await qa.step("Unfinished connects each have their action and Remove", async () => {
  const actions = await main.getByRole("button", { name: /^(Continue|Review tools|Try again), / }).all();
  for (const a of actions) {
    const [, verb, name] = /^(.+?), (.+)$/.exec(await a.getAttribute("aria-label") || "") || [];
    await qa.check(`${name}: ${verb} and Remove`, async () => (await main.getByRole("button", { name: `Remove, ${name}`, exact: true }).count()) === 1);
  }
  qa.note(`${actions.length} unfinished connects`);
});

await qa.step("Connected matches the composer's count", async () => {
  await pg.goto("__TARGET__/#/chats/new");
  const chip = pg.getByRole("button", { name: /^Tools read in this chat: / });
  await qa.waitFor(chip, "The composer's tools chip", { timeout: 15000 });
  await qa.click(chip, "Tools");
  names = (await pg.getByRole("menu").getByRole("menuitemcheckbox").allInnerTexts()).map((n) => n.replace(/\s+/g, " ").trim());
  await pg.keyboard.press("Escape");
  qa.note(`composer: ${names.join(", ")}`);
  await qa.check(`Connected · ${connected} matches the composer's ${names.length}`, async () => names.length === connected);
});

for (const name of names) {
  await qa.step(`${name}: Overview and Permissions`, async () => {
    await pg.goto("__TARGET__/#/tools");
    const row = main.getByRole("button", { name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`) }).first();
    // Logos are <img alt="">; the fallback is initials in a text tile.
    await qa.check("Its row shows a logo, not initials", async () => await row.evaluate((el) => el.querySelector("img") !== null));
    await qa.click(row, name);
    await qa.waitFor(pg.getByRole("heading", { level: 1, name }), `${name}'s page`, { timeout: 10000 });
    const tabs = pg.getByRole("tablist", { name });
    if (!(await tabs.count())) { qa.note(`${name} is built in: no tabs`); return; }
    await qa.check("Overview reads clean", async () => !RAW.test(await pg.getByRole("tabpanel").innerText()));
    await qa.click(tabs.getByRole("tab", { name: "Permissions" }), "Permissions");
    const panel = pg.getByRole("tabpanel", { name: "Permissions" });
    await qa.waitFor(panel, "Permissions", { timeout: 5000 });
    for (const group of await panel.getByRole("region").all()) {
      const head = (await group.getByRole("heading").first().innerText()).replace(/\s+/g, " ");
      const n = Number(/ · (\d+)$/.exec(head)?.[1] ?? 0);
      const rows = await group.getByRole("button", { name: /^Show what the agent reads for / }).count();
      await qa.check(`${head}: at most 5 rows before Show all`, async () => n <= 5 || (rows <= 6 && await group.getByRole("button", { name: `Show all ${n}` }).isVisible()));
      await qa.check(`${head}: names read as words (no snake_case)`, async () => !(await group.getByRole("button", { name: /^Show what the agent reads for .*\b[a-z]+_[a-z_]+\b/ }).count()));
    }
    await qa.check("Descriptions have no raw markdown, emoji or tags", async () => !RAW.test(await panel.innerText()));
  });
}
