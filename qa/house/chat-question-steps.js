// H. A card of several questions from the real model: the agent asks 2 to 5 questions in one question card, the
// composer asks them one at a time ("Question 1 of N"), picking an option moves on and Back goes to the one before,
// no empty answer bubble sits above the card while it's asked, Approvals lists the same card, a reload on question 2
// keeps question 2 and the first pick, and the answers go back together ("You answered: 1. … · 2. …") for one reply
// that uses every one. Whatever happens, the finally answers a card still waiting.
// qa-interval: 500
let pg = null, chatHash = "";

try {
  pg = await qa.open("__TARGET__/#/chats/new");
  await pg.setViewportSize({ width: 1440, height: 900 });
  const box = pg.getByRole("textbox", { name: "Message Inhouse" });
  const stop = pg.getByRole("button", { name: "Stop" });
  const log = pg.getByRole("log", { name: "Conversation" });
  const asking = pg.locator("[data-composer] [data-composer-question]");
  const ofN = asking.locator("[data-question-step]");
  const rows = asking.getByRole("button").filter({ hasNotText: /^(Back|Skip)$/ });
  const hash = () => pg.evaluate(() => location.hash);
  // "Question 2 of 3" as [2, 3], or null when the composer shows no step line.
  const stepOf = async () => {
    if (!(await ofN.count())) return null;
    const m = (await ofN.innerText()).match(/Question (\d) of (\d)/);
    return m ? [Number(m[1]), Number(m[2])] : null;
  };
  // A row's option, without its number and its key hint.
  const optionOf = async (row) => (await row.innerText()).replace(/^\d+\s*/, "").replace(/\s*(Enter|↑|check)\s*$/, "").trim();
  // A turn that only asks draws no answer card or note with nothing in it (the composer asks the question).
  const emptyBubbles = () => log.evaluate((el) => [...el.querySelectorAll("[data-answer-card], [data-note]")]
    .filter((b) => !b.innerText.trim() && !b.textContent.trim()).length);
  const atStep = (n) => qa.waitFor(ofN.filter({ hasText: `Question ${n} of ${total}` }), `Question ${n} of ${total}`, { timeout: 5000 });
  const picked = [];
  let total = 0;

  await qa.step("Ask for a promo plan that needs three answers first", async () => {
    await qa.waitFor(box, "The composer", { timeout: 10000 });
    await qa.fill(box, "QA check: plan a small promo for next week. Before you plan, ask me what you need to know: which product, what discount and which channel, all in one question card with options. After I answer, reply with a three-line plan only and take no actions.", { label: "Message" });
    await qa.click(pg.getByRole("button", { name: "Send" }), "Send");
    await qa.waitFor(ofN, "The composer asks question 1 of N", { timeout: 40000 });
    chatHash = await hash();
    const s = await stepOf();
    total = s ? s[1] : 0;
    qa.note(`the card holds ${total} questions`);
    await qa.check("It says Question 1 of N, N from 2 to 5", async () => s !== null && s[0] === 1 && total >= 2 && total <= 5);
    await qa.check("No Back on the first question", async () => !(await asking.getByRole("button", { name: "Back", exact: true }).count()));
    await qa.check("The first question has options", async () => (await rows.count()) >= 2);
    await qa.waitFor(stop, "The asking turn ends", { state: "hidden", timeout: 15000 });
    await qa.check("No empty answer bubble above the card", async () => (await emptyBubbles()) === 0);
  });

  await qa.step("Approvals lists the same card", async () => {
    await qa.click(pg.getByRole("navigation", { name: "Main" }).getByRole("button").filter({ hasText: "Approvals" }), "Approvals");
    const asks = pg.getByRole("region", { name: /^Needs your answer/ });
    await qa.waitFor(asks, "Needs your answer", { timeout: 8000 });
    await qa.check(`It holds a card at Question 1 of ${total}`, async () =>
      (await asks.getByRole("group").filter({ hasText: `Question 1 of ${total}` }).count()) > 0);
  });

  await qa.step("Back in the chat, the card is still asked", async () => {
    await pg.evaluate(() => history.back());
    await qa.waitFor(ofN, "Back in the chat", { timeout: 8000 });
    await qa.check("Back on the same chat", async () => (await hash()) === chatHash);
  });

  await qa.step("Picking an option moves on; Back goes to the one before", async () => {
    const first = await optionOf(rows.first());
    await qa.click(rows.first(), "Pick the first option");
    await atStep(2);
    await qa.check("Question 2 asks something else", async () => (await optionOf(rows.first())) !== first);
    await qa.click(asking.getByRole("button", { name: "Back", exact: true }), "Back");
    await atStep(1);
    await qa.check("With the same first option", async () => (await optionOf(rows.first())) === first);
    picked[0] = first;
    await qa.click(rows.first(), "Pick the first option again");
    await atStep(2);
  });

  await qa.step("A reload on question 2 keeps question 2 and the first pick", async () => {
    const q2 = await optionOf(rows.first());
    await pg.reload();
    await qa.waitFor(ofN, "The card after reload", { timeout: 15000 });
    qa.note(`after the reload the card shows ${JSON.stringify(await stepOf())}`);
    await qa.check(`Still on Question 2 of ${total}`, async () => JSON.stringify(await stepOf()) === JSON.stringify([2, total]));
    await qa.check("Question 2's options, not question 1's", async () => (await optionOf(rows.first())) === q2);
    await qa.check("No empty answer bubble above the card after the reload", async () => (await emptyBubbles()) === 0);
  });

  await qa.step("Answer every question; the answers go together", async () => {
    // From wherever the reload left it, answer each step with its first option (the step's number keeps the order).
    // The first pick was made before the reload (picked[0]); the answers sent must still hold it.
    const [from] = (await stepOf()) ?? [1];
    for (let n = from; n <= total; n++) {
      if (n > from) await atStep(n);
      picked[n - 1] = await optionOf(rows.first());
      await qa.click(rows.first(), `Answer question ${n}`);
    }
    qa.note(`answers: ${picked.join(" | ")}`);
    await qa.waitFor(asking, "The composer is back to normal", { state: "hidden", timeout: 10000 });
    await qa.check("Every question got an answer", async () => picked.filter(Boolean).length === total);
    // The resume starts a moment after the card leaves: wait for it to start, then to end.
    await qa.waitFor(stop, "The agent carries on", { timeout: 15000 });
    await qa.waitFor(stop, "The agent finishes", { state: "hidden", timeout: 30000 });
  });

  await qa.step("The reply uses every answer", async () => {
    const worked = log.getByRole("button", { name: /^Worked\b/ }).last();
    const answered = log.getByText(/^You answered: 1\. /);
    for (let i = 0; i < 3 && !(await answered.isVisible()); i++) {
      if ((await worked.getAttribute("aria-expanded")) !== "true") await qa.click(worked, "Open the steps");
      await answered.waitFor({ timeout: 3000 }).catch(() => {});
    }
    await qa.check(`The steps show all ${total} answers numbered`, async () =>
      (await answered.isVisible()) && (await answered.innerText()).includes(`${total}. `));
    await qa.check("Answer 1 is the pick made before the reload", async () =>
      (await answered.isVisible()) && (await answered.innerText()).includes(`1. ${picked[0]}`));
    const reply = (await log.innerText()).split(/You answered: /).at(-1).toLowerCase();
    // Each answer's first word of three letters or more: options are short labels the plan should repeat.
    const keys = picked.map((o) => (o.toLowerCase().match(/[a-z0-9%]{3,}/) ?? [o.toLowerCase()])[0]);
    qa.note(`looking for: ${keys.join(", ")}`);
    await qa.check("The plan names every answer", async () => keys.every((k) => reply.includes(k)));
  });
} finally {
  // Leave no card waiting on Approvals: pick the first option of each step left in this chat.
  if (pg && chatHash) {
    if ((await pg.evaluate(() => location.hash)) !== chatHash) await pg.goto(`__TARGET__/${chatHash}`);
    const left = pg.locator("[data-composer] [data-composer-question]");
    for (let i = 0; i < 6 && (await left.waitFor({ timeout: 4000 }).then(() => true, () => false)); i++) {
      await left.getByRole("button").filter({ hasNotText: /^(Back|Skip)$/ }).first().click();
      qa.note("cleanup: answered a waiting step with its first option");
      await qa.hold(500);
    }
  }
}
