// The not-read dot is kept on the server (#1879): a task that finishes while I'm on another page gets the dot in the
// sidebar, opening it takes the dot away, and a reload keeps it read. While the agent works, the composer's Stop is
// red (#1900; its computed fill is read here, judge the shade from the stills). The dot itself is aria-hidden: the
// row says it in words through its description ("Finished, not read yet"), which is what this reads. The row is found
// by the task's id (data-chat-row), the one handle that tells this task from others with the same title.
// qa-interval: 500
const pg = await qa.open("__TARGET__/#/chats/new");
await pg.setViewportSize({ width: 1440, height: 900 });
const box = pg.getByRole("textbox", { name: "Message Inhouse" });
const stop = pg.getByRole("button", { name: "Stop" });
const sidebar = pg.getByRole("complementary", { name: "Sidebar" });
const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const ASK = "QA check: in four short bullet points, what can you help me with in my store? No tools needed.";
let id = "", title = "";
// The sidebar row for this task: its words and its description (the mark said in words), read in the page.
const row = () => pg.evaluate((chat) => {
  const box = [...document.querySelectorAll('aside [data-chat-row]')].find((r) => r.getAttribute("data-chat-row") === chat);
  const b = box?.querySelector("button");
  if (!b) return null;
  const d = b.getAttribute("aria-describedby");
  return { title: b.textContent.trim(), mark: d ? (document.getElementById(d)?.textContent.trim() ?? "") : "" };
}, id);

await qa.step("Ask a short question in a new task; Stop is red while it works", async () => {
  await qa.waitFor(box, "The composer", { timeout: 10000 });
  await qa.fill(box, ASK, { label: "Message" });
  await qa.click(pg.getByRole("button", { name: "Send" }), "Send");
  await qa.waitFor(stop, "The agent starts", { timeout: 15000 });
  const fill = await stop.evaluate((b) => getComputedStyle(b).backgroundColor);
  qa.note(`Stop's fill: ${fill}`);
  await qa.check("Stop's fill is red (red channel high, green and blue low)", async () => {
    const [r, g, b] = (fill.match(/[\d.]+/g) ?? []).map(Number);
    return r >= 170 && g <= 90 && b <= 90;
  });
  id = decodeURIComponent((await pg.evaluate(() => location.hash)).replace(/^#\/chats\//, ""));
  await qa.check("The task has its own address", async () => id !== "" && id !== "new");
});

await qa.step("Go to Tools while it answers", async () => {
  await qa.click(pg.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Plugins" }), "Plugins");
  await qa.waitFor(pg.getByRole("heading", { level: 1, name: "Plugins" }), "Tools", { timeout: 8000 });
  const r = await row();
  qa.note(`the row now: ${JSON.stringify(r)}`);
  await qa.check("The task's row is in the sidebar", async () => r !== null);
});

await qa.step("It finishes: the row gets the not-read dot", async () => {
  let r = null;
  for (let i = 0; i < 120 && !(r?.mark === "Finished, not read yet"); i++) { await qa.hold(500); r = await row(); }
  title = r?.title ?? "";
  qa.note(`the row: ${JSON.stringify(r)}`);
  await qa.check("The row says Finished, not read yet", async () => r?.mark === "Finished, not read yet");
  await qa.check("The dot shows at the row's end", async () => await pg.evaluate((chat) => {
    const b = [...document.querySelectorAll("aside [data-chat-row]")].find((x) => x.getAttribute("data-chat-row") === chat)?.querySelector("button");
    const dot = b?.lastElementChild;
    const r = dot?.getBoundingClientRect();
    return !!r && r.width > 3 && r.width < 10 && getComputedStyle(dot).borderRadius !== "0px";
  }, id));
});

await qa.step("Open the task: the dot goes", async () => {
  await qa.click(sidebar.getByRole("button", { name: new RegExp(`^${esc(title)}`) }).first(), "The task");
  await qa.waitFor(pg.getByRole("log", { name: "Conversation" }), "The task", { timeout: 8000 });
  await qa.check("It's this task", async () => (await pg.evaluate(() => location.hash)).endsWith(id));
  await qa.hold(1500);
  await qa.check("The row no longer says not read", async () => (await row())?.mark === "");
});

await qa.step("Reload: it stays read", async () => {
  await pg.goto("__TARGET__/#/tools");
  await pg.reload();
  await qa.waitFor(pg.getByRole("heading", { level: 1, name: "Plugins" }), "Tools after the reload", { timeout: 10000 });
  await qa.waitFor(sidebar.getByRole("button", { name: new RegExp(`^${esc(title)}`) }).first(), "The task's row", { timeout: 10000 });
  await qa.hold(1500);
  const r = await row();
  qa.note(`after the reload: ${JSON.stringify(r)}`);
  await qa.check("Still read after the reload, on another page", async () => r !== null && r.mark === "");
});
