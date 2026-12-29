import { splitSentences } from "./sentences.js";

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
});

// One reading at a time, across all tabs. Each reading owns the port its page opened:
// the page closing the port (Stop, navigation, closed tab) stops the voice.
let current = null;
let pause = null; // { over, end, awake } while the current reading is paused
let pauses = 0;

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === "player") return playerConnected(port);
  if (port.name !== "read") return;
  port.onMessage.addListener((message) => {
    if (message.type === "read") read(port, message.text);
    else if (current !== port) return;
    else if (message.type === "pause") pauseReading();
    else if (message.type === "resume") resumeReading();
  });
  port.onDisconnect.addListener(() => {
    if (current !== port) return;
    current = null;
    silence();
  });
});

async function read(port, text) {
  const previous = current;
  current = port;
  silence();
  if (previous && previous !== port) previous.disconnect();

  const sentences = splitSentences(text);
  const token = await chatterboxToken();
  let chatterbox = token !== null;
  let told = false;

  for (let i = 0; i < sentences.length && current === port; ) {
    if (chatterbox && isLatin(sentences[i])) {
      let end = i + 1;
      while (end < sentences.length && isLatin(sentences[end])) end++;
      const played = await play(port, sentences.slice(i, end), token);
      i += played;
      if (i < end) chatterbox = false; // it broke: carry on from here in the browser's voice
    } else {
      if (!chatterbox && !told) port.postMessage({ type: "basic-voice" });
      told ||= !chatterbox;
      await pause?.over;
      if (current !== port) return;
      const before = pauses;
      await say(sentences[i]);
      if (pauses === before) i++; // a sentence cut off by Pause is said again
    }
  }
  if (current !== port) return; // stopped, or replaced by another reading
  current = null;
  closePlayer();
  port.disconnect();
}

// Chatterbox's audio stops and goes on from the same spot. Not every browser voice can do
// that, so those stop, and start the sentence again.
function pauseReading() {
  if (pause) return;
  pauses++;
  pause = {};
  pause.over = new Promise((resolve) => (pause.end = resolve));
  // The browser ends a worker that does nothing for 30 s, and the reading with it.
  pause.awake = setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
  player?.postMessage({ type: "pause" });
  hush();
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
  playing?.resolve(0);
  playing = null;
}

// ---------- Chatterbox, through the local server ----------

let player = null; // the port to player.html, while that page is open
let turn = Promise.resolve();
let connected = null;
let playing = null; // { id, index, resolve }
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

// Resolves to how many of the sentences were played: fewer than all means it broke.
async function play(port, sentences, token) {
  try {
    await openPlayer();
  } catch (error) {
    console.warn("Dobby: could not open the player:", error);
    return 0;
  }
  if (current !== port) return 0;
  return new Promise((resolve) => {
    playing = { id: ++lastId, index: 0, count: sentences.length, resolve };
    player.postMessage({ type: "play", id: lastId, sentences, server: SERVER, token, paused: !!pause });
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
  port.onMessage.addListener(({ type, id, index }) => {
    if (!playing || playing.id !== id) return;
    if (type === "playing") playing.index = index;
    else if (type === "failed") playing.resolve(index);
    else if (type === "ended") playing.resolve(playing.count);
  });
  port.onDisconnect.addListener(() => {
    if (player !== port) return;
    player = null;
    playing?.resolve(playing.index);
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
      onEvent: ({ type, errorMessage }) => {
        if (type === "error") console.warn("Dobby: speech error:", errorMessage);
        if (["end", "error", "interrupted", "cancelled"].includes(type)) resolve();
      },
    };
    const lang = languageOf(sentence);
    if (lang) options.lang = lang;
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

// Chatterbox only speaks English. Other alphabets go to the browser's voice.
function isLatin(sentence) {
  const letters = sentence.match(/\p{L}/gu) ?? [];
  const latin = sentence.match(/\p{Script=Latin}/gu) ?? [];
  return latin.length * 2 >= letters.length;
}
