// A reload of New Task shows New Task's own frame (its title and the composer) from the first frames, never the
// Library's page skeleton (#1912), and its title, line and composer sit at the board's fixed gaps on a computer: title,
// 12px, line, 26px, composer. A poll right after the reload names what each moment shows; judge the spacing from the stills too.
// qa-interval: 100
const pg = await qa.open("__TARGET__/#/chats/new");
await pg.setViewportSize({ width: 1440, height: 900 });
const title = pg.getByRole("heading", { name: "What should we work on today?" });
const box = pg.getByRole("textbox", { name: "Message Inhouse" });
// What the page shows right now. "page-skeleton" is the Library's loading look: a status region holding only blocks
// (no words but "Loading"); "new-task" is New Task's title; "app" adds the live composer.
const look = () => pg.evaluate(() => {
  const h = [...document.querySelectorAll("h1, h2")].find((x) => x.textContent.trim() === "What should we work on today?" && x.getBoundingClientRect().height > 0);
  const skel = [...document.querySelectorAll('[role="status"]')].some((s) => /^(Loading)?$/.test(s.textContent.trim()) &&
    [...s.children].filter((c) => c.getBoundingClientRect().height > 10).length >= 3);
  const live = !!document.querySelector('[role="textbox"][aria-label="Message Inhouse"], textarea[aria-label="Message Inhouse"]');
  return skel ? "page-skeleton" : h ? (live ? "app" : "new-task") : document.body?.innerText.trim() ? "other" : "blank";
});
// The gaps between the title, its line and the composer's box, in px.
const gaps = () => pg.evaluate(() => {
  const h = [...document.querySelectorAll("h2")].find((x) => x.textContent.trim() === "What should we work on today?");
  const line = h?.nextElementSibling;
  const field = document.querySelector('[aria-label="Message Inhouse"]');
  let frame = field;
  while (frame && frame !== document.body && parseFloat(getComputedStyle(frame).borderTopWidth) === 0) frame = frame.parentElement;
  if (!h || !frame) return null;
  const r = (e) => e.getBoundingClientRect();
  return { titleToLine: line ? Math.round(r(line).top - r(h).bottom) : null, lineToComposer: line ? Math.round(r(frame).top - r(line).bottom) : null,
    titleToComposer: Math.round(r(frame).top - r(h).bottom), line: line?.textContent.trim().slice(0, 80) ?? null };
});

await qa.step("New Task opens with its title, line and composer", async () => {
  await qa.waitFor(box, "The composer", { timeout: 10000 });
  await qa.check("Its title shows", async () => await title.isVisible());
  const g = await gaps();
  qa.note(`gaps: ${JSON.stringify(g)}`);
  await qa.check("Title to its line is 12px (±2)", async () => g?.titleToLine != null && Math.abs(g.titleToLine - 12) <= 2);
  await qa.check("Line to the composer is 26px (±2)", async () => g?.lineToComposer != null && Math.abs(g.lineToComposer - 26) <= 2);
});

await qa.step("Reload: the first frames are New Task's own, not the Library's", async () => {
  await pg.reload({ waitUntil: "commit" });
  const seen = [];
  for (let i = 0; i < 200; i++) {
    const s = await look().catch(() => "navigating");
    if (seen.at(-1) !== s) seen.push(s);
    if (s === "app") break;
    await qa.hold(40);
  }
  qa.note(`after the reload: ${seen.join(" > ")}`);
  await qa.check("No Library page skeleton at any moment", async () => !seen.includes("page-skeleton"));
  await qa.check("New Task's title shows before or with the live page", async () => seen.includes("new-task") || seen.includes("app"));
  await qa.check("Nothing else showed in between", async () => !seen.includes("other"));
  await qa.waitFor(box, "The live composer", { timeout: 10000 });
  await qa.hold(1000);
  const g = await gaps();
  qa.note(`gaps after reload: ${JSON.stringify(g)}`);
  await qa.check("Same gaps after the reload", async () => g?.titleToLine != null && Math.abs(g.titleToLine - 12) <= 2 && Math.abs(g.lineToComposer - 26) <= 2);
  await qa.check("Still on New Task", async () => (await pg.evaluate(() => location.hash)) === "#/chats/new");
});
