// Pausing for longer than 30 s, when browsers end idle extensions, in both voices. Silent.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { copyExtension, silentWav } from "./copy.js";
import { openBrowser, sleep } from "./pipe.js";

const PAUSE = 40000;

async function longPause(chatterbox) {
  const requests = [];
  const server = createServer(async (req, res) => {
    if (req.url === "/speak") {
      let body = "";
      for await (const chunk of req) body += chunk;
      requests.push(JSON.parse(body).text);
      return res.setHeader("Content-Type", "audio/wav").end(silentWav(1));
    }
    if (req.url === "/health") return res.writeHead(chatterbox ? 200 : 503).end("{}");
    res.setHeader("Content-Type", "text/html");
    res.end('<!doctype html><title>t</title><p id="text">First one. Second one. Third one. Fourth one. Fifth one. Sixth one.</p>');
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const extension = copyExtension(port);
  const file = join(extension, "background.js");
  let source = readFileSync(file, "utf8").replace("const options = {", "const options = { volume: 0,");
  assert.ok(source.includes("volume: 0"));
  if (process.env.NO_KEEPALIVE) source = source.replace("chrome.runtime.getPlatformInfo()", "0"); // must fail
  writeFileSync(file, source);

  const browser = openBrowser();
  try {
    await browser.send("Extensions.loadUnpacked", { path: extension });
    const page = await browser.openPage(`http://127.0.0.1:${port}/`);
    const box = () => page.evaluate(`(() => { const r = document.querySelector("dobby-reader")?.getBoundingClientRect();
      return r?.width ? { x: r.x, y: r.y, width: r.width, height: r.height } : null; })()`);
    let b = null;
    for (let i = 0; i < 20 && !b; i++) {
      await sleep(300);
      await page.click("#text", 3);
      b = await box();
    }
    assert.ok(b, "the button shows");
    const readWidth = b.width;
    const first = () => page.clickAt(b.x + 15, b.y + b.height / 2);
    const reading = async () => (await box())?.width > readWidth + 20;
    await first(); // Read
    await sleep(1500);
    assert.ok(await reading(), "reading");
    await first(); // Pause
    await sleep(PAUSE);
    assert.ok(await reading(), "still paused, not ended");
    await first(); // Resume
    const resumed = Date.now();
    await sleep(1000);
    assert.ok(await reading(), "reading again");
    while ((await reading()) && Date.now() - resumed < 20000) await sleep(100);
    const rest = Date.now() - resumed;
    assert.ok(rest > 2500 && rest < 15000, `the rest took ${rest} ms`);
    if (chatterbox) assert.equal(requests.length, 6, `each sentence is made once: ${requests}`);
    console.log(`ok - ${chatterbox ? "Chatterbox" : "the browser's voice"} goes on after a ${PAUSE / 1000} s pause (${rest} ms left)`);
  } finally {
    browser.close();
    server.closeAllConnections();
    server.close();
  }
}

const results = await Promise.allSettled([longPause(true), longPause(false)]);
for (const { reason } of results) if (reason) console.error(reason.message);
process.exit(results.some((r) => r.reason) ? 1 : 0);
