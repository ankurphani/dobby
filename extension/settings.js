// The settings page. Everything is saved as soon as it is changed, on this computer only.
const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75]; // the ones the button in content.js goes through
const SAMPLE = "Hello, this is Dobby. The meeting is on 28.12.2026 at 9:30, and it costs $20.";

const $ = (id) => document.getElementById(id);
const engine = $("engine"), voice = $("voice"), speed = $("speed"), tryIt = $("try");
let port = null; // open while the sample is read

for (const value of SPEEDS) speed.add(new Option(`${value}×`, value));

const saved = await chrome.storage.local.get({ engine: "chatterbox", voice: "", speed: 1 });
await listVoices();
show(saved);
chrome.tts.onVoicesChanged?.addListener(async () => {
  await listVoices();
  show(await chrome.storage.local.get({ voice: "" }));
});
chrome.storage.onChanged.addListener((changes) => {
  show(Object.fromEntries(Object.entries(changes).map(([name, { newValue }]) => [name, newValue])));
});

engine.addEventListener("change", (e) => chrome.storage.local.set({ engine: e.target.value }));
voice.addEventListener("change", () => chrome.storage.local.set({ voice: voice.value }));
speed.addEventListener("change", () => {
  chrome.storage.local.set({ speed: Number(speed.value) });
  port?.postMessage({ type: "speed", speed: Number(speed.value) });
});
tryIt.addEventListener("click", () => (port ? stop() : start()));

const { shortcut } = (await chrome.commands.getAll()).find(({ name }) => name === "read");
$("shortcut").textContent = shortcut
  ? `${shortcut} reads the highlighted text, then pauses and resumes.`
  : "No shortcut is set.";
$("change-shortcut").addEventListener("click", () => chrome.tabs.create({ url: "chrome://extensions/shortcuts" }));

// The speech server, started and stopped by server/control.py, which install.sh registers.
const SERVER_STATES = {
  on: ["Running. It uses about 4 GB of memory.", "Stop"],
  off: ["Stopped. It starts again when you log in to this Mac.", "Start"],
  starting: ["Starting. This usually takes less than a minute.", "Stop"],
  other: ["Running, but not started by Dobby's installer. Stop it where you started it, such as in Terminal."],
};
const serverText = $("server"), serverButton = $("server-button");
let asking = false;

serverButton.addEventListener("click", () => {
  const command = serverButton.textContent.toLowerCase();
  serverText.textContent = command === "stop" ? "Stopping…" : "Starting…";
  askServer(command);
});
askServer("status");
setInterval(() => document.hidden || askServer("status"), 3000); // it can change outside this page

async function askServer(command) {
  if (asking) return;
  asking = true;
  serverButton.disabled = command !== "status";
  let reply;
  try {
    reply = await chrome.runtime.sendNativeMessage("local.dobby.server", { command });
  } catch {
    reply = null; // it isn't registered
  }
  asking = false;
  serverButton.disabled = false;
  const [text, button] = SERVER_STATES[reply?.state] ?? [reply?.error
    ? `Something went wrong: ${reply.error}.`
    : "To start and stop it here, run Dobby's install command again."];
  if (serverText.textContent !== text) serverText.textContent = text; // screen readers read each change
  serverButton.hidden = !button;
  if (button) serverButton.textContent = button;
}

function show(settings) {
  if (settings.engine) {
    engine.querySelector(`[value="${settings.engine}"]`).checked = true;
    $("voice-help").textContent = settings.engine === "browser"
      ? "Text in another alphabet uses a voice for its own language."
      : "Used when the speech server is off. Text in another alphabet uses a voice for its own language.";
  }
  if (settings.speed) speed.value = settings.speed;
  if (settings.voice !== undefined) {
    voice.value = settings.voice;
    if (voice.selectedIndex < 0) voice.value = ""; // that voice was removed
  }
}

// Grouped by language: the person's own and the ones Dobby knows about first.
async function listVoices() {
  const names = new Intl.DisplayNames("en", { type: "language" });
  const groups = new Map();
  for (const { voiceName, lang = "", remote } of await chrome.tts.getVoices()) {
    if (!voiceName) continue;
    const code = lang.split(/[-_]/)[0].toLowerCase();
    const region = lang.split(/[-_]/)[1];
    if (!groups.has(code)) groups.set(code, []);
    const notes = [region?.toUpperCase(), remote && "sends the text online"].filter(Boolean).join(", ");
    groups.get(code).push(new Option(notes ? `${voiceName} (${notes})` : voiceName, voiceName));
  }
  const first = ["en", "hi", "bn", ...navigator.languages.map((l) => l.split("-")[0])];
  const rank = (code) => (first.includes(code) ? first.indexOf(code) : first.length);
  const label = (code) => {
    try {
      return names.of(code);
    } catch {
      return "Other";
    }
  };
  const sorted = [...groups].map(([code, options]) => ({ code, name: label(code), options }))
    .sort((a, b) => rank(a.code) - rank(b.code) || a.name.localeCompare(b.name));
  voice.replaceChildren(new Option("Automatic", ""), ...sorted.map(({ name, options }) => {
    const group = document.createElement("optgroup");
    group.label = name;
    group.append(...options);
    return group;
  }));
}

// Reads the sample exactly as a page would be read.
function start() {
  port = chrome.runtime.connect({ name: "read" });
  $("status").textContent = "";
  port.onDisconnect.addListener(ended);
  port.onMessage.addListener(({ type }) => {
    if (type === "basic-voice") {
      $("status").textContent = "The speech server isn't running, so this is the browser's voice.";
    }
  });
  port.postMessage({ type: "read", text: SAMPLE, speed: Number(speed.value) });
  tryIt.textContent = "Stop";
}

function stop() {
  port.disconnect(); // doesn't fire our own onDisconnect
  ended();
}

function ended() {
  port = null;
  tryIt.textContent = "Hear it";
}
