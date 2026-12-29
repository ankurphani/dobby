// The settings page: what it saves, and that readings follow it. Silent.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { copyExtension, silentWav } from "./copy.js";

const speedsIn = (file) => JSON.parse(readFileSync(new URL(`../extension/${file}`, import.meta.url), "utf8")
  .match(/SPEEDS = (\[.*?\])/)[1]).sort();
assert.deepEqual(speedsIn("settings.js"), speedsIn("content.js"));

let requests = [];
const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  if (req.url === "/health" || req.url === "/speak") requests.push(req.url === "/speak" ? JSON.parse(body).text : req.url);
  if (req.url === "/health") return res.end("{}");
  if (req.url === "/speak") return res.setHeader("Content-Type", "audio/wav").end(silentWav(1));
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end('<!doctype html><title>t</title><p id="text">Hello there. नमस्ते दुनिया। Bye now.</p>');
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const extension = copyExtension(server.address().port);
const profile = mkdtempSync(join(tmpdir(), "dobby-"));
const context = await chromium.launchPersistentContext(profile, {
  ...(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: "chromium" }),
  headless: true,
  viewport: { width: 800, height: 760 },
  args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
});
try {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  await worker.evaluate(() => {
    globalThis.said = [];
    const speak = chrome.tts.speak.bind(chrome.tts);
    chrome.tts.speak = (text, options, done) => {
      said.push({ text, voice: options.voiceName, lang: options.lang, rate: options.rate });
      speak(text, { ...options, volume: 0 }, done);
    };
  });
  const said = async () => JSON.parse(await worker.evaluate(() => JSON.stringify(said.splice(0)))); // drops what isn't set
  const stored = () => worker.evaluate(() => chrome.storage.local.get());
  const until = async (what, check, ms = 12000) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 25)))
      if (await check()) return;
    throw new Error(`timed out: ${what}; requests: ${requests}; stored: ${JSON.stringify(await stored())}`);
  };
  const pass = (name) => console.log("ok -", name);

  await worker.evaluate(() => chrome.action.onClicked.dispatch({}));
  const isSettings = (p) => p.url().endsWith("/settings.html");
  await until("the settings open", () => context.pages().some(isSettings)); // maybe in the empty first tab
  const settings = context.pages().find(isSettings);
  const problems = [];
  settings.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  settings.on("pageerror", (e) => problems.push(e.message));
  await settings.reload();
  const tryIt = settings.locator("#try"), status = settings.locator("#status");
  await settings.waitForFunction(() => /reads the highlighted text/.test(document.getElementById("shortcut").textContent));
  assert.equal(await settings.locator("[name=engine]:checked").inputValue(), "chatterbox");
  assert.equal(await settings.locator("#speed").inputValue(), "1");
  assert.deepEqual(requests, [], "opening the settings never contacts the server");
  if (process.env.SHOTS) await settings.screenshot({ path: `${process.env.SHOTS}/settings.png` });
  pass("the toolbar icon opens the settings, which show the defaults");

  await tryIt.click();
  await until("the sample is read", () => requests.length >= 3);
  assert.equal(requests[2], "The meeting is on 28 December 2026 at 9 30, and it costs 20 dollars.");
  await until("the sample ends", async () => (await tryIt.textContent()) === "Hear it");
  assert.equal(await status.textContent(), "");
  await tryIt.click();
  await tryIt.click();
  assert.equal(await tryIt.textContent(), "Hear it");
  assert.deepEqual(await said(), []);
  pass("Hear it plays the sample in Chatterbox, and stops");

  const voices = await settings.locator("#voice option").evaluateAll((all) => all.map((o) => o.value));
  const english = await worker.evaluate(async () => (await chrome.tts.getVoices()).filter((v) => v.lang?.startsWith("en")).at(-1).voiceName);
  assert.ok(voices.includes(english), `${voices.length} voices`);
  await settings.locator("[value=browser]").check();
  await settings.locator("#voice").selectOption(english);
  await settings.locator("#speed").selectOption("1.5");
  await until("saved", async () => (await stored()).speed === 1.5);
  assert.deepEqual(await stored(), { engine: "browser", voice: english, speed: 1.5 });

  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const box = () => page.locator("dobby-reader").boundingBox({ timeout: 300 }).catch(() => null);
  const read = async () => {
    await page.mouse.click(700, 300);
    await until("button hides", async () => !(await box()));
    await page.click("#text", { clickCount: 3 });
    await until("button shows", box);
    requests = [];
    const b = await box();
    await page.mouse.click(b.x + 15, b.y + b.height / 2);
    await until("reading", async () => (await box())?.width > 200);
  };
  const ended = () => until("reading ends", async () => ((await box())?.width ?? 0) < 200);
  await read();
  const width = (await box()).width;
  await ended();
  assert.deepEqual(await said(), [
    { text: "Hello there.", voice: english, rate: 1.5 },
    { text: "नमस्ते दुनिया।", lang: "hi-IN", rate: 1.5 },
    { text: "Bye now.", voice: english, rate: 1.5 },
  ]);
  assert.deepEqual(requests, [], "the server isn't contacted when the browser's voice is chosen");
  assert.ok(width < 330, `the button doesn't call a chosen voice basic (${width})`);
  pass("readings use the chosen browser voice and speed; Hindi keeps its own voice");

  await worker.evaluate(() => chrome.storage.local.set({ voice: "Removed voice" }));
  await read();
  await ended();
  assert.deepEqual((await said()).map((s) => s.voice), [undefined, undefined, undefined]);
  await settings.reload();
  await settings.waitForFunction(() => document.getElementById("shortcut").textContent);
  assert.equal(await settings.locator("#voice").inputValue(), "");
  assert.equal(await settings.locator("[name=engine]:checked").inputValue(), "browser");
  pass("a voice that was removed falls back to Automatic, and the rest is remembered");

  await read();
  await settings.locator("#speed").selectOption("0.75");
  await until("the reading slows down", async () => (await said()).some((s) => s.rate === 0.75));
  await ended();
  pass("a new speed applies to the reading in progress");

  await settings.locator("[value=chatterbox]").check();
  await until("saved", async () => (await stored()).engine === "chatterbox");
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  await tryIt.click();
  await until("it says the server is off", async () => /isn't running/.test(await status.textContent()));
  await tryIt.click();
  pass("with the server off, the settings say so");

  const serverText = settings.locator("#server"), serverButton = settings.locator("#server-button");
  const shows = (text) => until(`the server section says ${text}`, async () => text.test(await serverText.textContent()));
  await shows(/install command again/);
  assert.equal(await serverButton.isVisible(), false);
  // A stand-in for server/control.sh that keeps its state in a file.
  const state = join(profile, "state"), host = join(profile, "control");
  writeFileSync(state, "on");
  writeFileSync(host, `#!${process.execPath}
    const fs = require("node:fs"), state = ${JSON.stringify(state)};
    const size = Buffer.alloc(4);
    fs.readSync(0, size);
    const message = Buffer.alloc(size.readUInt32LE());
    fs.readSync(0, message);
    const { command } = JSON.parse(message);
    if (command !== "status") fs.writeFileSync(state, command === "stop" ? "off" : "starting");
    const body = Buffer.from(JSON.stringify({ state: fs.readFileSync(state, "utf8") })), head = Buffer.alloc(4);
    head.writeUInt32LE(body.length);
    process.stdout.write(Buffer.concat([head, body]));`, { mode: 0o755 });
  mkdirSync(join(profile, "NativeMessagingHosts"), { recursive: true });
  writeFileSync(join(profile, "NativeMessagingHosts", "local.dobby.server.json"), JSON.stringify({
    name: "local.dobby.server", description: "test", path: host, type: "stdio",
    allowed_origins: [new URL("/", worker.url()).href],
  }));
  await shows(/^Running\. /);
  if (process.env.SHOTS) await settings.screenshot({ path: `${process.env.SHOTS}/server.png`, fullPage: true });
  await serverButton.click();
  await shows(/^Stopped/);
  assert.equal(await serverButton.textContent(), "Start");
  await serverButton.click();
  await shows(/usually takes/);
  writeFileSync(state, "on");
  await shows(/^Running\. /);
  writeFileSync(state, "other");
  await shows(/not started by/);
  assert.equal(await serverButton.isVisible(), false);
  assert.deepEqual(problems, []);
  pass("the speech server can be stopped and started, and the page follows its state");
} finally {
  await context.close();
  server.closeAllConnections();
  server.close();
}
