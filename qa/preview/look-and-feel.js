// Owned by the PR preview (VERIFY.md §5). A draft written against house: its first preview run adapts the data it expects.
// L. The look-and-feel sweep: every main screen at 1440 and 1100 px. Each screen is a step, so the
// report has a still of each to judge by eye (clipped labels, misaligned columns, odd spacing);
// the checks catch what text can show: raw markdown or symbols, a screen that didn't render, and
// the sidebar's recent chats stopping short with blank space below. Read-only.
const pg = await qa.open("__TARGET__/#/today");
const main = pg.getByRole("main");
const RAW = /`|\*\*|^#{1,4} |^-{3,}$|<\/?[a-z_]+>|[❌✅]/m;
// [hash, h1]; a connected tool page stands in for every tool page (tools-page.js reads each at 1440).
const SCREENS = [["today", null], ["approvals", "Approvals"], ["activity", "Activity"], ["library", "Library"], ["routines", "Routines"], ["skills", "Skills"], ["tools", "Tools"], ["tools/mcp:notion", "Notion"]];

for (const [width, height] of [[1440, 900], [1100, 800]]) {
  await pg.setViewportSize({ width, height });
  for (const [hash, title] of SCREENS) {
    await qa.step(`${title ?? "Today"} at ${width}`, async () => {
      await pg.goto(`__TARGET__/#/${hash}`);
      await qa.waitFor(title ? pg.getByRole("heading", { level: 1, name: title }) : main.getByRole("heading").first(), `${title ?? "Today"} renders`, { timeout: 15000 });
      await qa.hold(300);
      await qa.check("No raw markdown, symbols or tags", async () => !RAW.test(await main.innerText()));
      await qa.check("Nothing runs off the side", async () => await main.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    });
  }
  await qa.step(`A chat with steps at ${width}`, async () => {
    const chat = pg.getByRole("group", { name: "Recent chats" }).getByRole("button", { name: /^QA (connect )?check: using / }).first();
    await qa.click(chat, "A recent QA chat");
    const log = pg.getByRole("log", { name: "Conversation" });
    await qa.waitFor(log, "The chat", { timeout: 10000 });
    await qa.check("No raw markdown, symbols or tags", async () => !RAW.test(await log.innerText()));
    await qa.check("Nothing runs off the side", async () => await main.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  });
  await qa.step(`Sidebar at ${width}`, async () => {
    const recent = pg.getByRole("group", { name: "Recent chats" });
    const account = pg.getByRole("button", { name: /account and settings$/ });
    await qa.check("See all sits with the recent chats", async () => await pg.getByRole("button", { name: "See all" }).isVisible());
    const r = await recent.boundingBox(), a = await account.boundingBox();
    const gap = r && a ? Math.round(a.y - (r.y + r.height)) : -1;
    qa.note(`recent chats end ${gap} px above the account row`);
    await qa.check("Recent chats fill the sidebar down to the account row", async () => gap >= 0 && gap <= 120);
  });
}
