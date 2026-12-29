import { cleanText } from "./clean.js";
import { isLatin, splitSentences } from "./sentences.js";

const SERVER = "http://127.0.0.1:47823"; // server/server.py

// The browser only adds content.js to pages opened from now on. Add it to the tabs that are
// already open too, so the button works without refreshing them.
chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason !== "install" && reason !== "update") return;
  const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
  for (const tab of tabs) {
    chrome.scripting
      .executeScript({ target: { tabId: tab.id, allFrames: true }, files: ["content.js"] })
      .catch(() => {}); // pages the browser protects, such as its extension store
  }
  await chrome.contextMenus.removeAll();
  chrome.contextMenus.create({
    id: "read", title: "Read aloud", contexts: ["selection"], documentUrlPatterns: ["http://*/*", "https://*/*"],
  });
});

chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());

chrome.contextMenus.onClicked.addListener(({ frameId }, tab) => {
  chrome.tabs.sendMessage(tab.id, { type: "read" }, { frameId }).catch(() => {}); // not on this page
});

// The shortcut pauses and resumes what is being read, in any tab. Otherwise it reads the
// highlighted text; every frame of the page hears this, and the one in use answers.
chrome.commands.onCommand.addListener((command, tab) => {
  if (command !== "read") return;
  if (current) current.postMessage({ type: "toggle" });
  else if (tab?.id) chrome.tabs.sendMessage(tab.id, { type: "read-if-focused" }).catch(() => {});
});

// One reading at a time, across all tabs. Each reading owns the port its page opened:
// the page closing the port (Stop, navigation, closed tab) stops the voice.
let current = null;
let pause = null; // { over, end, awake } while the current reading is paused
let sentences = []; // of the current reading
let index = 0; // the one being said
let speed = 1;
let voice = null; // the browser voice chosen in the settings, if it is still there
let cuts = 0; // how often a sentence in the browser's voice was cut off, to be said again

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === "player") return playerConnected(port);
  if (port.name !== "read") return;
  port.onMessage.addListener((message) => {
    if (message.type === "read") read(port, message.text, message.speed);
    else if (current !== port) return;
    else if (message.type === "pause") pauseReading();
    else if (message.type === "resume") resumeReading();
    else if (message.type === "skip") skip(message.by);
    else if (message.type === "speed") changeSpeed(message.speed);
  });
  port.onDisconnect.addListener(() => {
    if (current !== port) return;
    current = null;
    silence();
  });
});

async function read(port, text, newSpeed) {
  const previous = current;
  current = port;
  silence();
  if (previous && previous !== port) previous.disconnect();
  speed = newSpeed;
  index = 0;
  sentences = splitSentences(cleanText(text));

  const settings = await chrome.storage.local.get({ engine: "chatterbox", voice: "" });
  const chosen = settings.voice && (await chrome.tts.getVoices()).find((v) => v.voiceName === settings.voice);
  if (current !== port) return;
  voice = chosen || null;
  const token = settings.engine === "chatterbox" ? await chatterboxToken() : null;
  let chatterbox = token !== null;
  let told = settings.engine !== "chatterbox"; // only worth saying if they wanted Chatterbox

  while (current === port && index < sentences.length) {
    if (chatterbox && isLatin(sentences[index])) {
      chatterbox = await play(port, token); // false: it broke, so the browser's voice carries on
    } else {
      if (!chatterbox && !told) port.postMessage({ type: "basic-voice" });
      told ||= !chatterbox;
      await pause?.over;
      if (current !== port) return;
      if (index >= sentences.length || (chatterbox && isLatin(sentences[index]))) continue; // skipped
      const before = cuts;
      await say(sentences[index]);
      if (cuts === before) index++;
    }
  }
  if (current !== port) return; // stopped, or replaced by another reading
  current = null;
  silence();
  port.disconnect();
}

function skip(by) {
  index = Math.max(0, index + by);
  if (playing && index >= playing.from && index < playing.to) {
    return player?.postMessage({ type: "go", id: playing.id, index: index - playing.from });
  }
  if (index >= sentences.length) endPause(); // past the end: the reading is over
  cut();
  player?.postMessage({ type: "halt" });
  playing?.resolve(true);
  playing = null;
}

function changeSpeed(newSpeed) {
  speed = newSpeed;
  player?.postMessage({ type: "speed", speed });
  cut(); // the browser's voice can't change speed midway, so it says the sentence again
}

// Ends the sentence that the browser's voice is saying, without moving on to the next one.
function cut() {
  cuts++;
  hush();
}

