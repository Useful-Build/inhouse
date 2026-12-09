// F. A read tool call with Notion: the progress line names Notion while the agent works, and the
// finished steps and sources name it too. The logos are images without names (alt=""), so the
// reel and the stills show them; the checks read the words next to them.
// qa-interval: 500
const pg = await qa.open("__TARGET__/#/chats/new");
await pg.setViewportSize({ width: 1440, height: 900 });
const box = pg.getByRole("textbox", { name: "Message Inhouse" });
const stop = pg.getByRole("button", { name: "Stop" });
const log = pg.getByRole("log", { name: "Conversation" });
const VENDOR = "Notion";
const ASK = "QA check: using Notion, list 3 pages you can read without changing anything.";

await qa.step(`Ask for a read from ${VENDOR}`, async () => {
  await qa.waitFor(box, "The composer", { timeout: 15000 });
  await qa.fill(box, ASK, { label: "Message" });
  await qa.click(pg.getByRole("button", { name: "Send" }), "Send");
  await qa.waitFor(stop, "The agent starts", { timeout: 20000 });
});

await qa.step(`The progress line shows ${VENDOR} while it works`, async () => {
  // The visible line is aria-hidden; the same words go to a screen-reader status region.
  await qa.waitFor(pg.getByRole("status").filter({ hasText: new RegExp(VENDOR, "i") }).first(), `A ${VENDOR} step in progress`, { state: "attached", timeout: 45000 });
});

await qa.step("The answer finishes", async () => {
  await qa.waitFor(stop, "The answer finished", { state: "hidden", timeout: 60000 });
  await qa.check("No approval card was needed for a read", async () => !(await log.getByRole("button", { name: /^(Approve|Allow once)$/ }).count()));
  await qa.check("An answer follows the question", async () => { const t = await log.innerText(); return t.length - (t.indexOf(ASK) + ASK.length) > 60; });
});

await qa.step(`The finished steps and sources name ${VENDOR}`, async () => {
  const steps = log.getByRole("button", { name: /\d+ steps?$/ }).last();
  await qa.check(`The steps button names ${VENDOR}`, async () => new RegExp(VENDOR, "i").test((await steps.getAttribute("aria-label")) || (await steps.innerText())));
  await qa.click(steps, "Open the steps");
  await qa.check("The steps list opens", async () => (await steps.getAttribute("aria-expanded")) === "true");
  const sources = log.getByRole("button", { name: /^\d+ sources?$/ }).last();
  if (await sources.count()) {
    await qa.click(sources, "Open the sources");
    await qa.check(`A source is from ${VENDOR}`, async () => (await log.getByRole("listitem").filter({ hasText: new RegExp(VENDOR, "i") }).count()) > 0);
  } else qa.note("this answer listed no sources");
});
