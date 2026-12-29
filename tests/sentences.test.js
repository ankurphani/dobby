import assert from "node:assert/strict";
import test from "node:test";
import { MAX_CHARS, splitSentences } from "../extension/sentences.js";

test("splits sentences and lines", () => {
  assert.deepEqual(splitSentences("One here. Two here!\n\nA heading\nThree?"),
    ["One here.", "Two here!", "A heading", "Three?"]);
});
test("keeps abbreviations and decimals together", () => {
  assert.deepEqual(splitSentences("Dr. Rao paid 3.5 dollars. She left."),
    ["Dr. Rao paid 3.5 dollars.", "She left."]);
});
test("a line ending in an abbreviation is not lost", () => {
  assert.deepEqual(splitSentences("Apples, pears, etc."), ["Apples, pears, etc."]);
});
test("cuts long sentences without losing words", () => {
  const long = Array.from({ length: 200 }, (_, i) => `word${i}${i % 9 ? "" : ","}`).join(" ");
  const pieces = splitSentences(long);
  assert.ok(pieces.length > 1 && pieces.every((p) => p.length <= MAX_CHARS));
  assert.equal(pieces.join(" "), long);
});
test("cuts text with no spaces", () => {
  assert.equal(splitSentences("a".repeat(600)).join("").length, 600);
});
test("skips pieces with nothing to say", () => {
  assert.deepEqual(splitSentences("---\n•\n  \nHello."), ["Hello."]);
});
test("keeps Hindi", () => {
  assert.deepEqual(splitSentences("नमस्ते दुनिया।"), ["नमस्ते दुनिया।"]);
});
