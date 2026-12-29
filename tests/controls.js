// Skip, speed, the right-click menu, the shortcut and text cleanup, with a fake speech server.
// Playwright can't press browser shortcuts or open the right-click menu, so those two events
// are sent to the extension directly. Silent.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { copyExtension, silentWav } from "./copy.js";

let requests = [], seconds = 2;
const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  if (req.url === "/health") return res.end("{}");
  if (req.url === "/speak") {
    requests.push(JSON.parse(body).text);
    return res.setHeader("Content-Type", "audio/wav").end(silentWav(seconds));
  }
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  if (req.url === "/frame") return res.end('<!doctype html><p id="in">Inside.</p>');
  res.end(`<!doctype html><title>t</title><p id="six">One. Two. Three. Four. Five. Six.</p>
    <p id="mixed">Hello. नमस्ते दुनिया। Bye.</p>
    <div id="article"><p>Due 28.12.2026 🎉 at 9:05.</p><pre><code>let a = 1;
let b = 2;</code></pre><p>It costs ₹1,500.</p></div><iframe src="/frame" width="300" height="80"></iframe>`);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}/`;
const extension = copyExtension(server.address().port);
const context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), "dobby-")), {
  ...(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: "chromium" }),
  headless: true,
  args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
});
try {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  await worker.evaluate(() => {
    globalThis.log = []; // "playing 2", "ended 0", "say नमस्ते 1.5"
    chrome.runtime.onConnect.addListener((p) => {
      if (p.name === "player") p.onMessage.addListener((m) => m.type !== "ping" && log.push(`${m.type} ${m.index ?? ""}`.trim()));
    });
    const speak = chrome.tts.speak.bind(chrome.tts);
    chrome.tts.speak = (text, options, done) => {
      log.push(`say ${text} ${options.rate}`);
      speak(text, { ...options, volume: 0 }, done);
    };
  });
  const log = () => worker.evaluate(() => log);
  const until = async (what, check, ms = 10000) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 25)))
      if (await check()) return;
    throw new Error(`timed out: ${what}; log: ${await log()}; requests: ${requests}`);
  };
  const logged = (...lines) => until(lines.join(", "), async () => (await log()).join() === lines.join());
  const page = await context.newPage();
  await page.goto(url);
  const box = (p = page) => p.locator("dobby-reader").boundingBox({ timeout: 300 }).catch(() => null);
  const reading = async (p) => ((await box(p))?.width ?? 0) > 200;
  const press = async (name) => {
    const b = await box();
    const x = { main: 15, back: 113, next: 147, speed: 191, stop: b.width - 15 }[name];
    await page.mouse.click(b.x + x, b.y + b.height / 2);
  };
  const highlight = async (id) => {
    await page.mouse.click(700, 5);
    await until("button hides", async () => !(await box()));
    await page.click(id, { clickCount: 3, position: { x: 10, y: 8 } });
    await until("button shows", box);
    requests = [];
    await worker.evaluate(() => void (log.length = 0));
  };
  const stopped = () => until("reading ends", async () => !(await reading()));
  const pass = (name) => console.log("ok -", name);

  await highlight("#six");
  await press("main");
  await logged("playing 0");
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/controls.png`, clip: { x: 0, y: 0, width: 500, height: 100 } });
  await press("next");
  await logged("playing 0", "playing 1");
  await press("back");
  await press("back"); // already at the first: starts it again
  await logged("playing 0", "playing 1", "playing 0", "playing 0");
  await press("next");
  await press("next");
  await press("next");
  await until("fourth sentence", async () => (await log()).at(-1) === "playing 3");
  assert.equal(new Set(requests).size, requests.length, `made only once: ${requests}`);
  pass("Next and Back move by a sentence, without making speech twice");

  await press("main"); // Pause
  await press("next");
  const before = await log();
  assert.equal(before.at(-1), "playing 4");
  await page.waitForTimeout(2500);
  assert.deepEqual(await log(), before, "skipping while paused stays paused");
  await press("main"); // Resume
  await until("the rest is read", async () => (await log()).slice(-2).join() === "playing 5,ended");
  await stopped();
  pass("skipping while paused stays paused, and Resume starts from there");

  await highlight("#six");
  await press("main");
  await logged("playing 0");
  await press("main");
  for (let i = 0; i < 6; i++) await press("next");
  await stopped();
  pass("Next on the last sentence ends the reading, even while paused");

  await highlight("#mixed");
  await press("main");
  await logged("playing 0");
  await press("next");
  await logged("playing 0", "say नमस्ते दुनिया। 1");
  await press("back");
  await logged("playing 0", "say नमस्ते दुनिया। 1", "playing 0");
  await press("stop");
  await stopped();
  pass("skipping works between the two voices");

  await highlight("#six");
  await press("main");
  await logged("playing 0");
  await press("speed");
  await press("speed");
  const start = Date.now();
  await until("the end", async () => (await log()).at(-1) === "ended", 15000);
  const took = Date.now() - start;
  assert.ok(took > 7000 && took < 9000, `12 s of speech at 1.5x took ${took} ms`);
  assert.deepEqual(await worker.evaluate(() => chrome.storage.local.get("speed")), { speed: 1.5 });
  await stopped();
  await page.reload();
  await page.waitForTimeout(500);
  seconds = 0.2;
  await highlight("#mixed");
  await press("main");
  await until("Hindi at the same speed", async () => (await log()).includes("say नमस्ते दुनिया। 1.5"));
  await stopped();
  pass("speed changes at once, applies to both voices and is remembered");
  await worker.evaluate(() => chrome.storage.local.set({ speed: 1 }));

  await page.evaluate(() => {
    const s = getSelection();
    s.selectAllChildren(document.getElementById("article"));
  });
  requests = [];
  const menu = (frame) => worker.evaluate(async (inFrame) => {
    const [tab] = await chrome.tabs.query({ active: true });
    let frameId = 0;
    if (inFrame) {
      const results = await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: () => location.pathname });
      frameId = results.find((r) => r.result === "/frame").frameId;
    }
    chrome.contextMenus.onClicked.dispatch({ menuItemId: "read", frameId }, tab);
  }, frame);
  await menu(false);
  await until("reading by right-click", () => reading());
  await stopped();
  assert.deepEqual(requests, ["Due 28 December 2026 at 9 oh 5.", "Code left out.", "It costs 1,500 rupees."]);
  pass("right-click reads aloud, with dates and money cleaned up and code left out");

  await page.evaluate(() => {
    const s = getSelection();
    s.selectAllChildren(document.querySelector("pre"));
  });
  requests = [];
  await menu(false);
  await until("code is read when it is all that's highlighted", () => requests.length > 0);
  assert.match(requests.join(" "), /let a = 1/);
  await stopped();

  const shortcut = () => worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    chrome.commands.onCommand.dispatch("read", tab);
  });
  seconds = 2;
  await highlight("#six");
  await shortcut();
  await logged("playing 0");
  await shortcut(); // pauses
  await page.waitForTimeout(2500);
  assert.deepEqual(await log(), ["playing 0"]);
  const other = await context.newPage();
  await other.goto(url);
  await shortcut(); // resumes, from another tab
  await until("goes on", async () => (await log()).includes("playing 1"));
  await other.close();
  await press("stop");
  await stopped();
  pass("the shortcut reads, pauses and resumes, also from another tab");

  await page.bringToFront();
  const frame = page.frame({ url: /frame/ });
  await frame.click("#in", { clickCount: 3 });
  requests = [];
  await shortcut();
  await until("the frame's text", () => requests.length > 0);
  assert.deepEqual(requests, ["Inside."]);
  await frame.waitForTimeout(300);
  const bound = await worker.evaluate(() => chrome.commands.getAll());
  console.log(`   shortcut: ${bound.find((c) => c.name === "read").shortcut || "(none)"}`);
  pass("inside a frame, only that frame's text is read");
} finally {
  await context.close();
  server.closeAllConnections();
  server.close();
}
