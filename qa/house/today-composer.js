// qa-interval: 100
// qa/house/today-composer.js adapted to UI polish 3's rule: Today arrives with the composer at rest as a pill; the Model
// menu at rest keeps it at rest; a click on the field opens it; presses inside the open box off the field (the strip
// beside the tools, the line over them) keep it open on every frame; a press outside rests it; New Task's box is as wide
// as Today's open one; a question sent from Today opens the task it starts. Sends one QA question.
const pg = await qa.open("__TARGET__/#/today");
await pg.setViewportSize({ width: 1440, height: 900 });
const ORIGIN = new URL("__TARGET__").origin;
const todayBox = pg.getByRole("textbox", { name: /^(Ask|Message) Inhouse$/ });
const box = pg.locator("[data-composer]");
const flex = () => box.getAttribute("data-composer-flex");
const width = async () => Math.round((await box.boundingBox()).width);
const sampleWhile = async (fn, ms) => {
  await pg.evaluate((ms) => {
    window.__qaSamples = []; const t0 = performance.now();
    const tick = () => {
      const c = document.querySelector("[data-composer]");
      const s = c ? `${c.getAttribute("data-composer-flex")}/${Math.round(c.getBoundingClientRect().height)}` : "none";
      const L = window.__qaSamples;
      if (!L.length || L[L.length - 1][1] !== s) L.push([Math.round(performance.now() - t0), s]);
      if (performance.now() - t0 < ms) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, ms);
  await fn();
  await qa.hold(ms);
  return await pg.evaluate(() => window.__qaSamples);
};
const at = (x, y) => ({ scrollIntoViewIfNeeded: async () => {}, boundingBox: async () => ({ x, y, width: 0, height: 0 }), click: () => pg.mouse.click(x, y) });
const stayedOpen = (samples) => samples.every(([, s]) => s.startsWith("open/"));

await qa.step("Today arrives with the composer at rest", async () => {
  await qa.waitFor(todayBox, "Today's composer", { timeout: 20000 });
  await qa.hold(1200);
  qa.note(`arrival: ${await flex()} ${Math.round((await box.boundingBox()).height)}px`);
  await qa.check("At rest on arrival", async () => (await flex()) === "rest");
});

await qa.step("The Model menu at rest keeps it at rest", async () => {
  await qa.click(pg.getByRole("button", { name: /^Model:/ }), "Model");
  await qa.hold(700);
  await pg.keyboard.press("Escape");
  await qa.hold(700);
  await qa.check("Still at rest", async () => (await flex()) === "rest");
});

let todayWidth = 0;
await qa.step("A click on the field opens it; presses off the field keep it open", async () => {
  await qa.click(todayBox, "Today's composer field");
  await qa.waitFor(pg.locator('[data-composer-flex="open"]'), "The open box", { timeout: 5000 });
  await qa.hold(700);
  todayWidth = await width();
  const tools = await pg.getByRole("button", { name: /^Tools read in this task/ }).boundingBox();
  const model = await pg.getByRole("button", { name: /^Model:/ }).boundingBox();
  const field = await todayBox.boundingBox();
  const strip = [Math.round((tools.x + tools.width + model.x) / 2), Math.round(tools.y + tools.height / 2)];
  const line = [Math.round(field.x + field.width / 2), Math.round((field.y + field.height + tools.y) / 2)];
  const s1 = await sampleWhile(() => qa.click(at(...strip), "The strip beside the tools"), 1200);
  const s2 = await sampleWhile(() => qa.click(at(...line), "The line between the field and the tools"), 1200);
  qa.note("strip: " + JSON.stringify(s1) + "; line: " + JSON.stringify(s2));
  await qa.check("Open on every frame through the strip press", async () => stayedOpen(s1));
  await qa.check("Open on every frame through the line press", async () => stayedOpen(s2));
  await qa.check("The field still has focus", async () => await todayBox.evaluate((e) => e === document.activeElement));
  await qa.click(pg.locator("h1").first(), "Outside the composer");
  await qa.waitFor(pg.locator('[data-composer-flex="rest"]'), "At rest again after a press outside", { timeout: 5000 });
});

await qa.step("New Task's composer is as wide as Today's open one", async () => {
  await pg.goto(ORIGIN + "/#/chats/new");
  await qa.waitFor(pg.getByRole("textbox", { name: "Message Inhouse" }), "New Task's composer", { timeout: 20000 });
  await qa.hold(800);
  const w = await width();
  qa.note(`Today ${todayWidth}px, New Task ${w}px`);
  await qa.check("Same width", async () => w === todayWidth);
});

await qa.step("A question sent from Today opens the task it starts", async () => {
  await pg.goto(ORIGIN + "/#/today");
  await qa.waitFor(todayBox, "Today's composer", { timeout: 20000 });
  await qa.click(todayBox, "Today's composer");
  await todayBox.fill("QA: how many orders came in today?");
  await pg.keyboard.press("Enter");
  await qa.waitFor(pg.getByRole("log", { name: "Conversation" }), "The task's conversation", { timeout: 15000 });
  await qa.check("On the task, not Today", async () => /^#\/chats\/(?!new$|all$)[^/]+$/.test(await pg.evaluate(() => location.hash)));
  await qa.check("The task holds the question", async () => (await pg.getByRole("log", { name: "Conversation" }).innerText()).includes("QA: how many orders came in today?"));
});
