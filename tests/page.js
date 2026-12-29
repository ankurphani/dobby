// The Text to MP3 page: paste, make, download, cancel, errors. Silent.
// REAL=1 also needs the running speech server, and saves its MP3 to the path in OUT.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";

const real = !!process.env.REAL;
const root = new URL("..", import.meta.url).pathname;
const server = spawn(`${root}.venv/bin/python`, [`${root}tests/page_server.py`], { stdio: ["ignore", "pipe", "inherit"] });
let browser;
try {
  const port = Number(await Promise.race([
    once(server.stdout, "data"),
    once(server, "exit").then(() => { throw new Error("the test server stopped"); }),
  ]));
  browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH, args: ["--mute-audio"] });
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  const problems = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(e.message));
  await page.goto(`http://127.0.0.1:${port}/`);
  const status = page.locator("#status"), make = page.locator("#make"), text = page.locator("#text");
  const shot = (name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
  const make_ = async (value) => {
    await text.fill(value);
    await make.click();
    await page.locator("#download").waitFor({ timeout: 60_000 });
    const duration = await page.waitForFunction(() => {
      const d = document.getElementById("player").duration;
      return d > 0 && d;
    });
    const [download] = await Promise.all([page.waitForEvent("download"), page.click("#download")]);
    return { duration: await duration.jsonValue(), name: download.suggestedFilename(), path: await download.path(), download };
  };

  assert(await make.isDisabled(), "nothing to make yet");
  if (real) {
    const started = Date.now();
    const value = readFileSync(`${root}server/sample.txt`, "utf8").split(/\s+/).slice(0, 110).join(" ");
    const { duration, name, download } = await make_(value);
    if (process.env.OUT) await download.saveAs(process.env.OUT);
    console.log(`${name}: ${duration.toFixed(1)} s of audio, made in ${((Date.now() - started) / 1000).toFixed(1)} s`);
    await shot("real");
  } else {
    await shot("empty");
    // 3 beeps + 0.15 s between sentences + 0.5 s between paragraphs
    const { duration, name, path } = await make_("Hello there, Dr. Rao. How are you?\n\nFine.");
    assert(Math.abs(duration - 3.65) < 0.15, `duration ${duration}`);
    assert.equal(name, "Hello there Dr Rao.mp3");
    assert(readFileSync(path).length > 5000);
    await shot("ready");

    await text.fill("Changed.");
    assert(await page.locator("#result").isHidden(), "an old MP3 stays on screen after an edit");

    await text.fill("नमस्ते दुनिया। Hello.");
    await text.fill("Hello.\nनमस्ते दुनिया।");
    assert.match(await status.textContent(), /1 sentence not in the Latin alphabet will be left out/);
    await text.fill("नमस्ते दुनिया।");
    assert(await make.isDisabled());

    await text.fill("word ".repeat(12_001));
    assert.match(await status.textContent(), /12,001 words/);
    assert(await make.isDisabled());

    await text.fill("One more. ".repeat(100));
    await make.click();
    await page.waitForFunction(() => document.getElementById("progress").value >= 3);
    assert(!(await text.isEditable()));
    await shot("making");
    await page.click("#cancel");
    await page.waitForFunction(() => document.getElementById("status").textContent === "Cancelled.");
    assert(await text.isEditable());
    assert.deepEqual(problems, []);

    await text.fill("Fine. This goes boom.");
    await make.click();
    await page.waitForFunction(() => /speech failed/.test(document.getElementById("status").textContent));
    await make_("It works again.");

    server.kill();
    await once(server, "exit");
    await make.click();
    await page.waitForFunction(() => /Can't reach the speech server/.test(document.getElementById("status").textContent));
    console.log("page: all checks passed");
  }
} finally {
  await browser?.close();
  server.kill();
}
