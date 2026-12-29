// Speaks the pasted text one sentence at a time, then has the server join it into an MP3.
import { splitSentences } from "/sentences.js";

const MAX_WORDS = 12_000; // about an hour of speech; the server takes 80 minutes
const WORDS_PER_MINUTE = 190; // measured with server/benchmark.py
const PAUSE = 0.15, PARAGRAPH_PAUSE = 0.5; // seconds
const WAV_HEADER = 44;

const $ = (id) => document.getElementById(id);
const text = $("text"), make = $("make"), cancel = $("cancel"), progress = $("progress");
let running = null; // the AbortController of the MP3 being made
let url = null;

text.addEventListener("input", () => {
  $("result").hidden = true; // it no longer matches the text
  $("player").pause();
  describe();
});
make.addEventListener("click", start);
cancel.addEventListener("click", () => running?.abort());
addEventListener("beforeunload", (e) => running && e.preventDefault());
describe(); // the browser may have kept the text over a reload

function describe() {
  const { sentences, skipped, words } = plan(text.value);
  make.disabled = !sentences.length || words > MAX_WORDS;
  if (words > MAX_WORDS) {
    return say(`That's ${words.toLocaleString()} words. The most for one MP3 is ${MAX_WORDS.toLocaleString()}, so split it up.`, true);
  }
  const parts = [];
  if (sentences.length) parts.push(`${count(words, "word")}, ${length(words)} of audio.`);
  if (skipped) parts.push(`${count(skipped, "sentence")} not in the Latin alphabet will be left out: this voice only speaks English.`);
  say(parts.join(" "));
}

function plan(value) {
  const sentences = [];
  let skipped = 0;
  for (const paragraph of value.split(/\n+/)) {
    const pieces = splitSentences(paragraph);
    const spoken = pieces.filter(isLatin);
    skipped += pieces.length - spoken.length;
    spoken.forEach((sentence, i) => {
      sentences.push({ sentence, pause: i === spoken.length - 1 ? PARAGRAPH_PAUSE : PAUSE });
    });
  }
  const words = sentences.reduce((n, s) => n + s.sentence.split(/\s+/).length, 0);
  return { sentences, skipped, words };
}

async function start() {
  const { sentences } = plan(text.value);
  running = new AbortController();
  const { signal } = running;
  busy(true);
  $("result").hidden = true;
  $("player").pause();
  progress.max = sentences.length;
  progress.value = 0;
  let message = null;
  try {
    const parts = [];
    let rate;
    for (const [i, { sentence, pause }] of sentences.entries()) {
      say(`Speaking sentence ${i + 1} of ${sentences.length}…`);
      const wav = await (await post("/speak", JSON.stringify({ text: sentence }), signal)).arrayBuffer();
      rate = new DataView(wav).getUint32(24, true);
      parts.push(wav.slice(WAV_HEADER));
      if (i < sentences.length - 1) parts.push(new Uint8Array(Math.round(rate * pause) * 2));
      progress.value = i + 1;
    }
    say("Saving as MP3…");
    const mp3 = await (await post(`/mp3?rate=${rate}`, new Blob(parts), signal)).blob();
    if (url) URL.revokeObjectURL(url);
    url = URL.createObjectURL(mp3);
    $("player").src = $("download").href = url;
    $("download").download = fileName(sentences[0].sentence);
    $("result").hidden = false;
    message = [`Ready (${(mp3.size / 1e6).toFixed(1)} MB).`];
  } catch (e) {
    if (signal.aborted) message = ["Cancelled."];
    else if (e instanceof TypeError) message = ["Can't reach the speech server. Start it, then try again.", true];
    else message = [`${e.message} Try again.`, true];
  } finally {
    running = null;
    busy(false);
  }
  say(...message);
  if (!$("result").hidden) $("download").focus();
}

async function post(path, body, signal) {
  const response = await fetch(path, { method: "POST", body, signal });
  if (response.ok) return response;
  const { error } = await response.json().catch(() => ({}));
  throw new Error(`The speech server had a problem: ${error ?? response.status}.`);
}

function busy(on) {
  text.readOnly = on;
  make.hidden = on;
  cancel.hidden = progress.hidden = !on;
}

function say(message, error = false) {
  $("status").textContent = message;
  $("status").classList.toggle("error", error);
}

function fileName(sentence) {
  const words = sentence.replace(/[^\p{L}\p{N}\s'-]/gu, "").trim().split(/\s+/).slice(0, 6);
  return `${words.join(" ").slice(0, 60) || "speech"}.mp3`;
}

function length(words) {
  const minutes = words / WORDS_PER_MINUTE;
  return minutes < 1 ? "under a minute" : `about ${count(Math.round(minutes), "minute")}`;
}

function count(n, noun) {
  return `${n.toLocaleString()} ${noun}${n === 1 ? "" : "s"}`;
}

function isLatin(sentence) {
  const letters = sentence.match(/\p{L}/gu) ?? [];
  const latin = sentence.match(/\p{Script=Latin}/gu) ?? [];
  return latin.length * 2 >= letters.length;
}
