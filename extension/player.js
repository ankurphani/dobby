// A hidden page that fetches speech from the local server and plays it. It exists because a
// service worker can't play audio, and a web page's own rules could block it.

const AHEAD = 3; // sentences made in advance, so there are no gaps; more is wasted on Stop
const BEHIND = 5; // sentences kept, so going back is instant

const port = chrome.runtime.connect({ name: "player" });
const audio = new Audio();
let paused = false;
let job = null; // the sentences being read, their clips, and where we are
let fetching = false;
let loaded = false; // a clip is in the player and not finished

// To stop, the service worker closes this page. If the worker itself is gone, close too.
port.onDisconnect.addListener(() => close());
setInterval(() => port.postMessage({ type: "ping" }), 20000); // keeps the service worker awake
port.onMessage.addListener((message) => {
  if (message.type === "play") {
    paused = message.paused;
    setSpeed(message.speed);
    job = { ...message, clips: [] };
    goTo(message.index);
  } else if (message.type === "pause") {
    paused = true;
    audio.pause();
  } else if (message.type === "resume") {
    paused = false;
    if (loaded) start(); // else the next clip isn't here yet, and starts by itself
  } else if (message.type === "go" && job?.id === message.id) goTo(message.index);
  else if (message.type === "speed") setSpeed(message.speed);
  else if (message.type === "halt") {
    job = null;
    unload();
  }
});

function goTo(index) {
  unload();
  if (index >= job.sentences.length) {
    port.postMessage({ type: "ended", id: job.id });
    job = null;
    return;
  }
  job.index = index;
  delete job.clips[index - BEHIND - 1];
  playIfReady();
  fetchNext();
}

function playIfReady() {
  const clip = job.clips[job.index];
  if (!clip || loaded) return;
  if (clip instanceof Error) return fail(clip);
  port.postMessage({ type: "playing", id: job.id, index: job.index });
  loaded = true;
  audio.src = URL.createObjectURL(clip);
  if (!paused) start();
}

// One request at a time, for the nearest sentence that is missing. After a failure, nothing
// further is requested: the browser's voice takes over once the listener gets there.
async function fetchNext() {
  if (fetching || !job) return;
  const { sentences, clips, index } = job;
  let i = index;
  while (clips[i] && !(clips[i] instanceof Error)) i++;
  if (clips[i] || i >= sentences.length || i > index + AHEAD) return;
  fetching = true;
  clips[i] = await speak(sentences[i], job).catch((error) => error);
  fetching = false;
  if (job) playIfReady();
  fetchNext();
}

async function speak(text, { server, token }) {
  const response = await fetch(`${server}/speak`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({ text }),
    signal: AbortSignal.timeout(25000),
  });
  if (!response.ok) throw new Error(`server answered ${response.status}`);
  return response.blob();
}

audio.onended = () => goTo(job.index + 1);
audio.onerror = () => loaded && fail(new Error("could not play the audio"));

function start() {
  const { src } = audio;
  audio.play().catch((error) => {
    // An AbortError only means that Pause or a skip was quick.
    if (error.name !== "AbortError" && loaded && audio.src === src) fail(error);
  });
}

function unload() {
  if (loaded) URL.revokeObjectURL(audio.src);
  loaded = false;
  audio.pause();
}

function fail(error) {
  console.warn("Dobby: Chatterbox failed:", error);
  port.postMessage({ type: "failed", id: job.id, index: job.index });
  unload();
  job = null;
}

function setSpeed(speed) {
  audio.defaultPlaybackRate = speed; // for the clips to come
  audio.playbackRate = speed;
}
