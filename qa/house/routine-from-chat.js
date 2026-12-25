// I. A routine asked for in chat: a "Created routine" card with its switch on, the routine shows up by itself in a
// Routines tab that was already open, and switching it off from the card leaves it "Off" on Routines. The routine's
// row has no switch: its status word is in the row and its own switch is in the routine's details sheet. Whatever
// happens, the finally block closes the extra tab and deletes the routine this run made (switched off first), so it
// never runs and QA routines don't pile up. The extra tab isn't filmed (live-qa films only its own tab); its result is
// a check.
// qa-interval: 500
let other = null, pg = null;
// A fresh name each run, so earlier QA routines never answer for this one.
const NAME = `QA weekly summary ${new Date().toISOString().slice(5, 16).replace(/[-T:]/g, "")}`;
const toggle = (scope) => scope.getByRole("switch", { name: `${NAME} on or off` });
// Aside's isChecked() is always false on a role=switch button, so read aria-checked.
const isOn = async (t) => (await t.getAttribute("aria-checked")) === "true";
const rowIn = (p) => p.getByRole("main").getByRole("listitem").filter({ has: p.getByRole("button", { name: NAME, exact: true }) });
const statusIn = (p) => rowIn(p).locator("[data-routine-status]");
/** Waits (in fixed short holds) for a switch to read off after a press; true once it does. */
async function waitOff(t) {
  for (let i = 0; i < 40; i++) {
    if (!(await isOn(t))) return true;
    await qa.hold(150);
  }
  return !(await isOn(t));
}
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
    // Rows have no switch: the row's own status says it's on, and the switch waits in its details sheet.
    await qa.waitFor(rowIn(other).getByRole("button", { name: NAME, exact: true }), "It appears in the other tab", { timeout: 8000 });
    await qa.waitFor(statusIn(other).filter({ hasText: /^On$/ }), "Its row says On there too", { timeout: 8000 });
    await qa.check("Its row says On there too", async () => (await statusIn(other).innerText()).trim() === "On");
  });

  await qa.step("Switch it off from the card", async () => {
    await qa.click(toggle(log), "Switch off");
    const off = await waitOff(toggle(log));
    await qa.check("The card's switch is off", async () => off);
  });

  await qa.step("Routines lists it as Off", async () => {
    await qa.click(pg.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Routines" }), "Routines");
    await qa.waitFor(statusIn(pg).filter({ hasText: /^Off$/ }), "Its row says Off", { timeout: 8000 });
    await qa.check("Its row says Off", async () => (await statusIn(pg).innerText()).trim() === "Off");
    await qa.check("Next run says Off", async () => /(^|\s)Off(\s|$)/.test(await rowIn(pg).innerText()));
  });
} finally {
  if (other) await closeTab(other);
  // Leave nothing behind: if the agent made the routine, switch it off in its details sheet, then delete it by name.
  if (asked && pg) {
    await pg.goto("__TARGET__/#/routines");
    const nameButton = pg.getByRole("main").getByRole("button", { name: NAME, exact: true });
    // Not found within 8 s means the agent never made it; said in the report, never hidden.
    const exists = await nameButton.waitFor({ timeout: 8000 }).then(() => true, () => false);
    if (!exists) qa.note(`cleanup: no routine named ${NAME} to delete`);
    else {
      await qa.click(nameButton, "Open routine");
      const sheet = pg.getByRole("dialog", { name: NAME });
      await qa.waitFor(sheet, "Its details", { timeout: 8000 });
      const sw = sheet.getByRole("switch", { name: `${NAME} on or off` });
      if ((await sw.count()) > 0 && (await isOn(sw))) {
        await qa.click(sw, "Switch it off in its details");
        await waitOff(sw);
        qa.note(`cleanup: switched ${NAME} off`);
      }
      await qa.click(sheet.getByRole("button", { name: "Close", exact: true }), "Close its details");
      await qa.waitFor(sheet, "Its details close", { state: "hidden", timeout: 5000 });
      await qa.click(pg.getByRole("button", { name: `Actions for ${NAME}`, exact: true }), "Routine actions");
      await qa.click(pg.getByRole("menuitem", { name: "Delete", exact: true }), "Delete");
      await qa.click(pg.getByRole("dialog", { name: "Delete routine" }).getByRole("button", { name: "Delete", exact: true }), "Delete routine");
      await qa.waitFor(rowIn(pg).getByRole("button", { name: NAME, exact: true }), "Its row goes", { state: "detached", timeout: 8000 });
      qa.note(`cleanup: deleted ${NAME}`);
    }
  }
}
