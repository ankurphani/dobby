// Installs the extension while a page is already open, as a person would, then again over
// itself (a reload). The button must work without refreshing the page. Never speaks.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { openBrowser, sleep } from "./pipe.js";

const extension = fileURLToPath(new URL("../extension", import.meta.url));
const server = createServer((_, res) => {
  res.setHeader("Content-Type", "text/html");
  res.end('<!doctype html><title>t</title><p id="text">Hello there. Bye.</p><p id="empty">&nbsp;</p>');
}).listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const url = `http://127.0.0.1:${server.address().port}/`;

const browser = openBrowser();
const timer = setTimeout(() => { console.error("timed out"); browser.close(); process.exit(1); }, 40000);

try {
  const { evaluate, click } = await browser.openPage(url);
  const buttons = () => evaluate(`[...document.querySelectorAll("dobby-reader")]
    .filter((e) => e.getBoundingClientRect().width > 0).length`);
  const highlight = async () => {
    await click("#empty", 1);
    await click("#text", 3);
    return buttons();
  };
  await sleep(500);
  assert.equal(await highlight(), 0, "no extension yet");
  for (const step of ["installing", "reloading"]) {
    await browser.send("Extensions.loadUnpacked", { path: extension });
    let shown = 0;
    for (let i = 0; i < 20 && !shown; i++) shown = await highlight();
    await sleep(500); // time for a second copy to appear, if one were going to
    shown = await highlight();
    assert.equal(shown, 1, `one button after ${step}, got ${shown}`);
    console.log(`ok - ${step} works in a tab that was already open, with one button`);
  }
} finally {
  clearTimeout(timer);
  browser.close();
  server.close();
}
