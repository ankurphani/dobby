// The extension with a fake speech server: queueing, Stop and the fallback voice.
// Uses a copy of the extension on another port, so a real server is never involved. Silent.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { copyExtension, silentWav } from "./copy.js";

let requests = [], seconds = 0.3, failOn = null, busy = 0, overlapped = false;
const speech = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  if (req.headers.authorization !== "Bearer test-token") return res.writeHead(401).end();
  requests.push(req.url === "/speak" ? JSON.parse(body).text : req.url);
  if (req.url === "/health") return res.end("{}");
  overlapped ||= busy++ > 0;
  await new Promise((r) => setTimeout(r, 50));
  busy--;
  if (failOn && body.includes(failOn)) return res.writeHead(500).end();
  res.setHeader("Content-Type", "audio/wav");
  res.end(silentWav(seconds));
});
const site = createServer((_, res) => {
  res.setHeader("Content-Security-Policy", "default-src 'none'");
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(`<!doctype html><title>t</title><p id="four">One. Two. Three. Four.</p>
    <p id="ten">${Array.from({ length: 10 }, (_, i) => `Line ${i}.`).join(" ")}</p>
    <p id="mixed">Hello. नमस्ते दुनिया। Bye.</p>`);
});
for (const s of [speech, site]) await new Promise((r) => s.listen(0, "127.0.0.1", r));

const extension = copyExtension(speech.address().port);

const context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), "dobby-")), {
  ...(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: "chromium" }),
  headless: true,
  args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
});
try {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  await worker.evaluate(() => {
    globalThis.said = []; // what the browser's own voice was asked to say
    globalThis.events = [];
    const speak = chrome.tts.speak.bind(chrome.tts);
    chrome.tts.speak = (text, options, done) => {
      said.push(text);
      const { onEvent } = options;
      speak(text, { ...options, volume: 0, onEvent: (e) => {
        events.push(`${e.type} ${text} ${Math.round(performance.now())}`);
        onEvent(e);
      } }, done);
    };
  });
  const said = () => worker.evaluate(() => said.splice(0));
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${site.address().port}/`);
  const width = async () => (await page.locator("dobby-reader").boundingBox({ timeout: 300 }).catch(() => null))?.width ?? 0;
  const until = async (what, check, ms = 12000) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 25)))
      if (await check()) return;
    throw new Error(`timed out: ${what}; requests: ${requests}; voice: ${await worker.evaluate(() => events.slice(-12).join(", "))}`);
  };
  const clickButton = async (fromRight) => { // Read, Pause or Resume; Stop is on the right
    const b = await page.locator("dobby-reader").boundingBox();
    await page.mouse.click(fromRight ? b.x + b.width - 15 : b.x + 15, b.y + b.height / 2);
  };
  let readWidth = 0;
  const highlight = async (id) => {
    await page.mouse.click(700, 5); // the last highlight's button goes first, so the next one is new
    await until("button hides", async () => !(await width()));
    await page.click(id, { clickCount: 3, position: { x: 10, y: 8 } });
    await until("button shows", width);
    readWidth = await width();
  };
  // "Read" and "Stop" have different widths, so the button's width shows its state.
  const finished = () => until("reading finishes", async () => Math.abs((await width()) - readWidth) < 0.01);
  const read = async (id) => {
    requests = [];
    await highlight(id);
    await clickButton();
    await until("reading starts", async () => Math.abs((await width()) - readWidth) >= 0.01);
  };
  const pass = (name) => console.log("ok -", name);

  await highlight("#four");
  await page.waitForTimeout(500);
  assert.deepEqual(requests, []);
  pass("highlighting alone never contacts the server");

  const start = Date.now();
  await read("#four");
  await finished();
  assert.deepEqual(requests, ["/health", "One.", "Two.", "Three.", "Four."]);
  assert.ok(Date.now() - start > 1200, "all four clips are played, not skipped");
  assert.equal(overlapped, false);
  assert.deepEqual(await said(), []);
  pass("reads every sentence in order through Chatterbox, one request at a time");

  seconds = 3;
  await read("#ten");
  await page.waitForTimeout(1500);
  assert.equal(requests.length, 5, "health, the sentence playing and three ahead");
  await clickButton(true);
  await page.waitForTimeout(3500);
  assert.equal(requests.length, 5);
  assert.deepEqual(await said(), []);
  pass("works a little ahead, and Stop ends it all");

  seconds = 1.5;
  for (const wait of [0, 2300]) { // while it is still starting, then midway through "Two."
    const begun = Date.now();
    await read("#four");
    await page.waitForTimeout(wait);
    await clickButton();
    await page.waitForTimeout(3000);
    await clickButton();
    await finished();
    const took = Date.now() - begun;
    assert.ok(took > 9000 && took < 11500, `6 s of speech and a 3 s pause took ${took} ms`);
    assert.deepEqual(requests, ["/health", "One.", "Two.", "Three.", "Four."]);
    assert.deepEqual(await said(), []);
  }
  pass("Pause holds the voice, and Resume goes on from the same spot");

  await read("#four");
  await page.waitForTimeout(700);
  await clickButton();
  await clickButton(true);
  await finished();
  seconds = 0.3;
  await read("#four");
  await finished();
  assert.deepEqual(await said(), []);
  pass("a new reading isn't paused after stopping a paused one");

  failOn = "Three";
  await read("#four");
  await finished();
  assert.deepEqual(await said(), ["Three.", "Four."]);
  assert.ok(!requests.includes("Four."));
  failOn = null;
  pass("if the server breaks midway, the browser's voice carries on from the same sentence");

  await read("#mixed");
  await finished();
  assert.deepEqual(requests, ["/health", "Hello.", "Bye."]);
  assert.deepEqual(await said(), ["नमस्ते दुनिया।"]);
  pass("Hindi goes to the browser's voice, English around it to Chatterbox");

  speech.closeAllConnections();
  await new Promise((r) => speech.close(r));
  await read("#four");
  await until("the button says it is the basic voice", async () => (await width()) > readWidth + 260);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/basic.png`, clip: { x: 0, y: 0, width: 500, height: 150 } });
  await finished();
  assert.deepEqual(await said(), ["One.", "Two.", "Three.", "Four."]);
  pass("with the server off, the browser's voice reads it all and the button says so");
} finally {
  await context.close();
  speech.close();
  site.close();
}
