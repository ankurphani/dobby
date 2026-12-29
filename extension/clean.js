// Rewrites text the way a person would say it, before it is split and spoken. Each rule is
// here because Chatterbox got it wrong; what it already says well (5 kg, 16 GB, 30°C, 12%,
// 23rd, &) is left alone.
import { isLatin } from "./sentences.js";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August",
  "September", "October", "November", "December"];
const MONTH = "(Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)";

const MONEY = { // one, many, hundredths
  "$": ["dollar", "dollars", "cents"], "€": ["euro", "euros", "cents"], "£": ["pound", "pounds", "pence"],
  "₹": ["rupee", "rupees", "paise"], "¥": ["yen", "yen", ""],
};
const FRACTIONS = {
  "1/2": "one half", "1/3": "one third", "2/3": "two thirds", "1/4": "one quarter", "3/4": "three quarters",
};
const SCALES = {
  k: "thousand", K: "thousand", M: "million", m: "million", mn: "million", B: "billion", b: "billion",
  bn: "billion", T: "trillion", cr: "crore", Cr: "crore", L: "lakh",
};

export function cleanText(text) {
  return text
    .replace(/```[\s\S]*?(?:```|$)/g, "\nCode left out.\n")
    .split("\n")
    .map((line) => {
      line = withoutClutter(line);
      return isLatin(line) ? inWords(line) : line;
    })
    .join("\n");
}

