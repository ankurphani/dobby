"""The speech server on a spare port for tests/page.js, with a beep as its voice.
With REAL=1 it borrows the voice of the speech server that is already running."""

import json
import os
import sys
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent / "server"))
import numpy as np
from server import PORT, Server, load_token
from voice import to_wav


def beep(text):
    time.sleep(0.1)
    if "boom" in text:
        raise RuntimeError("test")
    return to_wav(np.sin(np.arange(24000) * 0.1) * 0.3, 24000)  # one second


def borrowed(text):
    request = urllib.request.Request(
        f"http://127.0.0.1:{PORT}/speak",
        json.dumps({"text": text}).encode(),
        {"Authorization": f"Bearer {load_token()}"},
    )
    with urllib.request.urlopen(request, timeout=60) as r:
        return r.read()


server = Server(("127.0.0.1", 0), "test-token")
server.synth = borrowed if os.environ.get("REAL") else beep
server.server_activate()
print(server.server_port, flush=True)
server.serve_forever()
