// A reading longer than 30 s, when browsers close idle audio pages and service workers.
// With REAL=1 it uses the speech server that is running, on sample.txt, and reports gaps.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { copyExtension, silentWav } from "./copy.js";

const real = !!process.env.REAL;
const text = real
  ? readFileSync(new URL("../server/sample.txt", import.meta.url), "utf8").split("\n\n").slice(3, 5).join(" ")
  : Array.from({ length: 12 }, (_, i) => `Line ${i}.`).join(" ");
const server = createServer((req, res) => {
  if (req.url === "/health") return res.end("{}");
  if (req.url === "/speak") return res.setHeader("Content-Type", "audio/wav").end(silentWav(3));
  res.setHeader("Content-Type", "text/html").end(`<!doctype html><p id="t">${text}</p>`);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const { port } = server.address();

const extension = real
  ? copyExtension(47823, readFileSync(new URL("../extension/token.txt", import.meta.url), "utf8"))
  : copyExtension(port);
const player = join(extension, "player.js"); // report how long each clip kept the listener waiting
const source = readFileSync(player, "utf8");
const timed = source
  .replace("const url = URL.createObjectURL(await clips[i]);",
    "const t0 = performance.now(); const url = URL.createObjectURL(await clips[i]); const waited = performance.now() - t0;")
  .replace("index: i });\n      await", "index: i, waited });\n      await");
assert.ok(timed.includes("const waited") && timed.includes("index: i, waited"));
writeFileSync(player, timed);

const context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), "dobby-")), {
  ...(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: "chromium" }),
  headless: true,
  args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
});
try {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  await worker.evaluate(() => {
    globalThis.log = [];
    chrome.tts.speak = (said, options, done) => { // never aloud
      log.push({ type: "browser voice", at: Date.now() });
      done?.();
      options.onEvent({ type: "end" });
    };
    chrome.runtime.onConnect.addListener((p) => {
      if (p.name === "player") p.onMessage.addListener((m) => m.type !== "ping" && log.push({ ...m, at: Date.now() }));
    });
  });
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.click("#t", { clickCount: 3 });
  await page.waitForTimeout(300);
  const b = await page.locator("dobby-reader").boundingBox();
  const start = Date.now();
  await page.mouse.click(b.x + 15, b.y + b.height / 2);
  let log = [];
  while (Date.now() - start < 80000 && !log.some((m) => m.type !== "playing")) {
    await new Promise((r) => setTimeout(r, 250));
    log = await worker.evaluate(() => log);
  }
  const waits = log.filter((m) => m.type === "playing").map((m) => Math.round(m.waited));
  console.log(`${waits.length} sentences in ${((Date.now() - start) / 1000).toFixed(0)}s, first sound after ` +
    `${((log[0]?.at - start) / 1000).toFixed(1)}s, longest wait after that ${Math.max(...waits.slice(1))} ms`);
  assert.equal(log.at(-1)?.type, "ended", JSON.stringify(log.at(-1)));
  assert.ok(Date.now() - start > 32000, "long enough to prove something");
  assert.equal(await worker.evaluate(async () => {
    await new Promise((r) => setTimeout(r, 500));
    return chrome.offscreen.hasDocument();
  }), false, "the player page is closed afterwards");
  console.log("ok - a long reading stays in Chatterbox to the end, then cleans up");
} finally {
  await context.close();
  server.closeAllConnections();
  server.close();
}
