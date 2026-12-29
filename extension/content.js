// Shows a button beside highlighted text; clicking it reads the text aloud.
// While reading, it becomes Pause (or Resume), Back, Next, speed and Stop.
(() => {
  const SVG = "http://www.w3.org/2000/svg";
  const PLAY = "M8 5v14l11-7z";
  const PAUSE = "M6 5h4v14H6zM14 5h4v14h-4z";
  const STOP = "M6 6h12v12H6z";
  const BACK = "M7 6h2v12H7zM18 6v12l-8-6z";
  const NEXT = "M15 6h2v12h-2zM6 6v12l8-6z";
  const MARGIN = 8;
  const SPEEDS = [1, 1.25, 1.5, 1.75, 0.75]; // the same ones as in settings.js. Chatterbox can't make speech faster than about 1.8x

  let host, main, extras, speeder, stopper; // main is Read, then Pause or Resume
  let corner = null; // where the button was asked to be, before fitting it on screen
  let port = null; // open while reading
  let paused = false;
  let text = "";
  let speed = 1; // remembered, for every page
  let basicVoice = false; // the speech server is off, so the browser's voice is reading

  // After the extension reloads, a new copy of this script joins the old one on open pages.
  // The newest copy takes over, so there is never a second button.
  const life = new AbortController();
  const { signal } = life;
  document.dispatchEvent(new Event("dobby-replaced"));
  document.addEventListener("dobby-replaced", () => {
    life.abort();
    host?.remove();
    try {
      port?.disconnect();
      chrome.runtime.onMessage.removeListener(asked);
      chrome.storage.onChanged.removeListener(speedChanged);
    } catch {} // already cut off by the reload
  }, { signal });

  chrome.runtime.onMessage.addListener(asked);
  chrome.storage.onChanged.addListener(speedChanged);
  chrome.storage.local.get("speed").then((stored) => speedChanged({ speed: { newValue: stored.speed } }));

  function speedChanged(changes) {
    const value = changes.speed?.newValue;
    if (!SPEEDS.includes(value) || value === speed) return;
    speed = value; // changed in the settings, or in another tab
    port?.postMessage({ type: "speed", speed });
    if (host) render();
  }

  // The right-click menu and the shortcut
  function asked({ type }) {
    const inFrame = /^I?FRAME$/.test(document.activeElement?.tagName ?? "");
    if (type === "read-if-focused" && (!document.hasFocus() || inFrame)) return;
    if (!selectedText()) return;
    if (port) stop();
    update();
    start();
  }

  function build() {
    host = document.createElement("dobby-reader");
    host.style.cssText = "all: initial; position: fixed; z-index: 2147483647; display: none;";
    const root = host.attachShadow({ mode: "closed" }); // out of reach of the page's own CSS
    const css = new CSSStyleSheet(); // a <style> tag could be blocked by the page's CSP
    css.replaceSync(`
      div {
        display: flex; overflow: hidden; border-radius: 999px;
        box-shadow: 0 2px 8px rgb(0 0 0 / .3);
      }
      button {
        display: flex; align-items: center; gap: 6px;
        padding: 6px 12px 6px 8px; border: 0;
        background: #c2500a; color: #fff; cursor: pointer;
        font: 600 13px/1.2 system-ui, sans-serif; white-space: nowrap;
      }
      button[hidden] { display: none; }
      .reading { min-width: 96px; } /* so Stop stays put when Pause becomes Resume */
      .skip { width: 34px; padding: 6px 6px; gap: 0; }
      .skip svg { width: 22px; height: 22px; margin: -2px 0; }
      .speed { width: 54px; padding: 6px 0; justify-content: center; }
      button + button { border-left: 1px solid rgb(255 255 255 / .35); }
      button:hover { background: #a34207; }
      button:focus-visible { outline: 2px solid #fff; outline-offset: -4px; }
      svg { flex: none; width: 18px; height: 18px; fill: currentColor; }
    `);
    root.adoptedStyleSheets = [css];

    main = addButton(() => (port ? togglePause() : start()));
    const back = addButton(() => port?.postMessage({ type: "skip", by: -1 }), "skip", "Previous sentence");
    const next = addButton(() => port?.postMessage({ type: "skip", by: 1 }), "skip", "Next sentence");
    back.icon.setAttribute("d", BACK);
    next.icon.setAttribute("d", NEXT);
    speeder = addButton(changeSpeed, "speed");
    speeder.icon.parentNode.remove();
    stopper = addButton(() => port && stop());
    extras = [back, next, speeder, stopper];
    const row = document.createElement("div");
    row.append(main.button, ...extras.map((e) => e.button));
    root.append(row);
    render();
  }

  function addButton(onClick, kind = "", name = "") {
    const button = document.createElement("button");
    button.className = kind;
    if (name) {
      button.title = name;
      button.setAttribute("aria-label", name);
    }
    button.type = "button";
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const icon = document.createElementNS(SVG, "path");
    svg.append(icon);
    const label = document.createElement("span");
    button.append(svg, label);
    button.addEventListener("mousedown", (e) => e.preventDefault()); // keep the highlight
    button.addEventListener("click", (e) => e.isTrusted && onClick());
    return { button, icon, label };
  }

  function render() {
    main.icon.setAttribute("d", port && !paused ? PAUSE : PLAY);
    main.label.textContent = !port ? "Read" : paused ? "Resume" : "Pause";
    main.button.classList.toggle("reading", !!port);
    stopper.icon.setAttribute("d", STOP);
    stopper.label.textContent = basicVoice ? "Stop (basic voice)" : "Stop";
    speeder.label.textContent = `${speed}×`;
    speeder.button.title = "Speed";
    speeder.button.setAttribute("aria-label", `Speed ${speed}×`);
    for (const { button } of extras) button.hidden = !port;
    place(); // its width changed
  }

  function show(x, y) {
    if (!host) build();
    if (!host.isConnected) document.documentElement.append(host);
    host.style.display = "block";
    corner = { x, y };
    place();
  }

  function place() {
    if (!corner) return;
    const { width, height } = host.getBoundingClientRect();
    const clamp = (v, max) => Math.max(MARGIN, Math.min(v, max - MARGIN));
    host.style.left = `${clamp(corner.x, innerWidth - width)}px`;
    host.style.top = `${clamp(corner.y, innerHeight - height)}px`;
  }

  function hide() {
    if (host) host.style.display = "none";
  }

  function start() {
    try {
      port = chrome.runtime.connect({ name: "read" });
    } catch {
      return hide(); // the extension was reloaded; this page needs a refresh
    }
    basicVoice = paused = false;
    port.onDisconnect.addListener(ended);
    port.onMessage.addListener((message) => {
      if (message.type === "toggle") return togglePause();
      if (message.type !== "basic-voice") return;
      basicVoice = true;
      render();
    });
    text = selectedText() || text; // what is highlighted at the click
    port.postMessage({ type: "read", text: withoutCode(text), speed });
    render();
  }

  function togglePause() {
    paused = !paused;
    port.postMessage({ type: paused ? "pause" : "resume" });
    render();
  }

  function changeSpeed() {
    speed = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length];
    chrome.storage.local.set({ speed });
    port?.postMessage({ type: "speed", speed });
    render();
  }

  function stop() {
    port.disconnect(); // doesn't fire our own onDisconnect
    ended();
  }

  function ended() {
    port = null;
    render();
    text = selectedText();
    if (!text) hide();
  }

  function selectedText() {
    const field = document.activeElement;
    if (field?.tagName === "INPUT" && field.type === "password") return "";
    return getSelection()?.toString().trim() ?? "";
  }

  // Nobody wants to hear code blocks inside an article. Highlighting only code still reads it.
  function withoutCode(selected) {
    const selection = getSelection();
    if (!selection.rangeCount) return selected;
    const range = selection.getRangeAt(0);
    for (const pre of document.querySelectorAll("pre")) {
      if (!range.intersectsNode(pre) || pre.contains(range.commonAncestorContainer)) continue;
      const code = document.createRange();
      code.selectNodeContents(pre);
      if (pre.contains(range.startContainer)) code.setStart(range.startContainer, range.startOffset);
      if (pre.contains(range.endContainer)) code.setEnd(range.endContainer, range.endOffset);
      const lines = code.toString().trim();
      if (lines) selected = selected.replace(lines, () => "\nCode left out.\n");
    }
    return selected;
  }

  function update(point) {
    if (signal.aborted) return; // a newer copy took over just after the mouse button came up
    if (port) return; // keep Pause and Stop where they are while reading
    text = selectedText();
    if (!text) return hide();
    point ??= endOfSelection();
    show(point.x + MARGIN, point.y + MARGIN);
  }

  function endOfSelection() {
    const selection = getSelection();
    const rects = selection.rangeCount ? selection.getRangeAt(0).getClientRects() : [];
    const last = rects[rects.length - 1] ?? document.activeElement.getBoundingClientRect();
    return { x: last.right, y: last.bottom };
  }

  // Capture phase on window, so a page that stops these events can't hide them from us.
  // The timeout lets the browser finish updating the highlight first.
  addEventListener("mouseup", (e) => {
    if (host && e.target === host) return;
    const point = { x: e.clientX, y: e.clientY };
    setTimeout(() => update(point));
  }, { capture: true, signal });
  addEventListener("keyup", (e) => {
    const selecting = e.shiftKey || e.key === "Shift" || e.key === "Meta" || e.key === "Control";
    if (selecting && selectedText()) setTimeout(update);
  }, { capture: true, signal });
  document.addEventListener("selectionchange", () => {
    if (!port && !selectedText()) hide();
  }, { signal });
  addEventListener("resize", () => host && place(), { signal }); // a smaller window mustn't lose Stop
  addEventListener("scroll", () => {
    if (!port) hide();
  }, { capture: true, passive: true, signal });
})();
