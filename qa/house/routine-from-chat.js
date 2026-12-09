// I. A routine asked for in chat: a "Created routine" card with its switch on, the routine shows
// up by itself in a Routines tab that was already open, and switching it off from the card leaves
// it "Off" on Routines. Whatever happens, the finally block closes the extra tab and deletes the
// routine this run made (switched off first), so it never runs and QA routines don't pile up. The
// extra tab isn't filmed (live-qa films only its own tab); its result is a check.
// qa-interval: 500
let other = null, pg = null;
// A fresh name each run, so earlier QA routines never answer for this one.
const NAME = `QA weekly summary ${new Date().toISOString().slice(5, 16).replace(/[-T:]/g, "")}`;
const toggle = (p) => p.getByRole("switch", { name: `${NAME} on or off` });
// Aside's isChecked() is always false on a role=switch button, so read aria-checked.
const isOn = async (t) => (await t.getAttribute("aria-checked")) === "true";
let asked = false;

try {
  other = await openTab("__TARGET__/#/routines");
  pg = await qa.open("__TARGET__/#/chats/new");
  await pg.setViewportSize({ width: 1440, height: 900 });
  const box = pg.getByRole("textbox", { name: "Message Inhouse" });
  const stop = pg.getByRole("button", { name: "Stop" });
  const log = pg.getByRole("log", { name: "Conversation" });

  await qa.step("Ask for a routine in chat", async () => {
    await qa.waitFor(other.getByRole("heading", { level: 1, name: "Routines" }), "Routines open in another tab", { timeout: 6000 });
    await qa.waitFor(box, "The composer", { timeout: 6000 });
    await qa.fill(box, `QA check: create a routine named ${NAME} that would summarize the week every Monday at 9am.`, { label: "Message" });
    await qa.click(pg.getByRole("button", { name: "Send" }), "Send");
    asked = true;
    await qa.waitFor(log.getByRole("button", { name: `Open routine: ${NAME}` }), "The Created routine card", { timeout: 35000 });
    await qa.waitFor(stop, "The answer finished", { state: "hidden", timeout: 12000 });
  });

  await qa.step("The card shows it on", async () => {
    await qa.check("The card says Created routine", async () => await log.getByText("Created routine").first().isVisible());
    // The card's switch renders once the routines list holds the routine.
    await qa.waitFor(toggle(log), "Its switch", { timeout: 8000 });
    await qa.check("Its switch is on", async () => await isOn(toggle(log)));
  });

  await qa.step("The other Routines tab shows it without a reload", async () => {
    await qa.waitFor(toggle(other), "It appears in the other tab", { timeout: 8000 });
    await qa.check("It's on there too", async () => await isOn(toggle(other)));
  });

  await qa.step("Switch it off from the card", async () => {
    await qa.click(toggle(log), "Switch off");
    await qa.hold(800); // the switch turns over once the change is saved
    await qa.check("The card's switch is off", async () => !(await isOn(toggle(log))));
  });

  await qa.step("Routines lists it as Off", async () => {
    await qa.click(pg.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Routines" }), "Routines");
    const row = pg.getByRole("main").getByRole("listitem").filter({ has: toggle(pg) });
    await qa.waitFor(row, "Its row", { timeout: 8000 });
    await qa.check("Its switch is off", async () => !(await isOn(toggle(row))));
    await qa.check("Next run says Off", async () => /(^|\s)Off(\s|$)/.test(await row.innerText()));
  });
} finally {
  if (other) await closeTab(other);
  // Leave nothing behind: if the agent made the routine, switch it off, then delete it.
  if (asked && pg) {
    await pg.goto("__TARGET__/#/routines");
    const t = toggle(pg.getByRole("main"));
    // Not found within 8 s means the agent never made it; said in the report, never hidden.
    const exists = await t.waitFor({ timeout: 5000 }).then(() => true, () => false);
    if (!exists) qa.note(`cleanup: no routine named ${NAME} to delete`);
    else {
      if (await isOn(t)) { await t.click(); qa.note(`cleanup: switched ${NAME} off`); }
      await pg.getByRole("button", { name: `Actions for ${NAME}`, exact: true }).click();
      await pg.getByRole("menuitem", { name: "Delete" }).click();
      await pg.getByRole("dialog", { name: "Delete routine" }).getByRole("button", { name: "Delete", exact: true }).click();
      await t.waitFor({ state: "detached", timeout: 5000 });
      qa.note(`cleanup: deleted ${NAME}`);
    }
  }
}
