"""Dobby's speech server: text in, speech out, on this Mac only.

    GET  /                            -> the page that turns pasted text into an MP3
    GET  /health                      -> {"ok": true}
    POST /speak  {"text": "Hello."}   -> audio/wav
    POST /mp3?rate=24000  16-bit mono samples -> audio/mpeg

Any website can send requests to 127.0.0.1, so a request needs one of these:
- the secret token in extension/token.txt, as "Authorization: Bearer <token>". The file is
  made on the first run, and the extension reads it from its own folder, which web pages can't.
- to come from the server's own page. Browsers say so in Sec-Fetch-Site, which other
  websites can't fake, and the Host check stops a website whose name points at this Mac.
"""

import json
import os
import secrets
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from mp3 import to_mp3

HOST = "127.0.0.1"
PORT = int(os.environ.get("DOBBY_PORT", "47823"))
TOKEN_FILE = Path(__file__).parent.parent / "extension" / "token.txt"
MAX_CHARS = 600  # Chatterbox cuts speech off at about 40 s
MAX_BODY = 8192
MAX_AUDIO = 240_000_000  # bytes of samples in one MP3: about 80 minutes

# The page holds no secrets, so these need no token.
PAGE_FILES = {
    "/": (Path(__file__).parent / "page.html", "text/html; charset=utf-8"),
    "/page.js": (Path(__file__).parent / "page.js", "text/javascript; charset=utf-8"),
    **{
        f"/{name}": (Path(__file__).parent.parent / "extension" / name, "text/javascript; charset=utf-8")
        for name in ("clean.js", "sentences.js")
    },
}

# Only the page's own code runs, and no other site can show the page in a frame.
PAGE_POLICY = (
    "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; "
    "media-src blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
)


def load_token(path: Path = TOKEN_FILE) -> str:
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)  # only you can read it
    except FileExistsError:
        pass
    else:
        with os.fdopen(fd, "w") as f:
            f.write(secrets.token_urlsafe(32))
    token = path.read_text().strip()
    if not token:
        raise SystemExit(f"{path} is empty: delete it and start again")
    return token


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address, token: str):
        super().__init__(address, Handler, bind_and_activate=False)
        self.token = token
        self.synth = None  # text -> WAV bytes; set before activating
        self.server_bind()  # fail now if the port is taken, not after loading the model


class Handler(BaseHTTPRequestHandler):
    timeout = 30  # drop a client that stops sending

    def do_GET(self):
        if self.path in PAGE_FILES:
            file, kind = PAGE_FILES[self.path]
            return self._send(200, kind, file.read_bytes())
        if not self._authorized():
            return
        if self.path != "/health":
            return self._json(404, {"error": "not found"})
        self._json(200, {"ok": True})

    def do_POST(self):
        if not self._authorized():
            return
        url = urlsplit(self.path)
        if url.path == "/speak":
            self._speak()
        elif url.path == "/mp3":
            self._mp3(parse_qs(url.query))
        else:
            self._json(404, {"error": "not found"})

    def _speak(self):
        body = self._body(MAX_BODY)
        if body is None:
            return
        try:
            text = json.loads(body)["text"].strip()
        except (ValueError, KeyError, TypeError, AttributeError):
            return self._json(400, {"error": 'send JSON like {"text": "Hello."}'})
        if not any(c.isalnum() for c in text):
            return self._json(400, {"error": "nothing to say"})
        if len(text) > MAX_CHARS:
            return self._json(413, {"error": f"send at most {MAX_CHARS} characters at a time"})
        try:
            wav = self.server.synth(text)
        except Exception as e:  # keep serving: the next sentence may be fine
            print(f"Speech failed: {type(e).__name__}: {e}", flush=True)
            return self._json(500, {"error": "speech failed"})
        self._send(200, "audio/wav", wav)

    def _mp3(self, query: dict):
        rate = query.get("rate", [""])[0]
        if rate not in ("16000", "22050", "24000", "44100", "48000"):
            return self._json(400, {"error": "unsupported rate"})
        samples = self._body(MAX_AUDIO)
        if samples is None:
            return
        if not samples or len(samples) % 2:
            return self._json(400, {"error": "send 16-bit samples"})
        try:
            mp3 = to_mp3(samples, int(rate))
        except Exception as e:
            print(f"MP3 failed: {type(e).__name__}: {e}", flush=True)
            return self._json(500, {"error": "could not make the MP3"})
        self._send(200, "audio/mpeg", mp3)

    def _body(self, limit: int) -> bytes | None:
        """The request's body, or None after answering with an error."""
        try:
            length = int(self.headers.get("Content-Length", ""))
        except ValueError:
            return self._json(411, {"error": "Content-Length is required"})
        if not 0 <= length <= limit:
            return self._json(413, {"error": "request too large"})
        return self.rfile.read(length)

    def _from_own_page(self) -> bool:
        port = self.server.server_port
        return (
            self.headers.get("Sec-Fetch-Site") == "same-origin"
            and self.headers.get("Host") in (f"127.0.0.1:{port}", f"localhost:{port}")
        )

    def _authorized(self) -> bool:
        if self._from_own_page():
            return True
        sent = self.headers.get("Authorization", "").encode()
        if secrets.compare_digest(sent, f"Bearer {self.server.token}".encode()):
            return True
        self._json(401, {"error": "wrong or missing token"})
        return False

    def _json(self, status: int, body: dict):
        self._send(status, "application/json", json.dumps(body).encode())

    def _send(self, status: int, kind: str, body: bytes):
        try:
            self.send_response(status)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            if kind.startswith("text/html"):
                self.send_header("Content-Security-Policy", PAGE_POLICY)
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass  # the listener pressed Stop

    def log_message(self, *args):
        pass  # nothing about what you read is written down


def main():
    server = Server((HOST, PORT), load_token())
    print("Loading Chatterbox...", flush=True)
    from voice import Voice

    voice = Voice()
    server.synth = voice.wav
    server.server_activate()  # connections are refused until the voice is ready
    print(f"Ready on http://{HOST}:{PORT} ({voice.device}). Token: {TOKEN_FILE}", flush=True)
    print(f"Text to MP3: http://{HOST}:{PORT}/", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