// Chatterbox's audio stops and goes on from the same spot. Not every browser voice can do
// that, so those stop, and start the sentence again.
function pauseReading() {
  if (pause) return;
  pause = {};
  pause.over = new Promise((resolve) => (pause.end = resolve));
  // The browser ends a worker that does nothing for 30 s, and the reading with it.
  pause.awake = setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
  player?.postMessage({ type: "pause" });
  cut();
}

function resumeReading() {
  if (!pause) return;
  endPause();
  player?.postMessage({ type: "resume" });
}

function endPause() {
  clearInterval(pause?.awake);
  pause?.end();
  pause = null;
}

function silence() {
  endPause(); // lets a paused reading see that it is over
  hush();
  closePlayer();
  playing?.resolve(true);
  playing = null;
}

// ---------- Chatterbox, through the local server ----------

let player = null; // the port to player.html, while that page is open
let turn = Promise.resolve();
let connected = null;
let playing = null; // { id, from, to, resolve }: the run of sentences the player has
let lastId = 0;

// The token if the server is running and accepts it, else null.
async function chatterboxToken() {
  try {
    // Written by the server. Web pages can't read an extension's files.
    const token = (await (await fetch(chrome.runtime.getURL("token.txt"))).text()).trim();
    const { ok } = await fetch(`${SERVER}/health`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(2000),
    });
    return ok ? token : null;
  } catch {
    return null;
  }
}

// Plays the whole run of Latin-script sentences around the current one, so skipping back and
// forth stays within it. Keeps index up to date. Resolves to false if Chatterbox broke.
async function play(port, token) {
  try {
    await openPlayer();
  } catch (error) {
    console.warn("Dobby: could not open the player:", error);
    return false;
  }
  // Stopped or skipped in the meantime:
  if (current !== port || index >= sentences.length || !isLatin(sentences[index])) return true;
  let from = index, to = index;
  while (from > 0 && isLatin(sentences[from - 1])) from--;
  while (to < sentences.length && isLatin(sentences[to])) to++;
  return new Promise((resolve) => {
    playing = { id: ++lastId, from, to, resolve };
    player.postMessage({
      type: "play", id: lastId, sentences: sentences.slice(from, to), index: index - from,
      server: SERVER, token, paused: !!pause, speed,
    });
  });
}

function openPlayer() {
  return inOrder(async () => {
    if (player) return;
    await chrome.offscreen.closeDocument().catch(() => {}); // one left by a previous worker
    const ready = new Promise((resolve) => (connected = resolve));
    await chrome.offscreen.createDocument({
      url: "player.html",
      // With AUDIO_PLAYBACK alone, the browser closes the page after 30 s without sound.
      reasons: ["AUDIO_PLAYBACK", "BLOBS"],
      justification: "Plays the highlighted text, received as audio blobs",
    });
    await ready;
  });
}

// Closing the page also stops its audio and its requests.
function closePlayer() {
  inOrder(async () => {
    await chrome.offscreen.closeDocument().catch(() => {}); // it wasn't open
    player = null;
  });
}

// Only one player page can exist, so opening and closing take turns.
function inOrder(step) {
  return (turn = turn.then(step, step));
}

function playerConnected(port) {
  player = port;
  connected?.();
  port.onMessage.addListener(({ type, id, index: at }) => {
    if (playing?.id !== id) return;
    const { from, to, resolve } = playing;
    if (type === "playing" || type === "failed") index = from + at;
    if (type === "ended") index = to;
    if (type === "failed" || type === "ended") {
      playing = null;
      resolve(type === "ended");
    }
  });
  port.onDisconnect.addListener(() => {
    if (player !== port) return;
    player = null;
    playing?.resolve(false);
    playing = null;
  });
}

// ---------- the browser's own voice ----------

let saying = null; // ends the wait for the sentence being said

function hush() {
  chrome.tts.stop();
  saying?.();
}

function say(sentence) {
  return new Promise((resolve) => {
    saying = resolve;
    const options = {
      rate: speed,
      onEvent: ({ type, errorMessage }) => {
        if (type === "error") console.warn("Dobby: speech error:", errorMessage);
        if (["end", "error", "interrupted", "cancelled"].includes(type)) resolve();
      },
    };
    const lang = languageOf(sentence);
    if (voice && (!lang || voice.lang?.slice(0, 2) === lang.slice(0, 2))) options.voiceName = voice.voiceName;
    else if (lang) options.lang = lang;
    chrome.tts.speak(sentence, options, () => {
      if (!chrome.runtime.lastError) return;
      console.warn("Dobby: could not speak:", chrome.runtime.lastError.message);
      resolve();
    });
  });
}

// The default voice can't pronounce these scripts; everything else uses the system default.
function languageOf(sentence) {
  if (/\p{Script=Devanagari}/u.test(sentence)) return "hi-IN";
  if (/\p{Script=Bengali}/u.test(sentence)) return "bn-IN";
  return null;
}
