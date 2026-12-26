// What the preview flows share: the demo's switches. `pg` is the including flow's page.
const says = async (loc) => (await loc.innerText()).replace(/\s+/g, " ").trim();
/** Picks a scenario (`reset` clears the demo's saved answers first, `at` goes there before the reload), then reloads. */
async function scenario(name, { reset = false, at } = {}) {
  await pg.getByRole("button", { name: /^Demo switches:/ }).click();
  const panel = pg.getByRole("dialog", { name: "Demo switches" });
  if (reset) await panel.getByRole("button", { name: "Reset demo" }).click();
  if (name) await panel.getByRole("button", { name, exact: true }).click();
  await panel.getByRole("button", { name: "Close demo switches" }).click();
  if (at) await pg.goto(at);
  await pg.reload();
}
