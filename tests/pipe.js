// A browser driven over its debugging pipe (file descriptors 3 and 4): the only automated way
// to install an extension into a running browser. Unlike Playwright, it leaves the extension's
// service worker alone, so the browser can put the worker to sleep as it would for a person.
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function openBrowser() {
  const browser = spawn(process.env.BROWSER_PATH ?? chromium.executablePath(), [
    "--headless=new", "--remote-debugging-pipe", "--enable-unsafe-extension-debugging",
    "--no-first-run", "--no-default-browser-check", "--use-mock-keychain", "--window-size=1000,700",
    `--user-data-dir=${mkdtempSync(join(tmpdir(), "dobby-"))}`, "about:blank",
  ], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  const pending = new Map();
  let nextId = 0, buffer = "";
  browser.stdio[4].setEncoding("utf8").on("data", (data) => {
    const parts = (buffer + data).split("\0");
    buffer = parts.pop();
    for (const part of parts) {
      const { id, result, error } = JSON.parse(part);
      pending.get(id)?.(error ? Promise.reject(new Error(error.message)) : result);
      pending.delete(id);
    }
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve) => {
    pending.set(++nextId, resolve);
    browser.stdio[3].write(JSON.stringify({ id: nextId, method, params, sessionId }) + "\0");
  });

  async function openPage(url) {
    const { targetId } = await send("Target.createTarget", { url });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    const evaluate = async (expression) =>
      (await send("Runtime.evaluate", { expression, returnByValue: true }, sessionId)).result.value;
    while (!(await evaluate("document.readyState === 'complete' && location.href !== 'about:blank'"))) await sleep(50);
    const clickAt = async (x, y, count = 1) => {
      for (let clickCount = 1; clickCount <= count; clickCount++)
        for (const type of ["mousePressed", "mouseReleased"])
          await send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount }, sessionId);
      await sleep(150);
    };
    const click = async (selector, count) => {
      const { x, y } = await evaluate(`(() => { const r = document.querySelector("${selector}").getBoundingClientRect();
        return { x: r.left + 20, y: r.top + r.height / 2 }; })()`);
      await clickAt(x, y, count);
    };
    return { evaluate, click, clickAt };
  }
  return { send, openPage, close: () => browser.kill() };
}
