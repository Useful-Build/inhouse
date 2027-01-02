// qa-interval: 1000
// House after each release, or a preview on request: the look-and-feel sweep, every main screen at 1440 and 1100 px.
// Each screen is a step, so the report has a still of each to judge by eye (clipped labels,
// misaligned columns, odd spacing, initials where a logo should be); the checks catch what text
// can show: raw markdown or symbols, a screen that didn't render, content running off the side.
// This is the one place raw markdown is checked. Read-only.
const pg = await qa.open("__TARGET__/#/today");
const main = pg.getByRole("main");
const RAW = /`|\*\*|^#{1,4} |^-{3,}$|<\/?[a-z_]+>|[❌✅]/m;
// [hash, its h1 (null: Today's greeting changes)]; the demo's Shopify page and one demo chat stand
// in for every tool page and chat. All tasks is last: Settings folds the sidebar, and the chat below is picked from it.
const SCREENS = [["today", null], ["approvals", "Approvals"], ["activity", "Activity"], ["results", "Results"], ["library", "Library"],
  ["routines", "Routines"], ["skills", "Skills"], ["tools", "Connectors"], ["tools/shopify", "Shopify"], ["settings/you-general", "Account"],
  ["settings/team-modes", "Models"], ["settings/team-slack", "Notifications"], ["chats/all", "All tasks"]];
// Aside may be zoomed (110% on the house Mac), so setViewportSize sizes the window and the page's CSS viewport is the
// zoom factor smaller. Size the window by that factor until innerWidth is the width this pass names.
async function fitWidth(width, height) {
  let w = width, h = height;
  await pg.setViewportSize({ width: w, height: h });
  for (let i = 0; i < 12; i++) {
    const got = await pg.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
    if (got.w === width) return;
    if (i === 0) {
      const k = width / got.w;
      w = Math.round(w * k);
      h = Math.round(h * k);
    } else w += width - got.w;
    await pg.setViewportSize({ width: w, height: h });
  }
}

// One width per run (@1440, @1100), and a slow capture: a resize that lands on a capture leaves every later one timing out.
await qa.hold(2500);
const width = Number("__ARG__"), height = width === 1100 ? 800 : 900;
await fitWidth(width, height);
for (const [hash, title] of SCREENS) {
  await qa.step(`${hash} at ${width}`, async () => {
    await pg.goto(`__TARGET__/#/${hash}`);
    await qa.waitFor(pg.getByRole("heading", { level: 1, ...(title ? { name: title, exact: true } : {}) }).first(), `${title ?? "Today"} renders`, { timeout: 10000 });
    await qa.check(`The page is ${width} px wide`, async () => (await pg.evaluate(() => window.innerWidth)) === width);
    await qa.check("No raw markdown, symbols or tags", async () => !RAW.test(await main.innerText()));
    await qa.check("Nothing runs off the side", async () => await main.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await qa.hold(2500);
  });
}
await qa.step(`A chat at ${width}`, async () => {
  const chat = pg.getByRole("group", { name: /^Recent tasks$/i }).getByRole("button").first();
  await qa.click(chat, "The first recent chat");
  const log = pg.getByRole("log", { name: "Conversation" });
  await qa.waitFor(log, "The chat", { timeout: 10000 });
  await qa.check(`The page is ${width} px wide`, async () => (await pg.evaluate(() => window.innerWidth)) === width);
  await qa.check("No raw markdown, symbols or tags", async () => !RAW.test(await log.innerText()));
  await qa.check("Nothing runs off the side", async () => await main.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await qa.check("See all sits with the recent chats", async () => await pg.getByRole("button", { name: "See all" }).isVisible());
  await qa.hold(2500);
});
