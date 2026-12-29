// The extension with no speech server, used with real mouse input. Silent: volume is 0.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { copyExtension } from "./copy.js";

const extension = copyExtension(9); // nothing listens there: the browser's own voice reads
const long = "This is a longer sentence that takes a while to say aloud. ".repeat(8);
const server = createServer((_, res) => {
  // As strict as Gmail or claude.ai: no inline styles or scripts, Trusted Types on.
  res.setHeader("Content-Security-Policy", "default-src 'none'; require-trusted-types-for 'script'");
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(`<!doctype html><title>t</title><p id="short">Hello there. Bye.</p>
    <p id="long">${long}</p><textarea id="area" rows="3">Text in a box.</textarea>
    <p><input id="pw" type="password" value="hunter2"></p>`);
}).listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));

const context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), "dobby-")), {
  // BROWSER_PATH tests another browser, such as Brave.
  ...(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: "chromium" }),
  headless: true,
  args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
});
try {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  await worker.evaluate(() => {
    globalThis.log = [];
    const speak = chrome.tts.speak.bind(chrome.tts);
    chrome.tts.speak = (text, options, done) => {
      const { onEvent } = options;
      speak(text, { ...options, volume: 0, onEvent: (e) => {
        log.push({ type: e.type, text });
        onEvent(e);
      } }, done);
    };
  });
  const speaking = () => worker.evaluate(() => chrome.tts.isSpeaking());
  const events = (type) => worker.evaluate((t) => log.filter((e) => e.type === t).map((e) => e.text), type);
  const until = async (what, check, ms = 15000) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50)))
      if (await check()) return;
    throw new Error(`timed out: ${what}; log: ${JSON.stringify(await worker.evaluate(() => log))}`);
  };

  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const box = () => page.locator("dobby-reader").boundingBox({ timeout: 500 }).catch(() => null);
  const clickButton = async (fromRight) => { // Read, Pause or Resume; Stop is on the right
    await until("button shows", box);
    const b = await box();
    await page.mouse.click(fromRight ? b.x + b.width - 15 : b.x + 15, b.y + b.height / 2);
  };
  const highlight = async (id, options) => { // the last highlight's button goes first, so the next one is new
    await page.mouse.click(5, 5);
    await until("button hides", async () => !(await box()));
    await page.click(id, { clickCount: 3, ...options });
    await until("button shows", box);
  };
  const clickStop = () => clickButton(true);
  const pass = (name) => console.log("ok -", name);

  assert.equal(await box(), null);
  await page.click("#short", { clickCount: 3 });
  await until("button shows", box);
  if (process.argv[2]) await page.screenshot({ path: `${process.argv[2]}/read.png` });
  pass("highlighting shows the button, under a strict CSP");

  await clickButton();
  await until("both sentences end", async () => (await events("end")).length === 2);
  assert.deepEqual(await events("end"), ["Hello there.", "Bye."]);
  assert.equal(await page.evaluate(() => getSelection().toString().trim()), "Hello there. Bye.");
  pass("click reads every sentence in order and keeps the highlight");

  await highlight("#long");
  await clickButton();
  await until("speech starts", speaking);
  if (process.argv[2]) await page.screenshot({ path: `${process.argv[2]}/stop.png` });
  const readingBox = await box();
  await clickButton();
  await until("speech pauses", async () => !(await speaking()));
  await page.waitForTimeout(1000);
  assert.equal(await speaking(), false);
  assert.deepEqual(await box(), readingBox, "Stop stays put when Pause becomes Resume");
  if (process.argv[2]) await page.screenshot({ path: `${process.argv[2]}/paused.png` });
  const starts = (await events("start")).length;
  await clickButton();
  await until("speech resumes", async () => (await events("start")).length > starts);
  await clickStop();
  await until("speech stops", async () => !(await speaking()));
  pass("pauses, resumes and stops");

  await clickButton();
  await until("speech starts", speaking);
  await clickButton();
  await until("speech pauses", async () => !(await speaking()));
  await clickStop();
  await page.waitForTimeout(500);
  assert.equal(await speaking(), false);
  pass("Stop works while paused");

  await clickButton();
  await clickButton();
  await clickButton();
  await until("speech starts after quick clicks", speaking);
  await clickStop();
  await until("speech stops", async () => !(await speaking()));

  await page.setViewportSize({ width: 420, height: 300 });
  const fits = async () => { const b = await box(); return b && b.x + b.width <= 420; };
  await until("the button follows a smaller window", fits);
  await highlight("#long", { position: { x: 390, y: 8 } });
  await clickButton();
  await until("speech starts", speaking);
  const edge = await box();
  assert.ok(edge.x + edge.width <= 420, "Pause and Stop fit on the screen");
  await clickStop();
  await until("speech stops", async () => !(await speaking()));
  await page.setViewportSize({ width: 1280, height: 720 });
  await highlight("#long");
  pass("quick clicks and the edge of the screen are fine");

  await clickButton();
  await until("speech starts again", speaking);
  await page.reload();
  await until("speech stops on reload", async () => !(await speaking()));
  pass("leaving the page stops the voice");

  await highlight("#area");
  await clickButton();
  await until("text box is read", async () => (await events("end")).includes("Text in a box."));
  pass("reads text in a text box");

  await page.click("#short");
  await until("button hides", async () => !(await box()));
  await page.click("#pw", { clickCount: 3 });
  await page.waitForTimeout(300);
  assert.equal(await box(), null);
  pass("hides when nothing is highlighted, and never offers to read a password");

  // A new copy of the script takes over at the worst moment: right after the mouse button.
  await page.evaluate(() => document.addEventListener("mouseup", () => document.dispatchEvent(new Event("dobby-replaced"))));
  await page.click("#short", { clickCount: 3 });
  await page.waitForTimeout(300);
  assert.equal(await page.locator("dobby-reader").count(), 0);
  pass("a replaced copy leaves no button behind");
} finally {
  await context.close();
  server.close();
}
