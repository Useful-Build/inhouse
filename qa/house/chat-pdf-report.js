// The PDF skill on the house runner (#1903): ask for a one-page PDF report of last week's orders. A real PDF is saved
// and opens in the side panel; the panel shows the document, not an error. Judge the report from the stills: a title,
// a table or chart, no raw markdown (# or ** or pipes), nothing cut off.
// qa-interval: 1000
const NAME = "qa-orders-report.pdf";
const pg = await qa.open("__TARGET__/#/chats/new");
await pg.setViewportSize({ width: 1440, height: 900 });
const box = pg.getByRole("textbox", { name: "Message Inhouse" });
const stop = pg.getByRole("button", { name: "Stop" });
const panel = pg.getByRole("region", { name: `File: ${NAME}` });

await qa.step("Ask for a one-page PDF report of last week's orders", async () => {
  await qa.waitFor(box, "The composer", { timeout: 8000 });
  await qa.fill(box, `QA check: make a one-page PDF report of last week's orders, with a title, a short summary and a table, saved as ${NAME}.`, { label: "Message" });
  await qa.click(pg.getByRole("button", { name: "Send" }), "Send");
  await qa.waitFor(stop, "The agent starts", { timeout: 15000 });
});

await qa.step("The PDF opens in the side panel", async () => {
  await qa.waitFor(panel, `The side panel with ${NAME}`, { timeout: 85000 });
  await qa.check(`Header has Download ${NAME}`, async () => await panel.getByRole("button", { name: `Download ${NAME}`, exact: true }).isVisible());
  await qa.check("No 'Couldn't load the preview'", async () => !(await panel.getByText(/Couldn.t load the preview/).count()));
  const shown = panel.locator("iframe, embed, object, canvas").first();
  await qa.waitFor(shown, "The document in the panel", { timeout: 8000 });
  const b = await shown.boundingBox();
  qa.note(`the document's box: ${b ? `${Math.round(b.width)}x${Math.round(b.height)}` : "none"}`);
  await qa.check("The document fills the panel (not a sliver)", async () => !!b && b.width > 300 && b.height > 300);
  await qa.hold(2500); // the reel's stills show the rendered page
});
