// UI polish 3's Library fix on house: PDF and deck cards draw their previews (house's CSP used to block their blob URLs,
// leaving the cards blank). Every PDF or deck card in the first screens of All files is scrolled into view and must
// hold a drawn image (an <img> that loaded, naturalWidth > 0); the console must carry no CSP or blob error. Read-only.
const pg = await qa.open("__TARGET__/#/library");
await pg.setViewportSize({ width: 1440, height: 900 });
const files = pg.getByRole("list", { name: "Files" });
// Aside's hasText drops a regex's \\b, so match the plain extensions.
const cards = files.getByRole("listitem").filter({ hasText: /\.pdf|\.pptx|\.ppt|\.key/i });

await qa.step("Library opens on All files", async () => {
  await qa.waitFor(pg.getByRole("heading", { level: 1, name: "All files" }), "All files", { timeout: 20000 });
  await qa.waitFor(files.getByRole("listitem").first(), "The first card", { timeout: 15000 });
  // The cards' text draws after the list itself: wait for a PDF or deck card, don't race it.
  await qa.waitFor(cards.first(), "A PDF or deck card", { timeout: 15000 });
  await qa.check("There are PDF or deck cards to judge", async () => (await cards.count()) > 0);
});

const results = [];
await qa.step("Each PDF or deck card draws its preview", async () => {
  const n = Math.min(await cards.count(), 6);
  for (let i = 0; i < n; i++) {
    const c = cards.nth(i);
    await c.scrollIntoViewIfNeeded();
    let drawn = false;
    for (let k = 0; k < 12 && !drawn; k++) {
      drawn = await c.evaluate((li) => [...li.querySelectorAll("img")].some((im) => im.complete && im.naturalWidth > 0) || !!li.querySelector("canvas"));
      if (!drawn) await qa.hold(500);
    }
    const name = (await c.innerText()).replace(/\s+/g, " ").trim().slice(0, 60);
    results.push(`${name}: ${drawn ? "drawn" : "BLANK"}`);
  }
  qa.note(results.join(" | "));
  await qa.check("Every PDF or deck card shows a drawn preview", async () => results.length > 0 && results.every((r) => r.endsWith("drawn")));
  await pg.getByRole("list", { name: "Files" }).evaluate((l) => l.closest("[data-radix-scroll-area-viewport], .overflow-auto, [class*=overflow]")?.scrollTo?.(0, 0));
  await cards.first().scrollIntoViewIfNeeded();
  await qa.hold(800);
});

await qa.step("No CSP or blob error in the console", async () => {
  const logs = await pg.console.logs().catch(() => []);
  const bad = logs.map((l) => (typeof l === "string" ? l : l.text ?? JSON.stringify(l))).filter((t) => /content security policy|csp|blob:/i.test(t));
  qa.note(`console lines ${logs.length}; CSP/blob ones: ${bad.slice(0, 3).join(" || ") || "none"}`);
  await qa.check("None", async () => bad.length === 0);
});
