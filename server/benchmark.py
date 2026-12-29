"""Can Chatterbox stay ahead of playback? Reads sample.txt through the running server.

    .venv/bin/python server/benchmark.py [group sizes in characters...]

Group size 0, the default, sends one sentence at a time (about a minute); otherwise neighbouring sentences are joined up
to that many characters (the first is always sent alone, so speech starts soon). Playback
is simulated: a gap is time spent waiting for a piece that isn't ready yet.
"""

import io
import json
import os
import subprocess
import sys
import time
import urllib.request
import wave
from pathlib import Path

from server import HOST, PORT, load_token

HERE = Path(__file__).parent
SPLIT = """
import { readFileSync } from "node:fs";
import { splitSentences } from "./extension/sentences.js";
console.log(JSON.stringify(splitSentences(readFileSync("server/sample.txt", "utf8"))));
"""


def sentences() -> list[str]:
    """Split exactly as the extension does."""
    run = subprocess.run(["node", "--input-type=module", "-e", SPLIT], cwd=HERE.parent,
                         check=True, capture_output=True, text=True)
    return json.loads(run.stdout)


def group(items: list[str], size: int) -> list[str]:
    out = items[:1]
    for i, item in enumerate(items[1:], 1):
        if i > 1 and len(out[-1]) + 1 + len(item) <= size:
            out[-1] += " " + item
        else:
            out.append(item)
    return out


def speak(text: str, token: str) -> tuple[float, float, bytes]:
    request = urllib.request.Request(f"http://{HOST}:{PORT}/speak", json.dumps({"text": text}).encode(),
                                     {"Authorization": f"Bearer {token}"})
    start = time.perf_counter()
    with urllib.request.urlopen(request, timeout=300) as r:
        wav = r.read()
    took = time.perf_counter() - start
    with wave.open(io.BytesIO(wav)) as f:
        return took, f.getnframes() / f.getframerate(), wav


def run(size: int, items: list[str], token: str, save: Path | None):
    pieces = group(items, size)
    clock = play_end = first = made = played = 0.0
    gaps, slower = [], 0
    for i, piece in enumerate(pieces):
        took, seconds, wav = speak(piece, token)
        if save:
            (save / f"{size}-{i:02}.wav").write_bytes(wav)
            (save / f"{size}-{i:02}.txt").write_text(piece)
        clock += took
        made += took
        played += seconds
        slower += took > seconds
        if i == 0:
            first = play_end = clock
        elif clock > play_end:
            gaps.append(clock - play_end)
            play_end = clock
        play_end += seconds
    print(f"group {size:>3}: {len(pieces):>2} pieces, first sound {first:.1f}s, "
          f"{made:.0f}s to make {played:.0f}s of speech ({made / played:.2f}x), "
          f"{slower} pieces slower than playback, "
          f"{len(gaps)} gaps, total {sum(gaps):.1f}s, longest {max(gaps, default=0):.1f}s", flush=True)


if __name__ == "__main__":
    save = Path(p) if (p := os.environ.get("SAVE_DIR")) else None
    items, token = sentences(), load_token()
    print(f"{sum(len(s.split()) for s in items)} words, {len(items)} sentences")
    for size in [int(a) for a in sys.argv[1:]] or [0]:
        run(size, items, token, save)
