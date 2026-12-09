// Owned by the PR sandbox (VERIFY.md §5). A draft written against house: its first sandbox run adapts the data it expects.
// F2. A Stripe read in chat. If an approval card appears, approve it and check the chat's hold
// counts down from 5 seconds, and that the card names the tool once (not "stripe_stripe_...").
// With no card (reads set to Always allow), the answer just finishes; the report notes which.
// qa-interval: 500
const pg = await qa.open("__TARGET__/#/chats/new");
await pg.setViewportSize({ width: 1440, height: 900 });
const box = pg.getByRole("textbox", { name: "Message Inhouse" });
const stop = pg.getByRole("button", { name: "Stop" });
const send = pg.getByRole("button", { name: "Send" });
const log = pg.getByRole("log", { name: "Conversation" });
const approve = log.getByRole("button", { name: /^(Approve|Allow once)$/ }).first();

await qa.step("Ask for a Stripe read", async () => {
  await qa.waitFor(box, "The composer", { timeout: 15000 });
  await qa.fill(box, "QA check: using Stripe, list 3 customers, read only.", { label: "Message" });
  await qa.click(send, "Send");
  await qa.waitFor(stop, "The agent starts", { timeout: 20000 });
});

let carded = false;
await qa.step("An approval card or the finished answer", async () => {
  await qa.waitFor(approve.or(send), "An approval card, or the answer finishing", { timeout: 60000 });
  carded = await approve.isVisible();
  qa.note(carded ? "an approval card appeared" : "no approval card: the read ran without one");
});

if (carded) {
  await qa.step("Approve it: the hold counts down from 5 seconds", async () => {
    const card = log.getByRole("group").filter({ has: approve });
    const words = (await card.innerText()).replace(/\s+/g, " ");
    qa.note(`card: ${words.slice(0, 200)}`);
    await qa.check("The card names the tool once (no doubled name like stripe_stripe_)", async () => !/\b([a-z]+)_\1_/i.test(words));
    await qa.click(approve, "Approve");
    const timer = pg.getByRole("timer").first();
    await qa.waitFor(timer, "The hold line", { timeout: 5000 });
    const first = (await timer.innerText()).trim();
    qa.note(`hold line: ${first}`);
    await qa.check("The hold starts at 5 seconds (or 4 by the time it's read)", async () => /^Goes out in [45] seconds$/.test(first));
  });
}

await qa.step("The answer finishes", async () => {
  await qa.waitFor(stop, "The answer finished", { state: "hidden", timeout: 45000 });
  await qa.check("An answer follows", async () => (await log.innerText()).replace(/\s+/g, " ").length > 120);
});
