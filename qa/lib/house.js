// What the house flows share. `qa` is the skill's helper; `pg` is the flow's page.
const says = async (loc) => (await loc.innerText()).replace(/\s+/g, " ").trim();
/** Sends a message from the composer and waits for the agent to start. */
async function ask(pg, text, timeout = 15000) {
  await qa.fill(pg.getByRole("textbox", { name: "Message Inhouse" }), text, { label: "Message" });
  await qa.click(pg.getByRole("button", { name: "Send", exact: true }), "Send");
  await qa.waitFor(pg.getByRole("button", { name: "Stop", exact: true }), "The agent starts", { timeout });
}
/** Fails the named check and ends the flow: the journey can't go on from here. */
async function skip(why) {
  await qa.check(`SKIPPED: ${why}`, async () => false);
  throw new Error(why);
}
/** Cleanup: answers No on every approval card left in the open task. */
async function sayNo(pg) {
  const no = pg.getByRole("log", { name: "Conversation" }).getByRole("button", { name: "No", exact: true });
  for (let i = 0; i < 5 && (await no.count()); i++) { await no.first().click(); qa.note("cleanup: answered No on an approval card"); await pg.waitForTimeout(800); }
}
