// A hidden page that fetches speech from the local server and plays it. It exists because a
// service worker can't play audio, and a web page's own rules could block it.

const AHEAD = 3; // sentences made in advance, so there are no gaps; more is wasted on Stop

const port = chrome.runtime.connect({ name: "player" });
const audio = new Audio();
let paused = false;
let waiting = null; // while a clip is loaded and not finished: call it to report a failure

// To stop, the service worker closes this page. If the worker itself is gone, close too.
port.onDisconnect.addListener(() => close());
setInterval(() => port.postMessage({ type: "ping" }), 20000); // keeps the service worker awake
port.onMessage.addListener((message) => {
  if (message.type === "play") {
    paused = message.paused;
    play(message);
  } else if (message.type === "pause") {
    paused = true;
    audio.pause();
  } else if (message.type === "resume") {
    paused = false;
    if (waiting) start(); // else the next clip isn't here yet, and starts by itself
  }
});

async function play({ id, sentences, server, token }) {
  // One request at a time, in order. After a failure, nothing further is requested.
  const clips = [];
  const make = (i) => {
    clips[i] ??= (clips[i - 1] ?? Promise.resolve()).then(() => speak(sentences[i], server, token));
    clips[i].catch(() => {}); // handled when its turn to play comes
  };
  for (let i = 0; i < sentences.length; i++) {
    for (let j = i; j <= i + AHEAD && j < sentences.length; j++) make(j);
    try {
      const url = URL.createObjectURL(await clips[i]);
      port.postMessage({ type: "playing", id, index: i });
      await playToEnd(url);
      URL.revokeObjectURL(url);
    } catch (error) {
      console.warn("Dobby: Chatterbox failed:", error);
      return port.postMessage({ type: "failed", id, index: i });
    }
  }
  port.postMessage({ type: "ended", id });
}

async function speak(text, server, token) {
  const response = await fetch(`${server}/speak`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({ text }),
    signal: AbortSignal.timeout(25000),
  });
  if (!response.ok) throw new Error(`server answered ${response.status}`);
  return response.blob();
}

function playToEnd(url) {
  return new Promise((resolve, reject) => {
    waiting = reject;
    audio.onended = resolve;
    audio.onerror = () => reject(new Error("could not play the audio"));
    audio.src = url;
    if (!paused) start();
  }).finally(() => (waiting = null));
}

function start() {
  const failed = waiting;
  audio.play().catch((error) => {
    if (error.name !== "AbortError") failed(error); // that one only means Pause was quick
  });
}
