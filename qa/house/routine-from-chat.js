// I. A routine asked for in chat: a "Created routine" card with its switch on, the routine shows
// up by itself in a Routines tab that was already open, and switching it off from the card leaves
// it "Off" on Routines. Whatever happens, the finally block switches it off and closes the extra
// tab, so the routine never runs. The extra tab isn't filmed (live-qa films only its own tab);
// its result is a check.
// qa-interval: 500
const other = await openTab("__TARGET__/#/routines");
let otherOpen = true;
const pg = await qa.open("__TARGET__/#/chats/new");
await pg.setViewportSize({ width: 1440, height: 900 });
const box = pg.getByRole("textbox", { name: "Message Inhouse" });
const stop = pg.getByRole("button", { name: "Stop" });
const log = pg.getByRole("log", { name: "Conversation" });
// A fresh name each run, so earlier QA routines never answer for this one.
const NAME = `QA weekly summary ${new Date().toISOString().slice(5, 16).replace(/[-T:]/g, "")}`;
const toggle = (p) => p.getByRole("switch", { name: `${NAME} on or off` });
let asked = false;

try {
  await qa.step("Ask for a routine in chat", async () => {
    await qa.waitFor(other.getByRole("heading", { level: 1, name: "Routines" }), "Routines open in another tab", { timeout: 6000 });
    await qa.waitFor(box, "The composer", { timeout: 6000 });
    await qa.fill(box, `QA check: create a routine named ${NAME} that would summarize the week every Monday at 9am.`, { label: "Message" });
    await qa.click(pg.getByRole("button", { name: "Send" }), "Send");
    asked = true;
    await qa.waitFor(log.getByRole("button", { name: `Open routine: ${NAME}` }), "The Created routine card", { timeout: 40000 });
    await qa.waitFor(stop, "The answer finished", { state: "hidden", timeout: 15000 });
  });

  await qa.step("The card shows it on", async () => {
    await qa.check("The card says Created routine", async () => await log.getByText("Created routine").first().isVisible());
    // The card's switch renders once the routines list holds the routine.
    await qa.waitFor(toggle(log), "Its switch", { timeout: 8000 });
    await qa.check("Its switch is on", async () => await toggle(log).isChecked());
  });

  await qa.step("The other Routines tab shows it without a reload", async () => {
    await qa.waitFor(toggle(other), "It appears in the other tab", { timeout: 8000 });
    await qa.check("It's on there too", async () => await toggle(other).isChecked());
  });

  await qa.step("Switch it off from the card", async () => {
    await qa.click(toggle(log), "Switch off");
    await qa.check("The card's switch is off", async () => !(await toggle(log).isChecked()));
  });

  await qa.step("Routines lists it as Off", async () => {
    await qa.click(pg.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Routines" }), "Routines");
    const row = pg.getByRole("main").getByRole("listitem").filter({ has: toggle(pg) });
    await qa.waitFor(row, "Its row", { timeout: 8000 });
    await qa.check("Its switch is off", async () => !(await toggle(row).isChecked()));
    await qa.check("Next run says Off", async () => /(^|\s)Off(\s|$)/.test(await row.innerText()));
  });
} finally {
  if (otherOpen) { await closeTab(other); otherOpen = false; }
  // Leave nothing running: if the routine exists and is on, switch it off on Routines.
  if (asked) {
    await pg.goto("__TARGET__/#/routines");
    const t = toggle(pg.getByRole("main"));
    // Not found within 8 s means the agent never made it; said in the report, never hidden.
    const exists = await t.waitFor({ timeout: 8000 }).then(() => true, () => false);
    if (!exists) qa.note(`cleanup: no routine named ${NAME} to switch off`);
    else {
      if (await t.isChecked()) { await t.click(); qa.note(`cleanup: switched ${NAME} off`); }
      qa.note(`cleanup: ${NAME} is ${(await t.isChecked()) ? "STILL ON" : "off"}`);
    }
  }
}
