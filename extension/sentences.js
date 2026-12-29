// Splits highlighted text into short pieces, spoken one at a time.
// Short pieces keep the voice natural, and the service worker awake (it sleeps after 30 s
// without an event, and each piece sends events when it starts and ends).

export const MAX_CHARS = 250;

const ABBREVIATION = /(?:^|[\s(])(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e|No|Fig|approx)\.$/;

const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });

export function splitSentences(text) {
  const out = [];
  for (const rawLine of text.split(/\n+/)) {
    const line = rawLine.replace(/\s+/g, " ").trim();
    if (!line) continue;
    let current = "";
    for (const { segment } of segmenter.segment(line)) {
      current += segment;
      if (ABBREVIATION.test(current.trimEnd())) continue; // "Dr. Rao" is one sentence
      pushPieces(out, current);
      current = "";
    }
    pushPieces(out, current);
  }
  return out;
}

function pushPieces(out, sentence) {
  let rest = sentence.trim();
  while (rest.length > MAX_CHARS) {
    const head = rest.slice(0, MAX_CHARS);
    // Prefer a pause in the second half, then any space, then a hard cut.
    const pause = Math.max(...[", ", "; ", ": ", " – ", " — "].map((p) => head.lastIndexOf(p)));
    const space = head.lastIndexOf(" ");
    const cut = pause > MAX_CHARS / 2 ? pause + 1 : space > 0 ? space : MAX_CHARS;
    push(out, rest.slice(0, cut));
    rest = rest.slice(cut).trim();
  }
  push(out, rest);
}

function push(out, piece) {
  const trimmed = piece.trim();
  if (/[\p{L}\p{N}]/u.test(trimmed)) out.push(trimmed); // skip "---", lone bullets
}

// Chatterbox only speaks English, so other alphabets are for another voice.
export function isLatin(sentence) {
  const letters = sentence.match(/\p{L}/gu) ?? [];
  const latin = sentence.match(/\p{Script=Latin}/gu) ?? [];
  return latin.length * 2 >= letters.length;
}
