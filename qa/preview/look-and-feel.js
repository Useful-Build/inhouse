// Preview (demo build, no sign-in): the look-and-feel sweep, every main screen at 1440 and 1100 px.
// Each screen is a step, so the report has a still of each to judge by eye (clipped labels,
// misaligned columns, odd spacing, initials where a logo should be); the checks catch what text
// can show: raw markdown or symbols, a screen that didn't render, content running off the side.
// This is the one place raw markdown is checked. Read-only.
const pg = await qa.open("__TARGET__/#/today");
const main = pg.getByRole("main");
const RAW = /`|\*\*|^#{1,4} |^-{3,}$|<\/?[a-z_]+>|[❌✅]/m;
// [hash, its h1 (null: Today's greeting changes)]; the demo's Shopify page and one demo chat stand
// in for every tool page and chat.
const SCREENS = [["today", null], ["approvals", "Approvals"], ["activity", "Activity"], ["library", "All files"],
  ["routines", "Routines"], ["skills", "Skills"], ["tools", "Tools"], ["tools/shopify", "Shopify"], ["chats/all", "All chats"]];

for (const [width, height] of [[1440, 900], [1100, 800]]) {
  await pg.setViewportSize({ width, height });
  for (const [hash, title] of SCREENS) {
    await qa.step(`${title ?? "Today"} at ${width}`, async () => {
      await pg.goto(`__TARGET__/#/${hash}`);
      await qa.waitFor(pg.getByRole("heading", { level: 1, ...(title ? { name: title, exact: true } : {}) }).first(), `${title ?? "Today"} renders`, { timeout: 10000 });
      await qa.check("No raw markdown, symbols or tags", async () => !RAW.test(await main.innerText()));
      await qa.check("Nothing runs off the side", async () => await main.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    });
  }
  await qa.step(`A chat at ${width}`, async () => {
    const chat = pg.getByRole("group", { name: "Recent chats" }).getByRole("button").first();
    await qa.click(chat, "The first recent chat");
    const log = pg.getByRole("log", { name: "Conversation" });
    await qa.waitFor(log, "The chat", { timeout: 10000 });
    await qa.check("No raw markdown, symbols or tags", async () => !RAW.test(await log.innerText()));
    await qa.check("Nothing runs off the side", async () => await main.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await qa.check("See all sits with the recent chats", async () => await pg.getByRole("button", { name: "See all" }).isVisible());
  });
}
