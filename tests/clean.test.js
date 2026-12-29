import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanText } from "../extension/clean.js";
import { splitSentences } from "../extension/sentences.js";

const cases = {
  dates: [
    ["Due 28.12.2026.", "Due 28 December 2026."],
    ["On 28/12/2026, 12/28/2026 and 28-12-2026", "On 28 December 2026, 28 December 2026 and 28 December 2026"],
    ["2026-12-28 or 05/06/26", "28 December 2026 or 5 June 2026"],
    ["2026-12-28T14:30", "28 December 2026, 14 30"],
    ["28.12.2026–30.12.2026", "28 December 2026 to 30 December 2026"],
    ["5 Dec 2026, Sept. 3 and 3rd Jan.", "5 December 2026, September 3 and 3rd January."],
    ["I may march. Mar 5", "I may march. March 5"],
    ["Python 3.11.2, 99.99.2026, 192.168.1.10, v1.2.2026.4", "Python 3.11.2, 99.99.2026, 192.168.1.10, v1.2.2026.4"],
  ],
  times: [
    ["14:30, 9:05 pm, 9:00am, 7:00, 18:00, 00:00", "14 30, 9 oh 5 pm, 9 am, 7 o'clock, 18 hundred hours, midnight"],
    ["At 9:05 p.m. we left. At 10pm.", "At 9 oh 5 pm we left. At 10 pm."],
    ["Ends at 9:05 pm.", "Ends at 9 oh 5 pm."],
    ["Until 9:30 p.m. Then home.", "Until 9 30 pm. Then home."],
    ["A 16:9 screen, 1:02:33 long", "A 16:9 screen, 1:02:33 long"],
  ],
  money: [
    ["₹1,500, $19.99, $1 and £5.00", "1,500 rupees, 19 dollars and 99 cents, 1 dollar and 5 pounds"],
    ["$1.5M, €20 million, ₹5 crore, $3bn", "1.5 million dollars, 20 million euros, 5 crore rupees, 3 billion dollars"],
    ["Rs. 500, US$40, $5, please", "500 rupees, 40 dollars, 5 dollars, please"],
    ["₹12,50,000 or $1,250,000", "12 lakh 50 thousand rupees or 1 million 250 thousand dollars"],
    ["$10-$20, $10–20, $5/month", "10 dollars to 20 dollars, 10 dollars to 20, 5 dollars per month"],
    ["$5 billion. $5 bnb", "5 billion dollars. 5 dollars bnb"],
  ],
  amounts: [
    ["1,250,000 and 2,000,005 but 125,000", "1 million 250 thousand and 2 million and 5 but 125,000"],
    ["10–15 pages, 5-10%, -5°C, ~20", "10 to 15 pages, 5 to 10%, minus 5°C, about 20"],
    ["2.5x faster, 10k users, 4K video, 90 km/h", "2.5 times faster, 10 thousand users, 4K video, 90 kilometres per hour"],
    ["Add 1/2 cup, open 24/7, 11/2, 1/2/3", "Add one half cup, open 24 7, 11/2, 1/2/3"],
    ["Call 98765 43210", "Call nine eight seven six five, four three two one zero"],
    ["+1 (555) 123-4567", "plus one, five five five, one two three, four five six seven"],
    ["In 2024 2025 2026, 5 kg, 16 GB, 12.5%, 23rd", "In 2024 2025 2026, 5 kg, 16 GB, 12.5%, 23rd"],
  ],
  links: [
    ["Read https://github.com/ankurphani/dobby.", "Read github.com link."],
    ["(see https://www.example.com/a?b=1)", "(see example.com link)"],
    ["Go to https://example.com, or github.com/a/b!", "Go to example.com link, or github.com link!"],
    ["Mail a@example.com or visit example.com.", "Mail a@example.com or visit example.com."],
    ["[the docs](https://a.com/b) here", "the docs here"],
    ["id ed8879f64f159571242fd87c2f3030c280ec1c32", "id a long ID"],
    ["internationalization_of_things", "internationalization_of_things"],
  ],
  marks: [
    ["Great 🎉👍🏽 → next ✅ done", "Great, next done"],
    ["Hi 👋! 1️⃣ 🇮🇳 100", "Hi! 1 100"],
    ["Works.[1][12] Yes [1]", "Works. Yes [1]"],
    ["## Title\n- **bold** and *it* `run`\n> quoted", "Title\nbold and it run\nquoted"],
    ["2 * 3 * 4, snake_case", "2 * 3 * 4, snake_case"],
    ["Before\n```js\nlet a = 1;\n```\nafter", "Before\n\nCode left out.\n\nafter"],
    ["e.g. this, i.e. that, etc. and more, etc. Next", "for example this, that is that, et cetera and more, et cetera. Next"],
    ["Pens, etc.", "Pens, et cetera."],
  ],
  "other languages keep their numbers": [["बैठक 28.12.2026 को 🎉 है।", "बैठक 28.12.2026 को है।"]],
};
for (const [name, pairs] of Object.entries(cases))
  test(name, () => {
    for (const [from, to] of pairs) assert.equal(cleanText(from), to);
  });

test("cleaned dates stay in one sentence", () => {
  assert.deepEqual(splitSentences(cleanText("Due 28.12.2026 at noon. Bye.")), ["Due 28 December 2026 at noon.", "Bye."]);
});
test("long, odd text is cleaned quickly", () => {
  for (const piece of ["1,", "1-", "a*", "[", "`", "a.", "**", "9 ", "https://", "a-", "$1", "1 – "]) {
    const start = performance.now();
    cleanText(piece.repeat(20_000));
    assert.ok(performance.now() - start < 500, `${piece}: ${performance.now() - start} ms`);
  }
});
