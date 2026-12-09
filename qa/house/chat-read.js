// F. A real vendor read, one run per vendor (qa/run.mjs: chat-read.js@Notion, @PayPal, @Stripe):
// the agent reads from __ARG__ and the finished steps and sources name it. Only the read is
// checked here; the answer itself is chat-answer.js's job. The vendor's logo on the progress line
// and steps is an image without a name, so the reel shows it.
// qa-interval: 500
const VENDOR = "__ARG__";
const pg = await qa.open("__TARGET__/#/chats/new");
await pg.setViewportSize({ width: 1440, height: 900 });
const box = pg.getByRole("textbox", { name: "Message Inhouse" });
const stop = pg.getByRole("button", { name: "Stop" });
const log = pg.getByRole("log", { name: "Conversation" });
const named = new RegExp(VENDOR.replace(".", "\\."), "i");

await qa.step(`Ask for a read from ${VENDOR}`, async () => {
  await qa.waitFor(box, "The composer", { timeout: 10000 });
  await qa.fill(box, `QA check: using ${VENDOR}, list 3 recent items you can read, read only, changing nothing.`, { label: "Message" });
  await qa.click(pg.getByRole("button", { name: "Send" }), "Send");
  await qa.waitFor(stop, "The agent starts", { timeout: 15000 });
  await qa.waitFor(stop, "The answer finished", { state: "hidden", timeout: 60000 });
});

await qa.step(`The steps and sources name ${VENDOR}`, async () => {
  const steps = log.getByRole("button", { name: /\d+ steps?$/ }).last();
  await qa.check("The answer has steps", async () => (await steps.count()) === 1);
  await qa.check(`The steps name ${VENDOR}`, async () => named.test(await steps.innerText()));
  await qa.check("No approval card for a read", async () => !(await log.getByRole("button", { name: /^(Approve|Allow once)$/ }).count()));
  const sources = log.getByRole("button", { name: /^\d+ sources?$/ }).last();
  await qa.check("The answer lists its sources", async () => (await sources.count()) === 1);
  await qa.click(sources, "Open the sources");
  // Only the sources list (its row's second line names the tool), never the answer's own bullets.
  const list = log.locator("[data-sources]").last().getByRole("list");
  await qa.waitFor(list, "The sources list", { timeout: 5000 });
  await qa.check(`A source is from ${VENDOR}`, async () => (await list.getByRole("listitem").filter({ hasText: named }).count()) > 0);
});