// Formatting marks, links and pictures: any language.
function withoutClutter(line) {
  return line
    .replace(/^\s*(?:>\s*)*(?:#{1,6}\s+|[-*+•▪◦●]\s+)?/, "") // quote, heading and list marks
    .replace(/!?\[([^[\]]{1,300})\]\((?:https?:|\/|#)[^)\s]*\)/g, "$1") // [words](link)
    .replace(/(\*\*|__|~~)(?=\S)(.+?)\1/g, "$2")
    .replace(/(?<![\w*])\*(?=\S)([^*]+)\*(?![\w*])/g, "$1")
    .replace(/`+([^`]+)`+/g, "$1")
    .replace(/\s*\|\s*/g, ", ") // table cells
    .replace(/(?:https?:\/\/|\bwww\.)[^\s<>"]+/gi, link)
    .replace(/(?<![@\w.-])(?:[a-z0-9-]{1,63}\.)+(?:com|org|net|io|in|dev|ai|co|app|edu|gov)\/[^\s<>"]+/gi, link)
    .replace(/(?<=\S)\[(?:\d{1,3}(?:\s?[,–-]\s?\d{1,3})*|citation needed|edit)\]/g, "") // footnotes
    .replace(/\s*(?:→|⇒|➡\uFE0F?|➜)\s*/g, ", ")
    // Emoji, with their skin tones, joiners and flags. Digits count as emoji too, so no \p{Emoji}.
    .replace(/[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\u200D\uFE0F\u20E3✓✗★☆■]/gu, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ +(?=[.,!?])(?![.,]\d)/g, "")
    .trim();
}

// "https://github.com/a/b?c=d" is only worth its site's name.
function link(url) {
  const end = url.match(/[.,;:!?)\]}'"’”*]+$/)?.[0] ?? "";
  const site = url.replace(/^https?:\/\//i, "").replace(/^www\./i, "").split(/[/?#:]/)[0];
  return `${site.slice(0, site.length - (site.endsWith(end) ? end.length : 0))} link${end}`;
}

// Numbers and abbreviations, in English.
function inWords(line) {
  return line
    .replace(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi, "a long ID")
    .replace(/\b(?=[a-z]*\d)(?=\d*[a-z])[0-9a-z]{20,}\b/gi, "a long ID")

    // Dates. 5/6/2026 is read as 5 June, unless only the American order makes sense.
    .replace(/(?<![\d.-])(\d{4})-(\d{1,2})-(\d{1,2})(?![\d-])(?:T(?=\d))?/g, (all, y, m, d) => date(d, m, y, all) + (all.endsWith("T") ? ", " : ""))
    .replace(/(?<![\d./-])(\d{1,2})([./-])(\d{1,2})\2(\d{4})(?![\d/-]|\.\d)/g, (all, a, _, b, y) => dayFirst(a, b, y, all))
    .replace(/(?<![\d./-])(\d{1,2})\/(\d{1,2})\/(\d{2})(?![\d/-]|\.\d)/g, (all, a, b, y) => dayFirst(a, b, `20${y}`, all))
    .replace(new RegExp(`\\b${MONTH}\\b\\.?(?=\\s\\d)`, "g"), fullMonth)
    .replace(new RegExp(`(?<=\\d(?:st|nd|rd|th)?\\s)${MONTH}\\b(?:\\.(?=,|\\s+[\\d\\p{Ll}]))?`, "gu"), fullMonth)

    // Times
    .replace(/(?<![\d:.])([01]?\d|2[0-3]):([0-5]\d)(?![\d:]|\.\d)(?:\s?([APap])\.?[Mm]\b\.?)?/g, time)
    .replace(/\b(\d{1,2})([ap]m)\b/gi, "$1 $2")

    // Phone numbers, and other digits too long to be a quantity
    .replace(/(?<![\w.,-])(?:\+\d{1,3}[ -]?)?(?:\d{5} \d{5}|\(?\d{3}\)?[ -]\d{3}[ -]\d{4}|\d{10,16})(?![\w-]|[.,]\d)/g, digits)

    // Ranges and minus signs
    .replace(/(?<=\d[%kKM]?)\s?–\s?(?=[$€£₹¥]?\d)/g, " to ")
    .replace(/(?<=\d[%kKM]?)-(?=[$€£₹¥]\d|\d+(?:\.\d+)?%)/g, " to ")
    .replace(/(?<=^|[\s(])[-−](?=[$€£₹¥]?\d)/g, "minus ")
    .replace(/(?<![\w~])~\s?(?=[$€£₹¥]?\d)/g, "about ")

    // Money
    .replace(/\b(?:Rs\.?|INR)\s?(?=\d)/g, "₹")
    .replace(/\b(?:US|USD\s?)\$?(?=\d)|\bUS(?=\$)/g, (all) => (all === "US" ? "" : "$"))
    .replace(/([$€£₹¥])\s?(\d[\d,]*)(\.\d+)?(?:(?:\s?(million|billion|trillion|thousand|lakhs?|crores?|crs?|Cr|mn|bn)|([kKmMbBTL]))\b)?/g, money)

    // Amounts
    .replace(/\b(\d+(?:\.\d+)?)(k|K|M|B|bn|mn)\b/g, (all, n, s) => (/^[48]K$/.test(all) ? all : `${n} ${SCALES[s]}`))
    .replace(/(?<![\w.,])(\d{1,3}(?:,\d{2,3})+|\d{7,9})(?![\w]|[.,]\d)/g, large)
    .replace(/\b(\d+(?:\.\d+)?)[x×](?![\w×])/g, "$1 times")
    .replace(/(?<=\d|dollars?|euros?|pounds?|rupees?|yen|cents|pence|paise|thousand|million|lakh|crore|[kMG]B)\s?\/\s?(second|minute|hour|day|night|week|month|year|person|user|seat|sec|min|hr|mo|yr)\b/g,
      (_, unit) => ` per ${{ sec: "second", min: "minute", hr: "hour", mo: "month", yr: "year" }[unit] ?? unit}`)
    .replace(/(?<![\w/.,-])(1\/2|1\/3|2\/3|1\/4|3\/4)(?![\w/]|[.,]\d)/g, (all) => FRACTIONS[all])
    .replace(/\b24\/7\b(?!\/)/g, "24 7")
    .replace(/(?<=\d)\s?(?:km\/h|kmph)\b/g, " kilometres per hour")

    .replace(/\be\.g\.,?/gi, "for example")
    .replace(/\bi\.e\.,?/gi, "that is")
    .replace(/\betc\./g, (_, at, whole) => `et cetera${endsSentence(whole, at + 4) ? "." : ""}`);
}

// Whether a full stop just before this position ends a sentence, not only an abbreviation.
function endsSentence(line, position) {
  return /^["'”’)\]]*(?:\s+["'“‘(]?\p{Lu}|\s*$)/u.test(line.slice(position, position + 20));
}

function dayFirst(a, b, year, all) {
  return Number(b) > 12 ? date(b, a, year, all) : date(a, b, year, all);
}

function date(day, month, year, all) {
  const d = Number(day), m = Number(month);
  return d >= 1 && d <= 31 && m >= 1 && m <= 12 ? `${d} ${MONTHS[m - 1]} ${year}` : all;
}

function fullMonth(name) {
  return MONTHS.find((month) => month.startsWith(name.slice(0, 3)));
}

function time(all, hour, minute, half, at, line) {
  const h = Number(hour), m = Number(minute);
  const suffix = half ? ` ${half.toLowerCase()}m${all.endsWith(".") && endsSentence(line, at + all.length) ? "." : ""}` : "";
  if (m === 0 && half) return `${h}${suffix}`;
  if (m === 0) return h === 0 ? "midnight" : h <= 12 ? `${h} o'clock` : `${h} hundred hours`;
  return `${h === 0 ? "zero" : h} ${m < 10 ? `oh ${m}` : m}${suffix}`;
}

function digits(number) {
  const plus = number.startsWith("+") ? "plus " : "";
  const groups = number.match(/\d+/g).flatMap((g) => (g.length > 5 ? g.match(/\d{1,5}/g) : [g]));
  return plus + groups.map((g) => [...g].map((d) => DIGITS[d]).join(" ")).join(", ");
}
const DIGITS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];

function money(all, symbol, whole, fraction = "", word, letter) {
  const [one, many, hundredths] = MONEY[symbol];
  const comma = whole.endsWith(",") ? "," : ""; // "$5, please"
  const amount = comma ? whole.slice(0, -1) : whole;
  const scale = word ? (SCALES[word] ?? word.replace(/s$/, "")) : SCALES[letter];
  if (scale) return `${amount}${fraction} ${scale} ${many}`;
  const said = `${large(amount)} ${amount === "1" ? one : many}`;
  if (!fraction || /^\.0+$/.test(fraction)) return said + comma;
  if (fraction.length === 3 && hundredths) return `${said} and ${Number(fraction.slice(1))} ${hundredths}`;
  return `${amount}${fraction} ${many}`;
}

// 1,250,000 -> 1 million 250 thousand; 12,50,000 -> 12 lakh 50 thousand
function large(written) {
  const n = Number(written.replaceAll(",", ""));
  const indian = /^\d{1,2}(?:,\d{2})+,\d{3}$/.test(written);
  if (n < (indian ? 1e5 : 1e6) || n > 1e15) return written;
  const steps = indian ? [[1e7, "crore"], [1e5, "lakh"], [1e3, "thousand"]]
    : [[1e12, "trillion"], [1e9, "billion"], [1e6, "million"], [1e3, "thousand"]];
  let rest = n;
  const parts = [];
  for (const [size, name] of steps) {
    const count = Math.floor(rest / size);
    if (count) parts.push(`${count} ${name}`);
    rest %= size;
  }
  if (rest) parts.push(rest < 100 ? `and ${rest}` : `${rest}`);
  return parts.join(" ");
}
