// UI polish 3's open catalog on house: all 12 open connectors show on Tools (the ones connected under Connected, the rest
// in Not connected with Connect), each with a logo, never initials; a catalog entry's Connect dialog opens on that entry
// and is closed without continuing; a connected catalog tool's own page opens. Read-only: nothing is connected or removed.
const pg = await qa.open("__TARGET__/#/tools");
await pg.setViewportSize({ width: 1440, height: 900 });
const ORIGIN = new URL("__TARGET__").origin;
const main = pg.getByRole("main");
const OPEN = ["Klaviyo", "Notion", "Linear", "Airtable", "Mailchimp", "Gorgias", "Stripe", "PayPal", "Customer.io", "ShipBob", "Loop Returns", "Triple Whale"];

await qa.step("A reload's first frames: the list never offers Connect for a connected tool", async () => {
  await qa.waitFor(pg.getByRole("heading", { level: 2, name: /^Store and shipping/ }), "The list", { timeout: 20000 });
  await qa.hold(1500);
  // One card per tool in this build: read each frame's Connect buttons and compare them with what is connected in the end.
  const read = () => main.evaluate((m) => ({ on: [...m.querySelectorAll("[data-tool-row]")].filter((e) => e.querySelector('[role=img][aria-label="Connected"]')).map((e) => e.querySelector("[data-card-open]")?.textContent.trim()), offers: [...m.querySelectorAll('button[aria-label^="Connect, "]')].map((x) => x.getAttribute("aria-label").slice(9)) })).catch(() => null);
  const frames = [];
  await pg.reload();
  for (let k = 0; k < 40; k++) { const f = await read(); if (f && JSON.stringify(frames.at(-1)) !== JSON.stringify(f)) frames.push(f); await qa.hold(100); }
  const on = frames.at(-1).on, wrong = frames.flatMap((f) => f.offers.filter((o) => on.includes(o)));
  qa.note(`${frames.length} different frames; connected: ${on.join(", ")}; wrongly offered: ${[...new Set(wrong)].join(", ") || "none"}`);
  await qa.check("No frame offers Connect for a connected tool", async () => on.length > 0 && wrong.length === 0);
});

await qa.step("All 12 open catalog connectors are listed with logos", async () => {
  await qa.waitFor(pg.getByRole("heading", { level: 2, name: /^Store and shipping/ }), "Store and shipping", { timeout: 20000 });
  const folded = main.getByRole("button", { name: /^Show all, / });
  for (let i = 0; i < 6 && (await folded.count()); i++) await qa.click(folded.first(), "Show all");
  // Logos load after the rows draw: give them up to 6 s before judging.
  const read = () => pg.evaluate((names) => {
    const m = document.querySelector("main");
    return names.map((n) => {
      const row = [...m.querySelectorAll("[data-tool-row]")].find((e) => e.innerText.replace(/\s+/g, " ").trim().startsWith(n + " ") || e.innerText.trim() === n);
      const img = row?.querySelector("img");
      return { n, listed: !!row, logo: !!img && img.complete && img.naturalWidth > 0 };
    });
  }, OPEN);
  let seen = await read();
  for (let k = 0; k < 12 && !seen.every((s) => s.logo); k++) { await qa.hold(500); seen = await read(); }
  qa.note(seen.map((s) => `${s.n}:${s.listed ? (s.logo ? "logo" : "NO LOGO") : "MISSING"}`).join(", "));
  await qa.check("Every one of the 12 is listed", async () => seen.every((s) => s.listed));
  await qa.check("Every one has a loaded logo", async () => seen.every((s) => s.logo));
  await qa.check("No closed entry offers Connect (Xero, Canva, Intercom, Square)", async () =>
    (await main.getByRole("button", { name: /^Connect, (Xero|Canva|Intercom|Square)$/ }).count()) === 0);
});

await qa.step("A catalog entry's Connect opens its dialog; closed without continuing", async () => {
  await qa.click(main.getByRole("button", { name: "Connect, Loop Returns" }), "Connect, Loop Returns");
  const d = pg.getByRole("dialog");
  await qa.waitFor(d.getByRole("heading", { name: "Connect Loop Returns" }), "The dialog on Loop Returns", { timeout: 8000 });
  await qa.check("It offers Sign in to Loop Returns (not pressed)", async () => await d.getByRole("button", { name: "Sign in to Loop Returns" }).isVisible());
  await qa.hold(800);
  await qa.click(d.getByRole("button", { name: "Close" }), "Close");
  await qa.waitFor(d, "The dialog closed", { state: "hidden", timeout: 5000 });
  await qa.check("Loop Returns still not connected", async () => await main.getByRole("button", { name: "Connect, Loop Returns" }).isVisible());
});

await qa.step("A connected catalog tool's page opens", async () => {
  await qa.click(main.getByRole("button", { name: "Klaviyo", exact: true }).first(), "Klaviyo");
  await qa.waitFor(pg.getByRole("heading", { level: 1, name: /Klaviyo/ }), "Klaviyo's page", { timeout: 10000 });
  await qa.hold(1200);
  const t = (await pg.getByRole("main").innerText()).replace(/\s+/g, " ");
  qa.note(`page: ${t.slice(0, 200)}`);
  await qa.check("It offers Edit name and what it's for", async () => await pg.getByRole("button", { name: "Edit name and what it's for" }).isVisible());
  await qa.check("It says what it's for (a line under the name)", async () => /Klaviyo .{20,}Disconnect/.test(t.replace(/edit /, "")));
  await qa.check("Still on house", async () => new URL(pg.url()).origin === ORIGIN);
});
