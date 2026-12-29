// A temporary copy of the extension that talks to another port, so tests never reach a
// speech server that is really running.
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export function copyExtension(port, token = "test-token") {
  const copy = join(mkdtempSync(join(tmpdir(), "dobby-")), "extension");
  cpSync(fileURLToPath(new URL("../extension", import.meta.url)), copy, { recursive: true });
  writeFileSync(join(copy, "token.txt"), token);
  const file = join(copy, "background.js");
  const source = readFileSync(file, "utf8");
  if (!source.includes(":47823")) throw new Error("the server address in background.js changed");
  writeFileSync(file, source.replace(":47823", `:${port}`));
  return copy;
}

const RATE = 8000;
export function silentWav(seconds) {
  const data = Buffer.alloc(RATE * 2 * seconds);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0); head.writeUInt32LE(36 + data.length, 4); head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(RATE, 24); head.writeUInt32LE(RATE * 2, 28);
  head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
  head.write("data", 36); head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}
