// Owned by the PR sandbox (VERIFY.md §5). A draft written against house: its first sandbox run adapts the data it expects.
// I. A routine asked for in chat: a "Created routine" card with its switch on, the routine shows
// up by itself in a Routines tab that was already open, and switching it off from the card leaves
// it "Off" on the Routines page. It is switched off before the flow ends, so it never runs.
// The second tab isn't filmed (live-qa films only its own tab); its result is a check.
// qa-interval: 500
const other = await openTab("__TARGET__/#/routines");
const pg = await qa.open("__TARGET__/#/chats/new");
await pg.setViewportSize({ width: 1440, height: 900 });
const box = pg.getByRole("textbox", { name: "Message Inhouse" });
const stop = pg.getByRole("button", { name: "Stop" });
const log = pg.getByRole("log", { name: "Conversation" });
// A fresh name each run, so earlier QA routines never answer for this one.
const NAME = `QA weekly summary ${new Date().toISOString().slice(5, 16).replace(/[-T:]/g, "")}`;
const toggle = (p) => p.getByRole("switch", { name: `${NAME} on or off` });

await qa.step("Ask for a routine in chat", async () => {
  await qa.waitFor(other.getByRole("heading", { level: 1, name: "Routines" }), "Routines open in another tab", { timeout: 15000 });
  await qa.waitFor(box, "The composer", { timeout: 15000 });
  await qa.fill(box, `QA check: create a routine named ${NAME} that would summarize the week every Monday at 9am.`, { label: "Message" });
  await qa.click(pg.getByRole("button", { name: "Send" }), "Send");
  await qa.waitFor(log.getByText(/(Created|Updated) routine/).first(), "The routine card", { timeout: 60000 });
  await qa.waitFor(stop, "The answer finished", { state: "hidden", timeout: 30000 });
});

await qa.step("The card shows it on", async () => {
  await qa.check("The card says Created routine", async () => await log.getByText("Created routine").first().isVisible());
  await qa.check("The card names it", async () => await log.getByRole("button", { name: `Open routine: ${NAME}` }).isVisible());
  // The card's switch renders once the routines list holds the routine.
  await qa.waitFor(toggle(log), "Its switch", { timeout: 10000 });
  await qa.check("Its switch is on", async () => await toggle(log).isChecked());
});

await qa.step("The other Routines tab shows it without a reload", async () => {
  await qa.check("It appeared in the Routines tab by itself", async () => {
    try { await toggle(other).waitFor({ timeout: 10000 }); return await toggle(other).isChecked(); } catch { return false; }
  });
  await closeTab(other);
});

await qa.step("Switch it off from the card", async () => {
  await qa.click(toggle(log), "Switch off");
  await qa.check("The card's switch is off", async () => !(await toggle(log).isChecked()));
});

await qa.step("Routines lists it as Off", async () => {
  await qa.click(pg.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Routines" }), "Routines");
  const row = pg.getByRole("main").getByRole("listitem").filter({ has: toggle(pg) });
  await qa.waitFor(row, "Its row", { timeout: 10000 });
  await qa.check("Its switch is off", async () => !(await toggle(row).isChecked()));
  await qa.check("Next run says Off", async () => /\bOff\b/.test(await row.innerText()));
});
