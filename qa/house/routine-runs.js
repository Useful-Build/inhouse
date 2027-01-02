// K. Each routine's run history on real store data: no failed, lost, missed or partly unread run in
// the last 24 hours. Read-only: opens each routine (not the QA ones, at most 6) and reads its
// "Last runs"; never runs, edits, switches or deletes one.
const pg = await qa.open("__TARGET__/#/routines");
await pg.setViewportSize({ width: 1440, height: 900 });
const main = pg.getByRole("main");
const MAX = 6;
// The app's own words for a run that went wrong (server/routines/store.ts resultWords, and the
// store check's "couldn't read <areas>" tail in server/today/words.ts). A failed run's icon is
// "error" (Routines.tsx RUN_ICON).
const BAD = /^Didn't finish$|^It stopped before it finished$|^It missed its time$|^It couldn't start$|couldn't read /;
// The time line: "Today at 12:00 PM" / "Tue, Dec 8 at 7:00 PM" / "Mon at 7:00 AM", in this Mac's time zone.
const RUN = /^(Today|Yesterday|[A-Z][a-z]{2}(?:, [A-Z][a-z]{2} \d{1,2})?) at (\d{1,2}):(\d{2})\s?([AP]M)$/;
// Two or more quiet runs in a row fold into one line that names their days, with no time ("Wed, Dec 23 to Tue, Dec 22").
const DAY = "(?:Today|Yesterday|[A-Z][a-z]{2}(?:, [A-Z][a-z]{2} \\d{1,2})?)";
const FOLDED = new RegExp(`^${DAY}(?: to ${DAY})?$`);
const isFolded = (r) => FOLDED.test(r.when) && /^\d+ quiet runs\. Nothing to report$/.test(r.text);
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
  await qa.waitFor(pg.getByRole("heading", { level: 1, name: "Routines" }), "Routines", { timeout: 10000 });
  // Each routine row opens with a button named for the routine (the page shows on or off as a dot, with no switch).
  const labels = await main.locator("[data-routine-open]").allInnerTexts();
  names = labels.map((l) => l.replace(/\s+/g, " ").trim()).filter((n) => n && !/^QA /.test(n)).slice(0, MAX);
  qa.note(`routines read: ${names.join(", ")}`);
  await qa.check("There are routines to read", async () => names.length > 0);
});

for (const name of names) {
  await qa.step(`${name}: no failed runs in the last 24 h`, async () => {
    await qa.click(main.getByRole("button", { name, exact: true }), name);
    const dialog = pg.getByRole("dialog", { name });
    await qa.waitFor(dialog.getByRole("list", { name: "Last runs" }), "Its run history", { timeout: 10000 });
    // Each run row is an icon (a Material Symbols word), then a block of a time line and a result line; the row may be a
    // button that opens the run or folds quiet runs, with a chevron and a Steps button beside it.
    const runs = await dialog.locator("[data-run-line]").evaluateAll((lis) => lis.map((li) => {
      const [when, text] = [...(li.querySelector("div.min-w-0")?.children ?? [])].map((d) => d.textContent.replace(/\s+/g, " ").trim());
      return { icon: li.querySelector(".ms")?.textContent.trim() ?? "", when: when ?? "", text: text ?? "" };
    }));
    const parsed = runs.map((r) => RUN.exec(r.when));
    const unparsed = runs.filter((r, i) => !isFolded(r) && (!parsed[i] || !r.text));
    for (const u of unparsed) qa.note(`unread run line: ${u.icon} | ${u.when} | ${u.text}`.slice(0, 160));
    await qa.check(`Every run line reads as a time and a result (${runs.length} rows)`, async () => runs.length > 0 && unparsed.length === 0);
    const bad = runs.filter((r, i) => parsed[i] && runTime(...parsed[i].slice(1, 5)) >= since && (r.icon === "error" || BAD.test(r.text))).map((r) => `${r.when}: ${r.text}`);
    for (const b of bad) qa.note(`${name} run ${b}`);
    await qa.check(`${name}: ${bad.length ? bad.length + " run(s) went wrong" : "every run in 24 h went fine"}`, async () => bad.length === 0);
    await qa.click(dialog.getByRole("button", { name: "Close" }), "Close");
    await qa.waitFor(dialog, "The routine closes", { state: "hidden", timeout: 5000 });
  });
}
