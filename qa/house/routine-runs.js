// K. Each routine's run history: no failed or lost runs in the last 24 hours. Read-only: opens each
// routine (not the QA ones) and reads its "Last runs"; never runs, edits, switches or deletes one.
const pg = await qa.open("__TARGET__/#/routines");
await pg.setViewportSize({ width: 1440, height: 900 });
const main = pg.getByRole("main");
// A failed run has no "Failed" label, only its result text ("It stopped before it finished", "Shopify isn't connected").
const BAD = /couldn't|could not|isn't connected|failed|lost|error|stopped|timed out/i;
// "Today, 12:00 PM" / "Tue, Dec 8, 7:00 PM" as the run list words them, in this Mac's time zone.
const RUN = /^(Today|Yesterday|[A-Z][a-z]{2}(?:, [A-Z][a-z]{2} \d{1,2})?), (\d{1,2}):(\d{2}) ([AP]M)\b\s*(.*)$/;
const since = Date.now() - 24 * 3600 * 1000;
function runTime(day, h, m, ap) {
  const d = new Date();
  if (day === "Yesterday") d.setDate(d.getDate() - 1);
  else if (/^[A-Z][a-z]{2}$/.test(day)) {
    // A weekday alone ("Mon") means the latest such day before today.
    const want = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(day);
    do d.setDate(d.getDate() - 1); while (d.getDay() !== want);
  } else if (day !== "Today") {
    const [, mon, date] = day.match(/, ([A-Z][a-z]{2}) (\d{1,2})$/);
    d.setMonth(["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].indexOf(mon), Number(date));
    if (d.getTime() > Date.now() + 86400000) d.setFullYear(d.getFullYear() - 1);
  }
  d.setHours((Number(h) % 12) + (ap === "PM" ? 12 : 0), Number(m), 0, 0);
  return d.getTime();
}

let names = [];
await qa.step("Open Routines", async () => {
  await qa.waitFor(pg.getByRole("heading", { level: 1, name: "Routines" }), "Routines heading", { timeout: 15000 });
  const switches = await main.getByRole("switch").all();
  names = (await Promise.all(switches.map((s) => s.getAttribute("aria-label")))).map((l) => String(l).replace(/ on or off$/, "")).filter((n) => !/^QA\b/.test(n));
  qa.note(`routines to read: ${names.join(", ")}`);
  await qa.check("There are routines to read", async () => names.length > 0);
});

for (const name of names) {
  await qa.step(`${name}: no failed runs in the last 24 h`, async () => {
    await qa.click(main.getByRole("button", { name, exact: true }), name);
    const dialog = pg.getByRole("dialog", { name });
    await qa.waitFor(dialog.getByRole("heading", { name: "Last runs" }), "Its run history", { timeout: 10000 });
    await qa.check("Its run history loads", async () => !(await dialog.getByText("Couldn't load the last runs.").count()));
    const runs = await dialog.getByRole("list", { name: "Last runs" }).getByRole("listitem").allInnerTexts();
    const bad = [];
    for (const run of runs) {
      const m = RUN.exec(run.replace(/\s+/g, " ").replace(/ Steps$/, "").trim());
      if (!m || runTime(m[1], m[2], m[3], m[4]) < since) continue;
      if (BAD.test(m[5])) bad.push(`${m[1]}, ${m[2]}:${m[3]} ${m[4]}: ${m[5]}`);
    }
    for (const b of bad) qa.note(`${name} run ${b}`);
    await qa.check(`${name}: ${bad.length ? bad.length + " failed or lost run(s)" : "every recent run finished"}`, async () => bad.length === 0);
    await qa.click(dialog.getByRole("button", { name: "Close" }), "Close");
    await qa.waitFor(dialog, "The routine closes", { state: "hidden", timeout: 5000 });
  });
}
