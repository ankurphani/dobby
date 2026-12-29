"""The server's checks, with a fake voice: no model, no GPU."""

import io
import json
import stat
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
import wave
from pathlib import Path

import numpy as np
import soundfile

from mp3 import to_mp3
from server import MAX_BODY, MAX_CHARS, Server, load_token
from voice import to_wav


class ServerTest(unittest.TestCase):
    def setUp(self):
        self.said = []
        self.server = Server(("127.0.0.1", 0), "secret")
        self.server.synth = self.synth
        self.server.server_activate()
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def synth(self, text):
        if text == "boom":
            raise RuntimeError("gpu")
        self.said.append(text)
        return b"RIFFfake"

    def call(self, path, body=None, token="secret", headers={}):
        request = urllib.request.Request(f"http://127.0.0.1:{self.server.server_port}{path}", data=body, headers=headers)
        if token is not None:
            request.add_header("Authorization", f"Bearer {token}")
        try:
            with urllib.request.urlopen(request, timeout=5) as r:
                return r.status, r.headers, r.read()
        except urllib.error.HTTPError as e:
            with e:
                return e.code, e.headers, e.read()

    def speak(self, text, **kw):
        return self.call("/speak", json.dumps({"text": text}).encode(), **kw)

    def test_speaks(self):
        status, headers, body = self.speak(" Hello. ")
        self.assertEqual((status, headers["Content-Type"], body), (200, "audio/wav", b"RIFFfake"))
        self.assertEqual(self.said, ["Hello."])

    def test_needs_the_token(self):
        for token in (None, "", "wrong", "sécret"):
            self.assertEqual(self.speak("Hello.", token=token)[0], 401)
            self.assertEqual(self.call("/health", token=token)[0], 401)
        self.assertEqual(self.said, [])

    def test_web_pages_get_no_cors_permission(self):
        self.assertIsNone(self.speak("Hello.")[1]["Access-Control-Allow-Origin"])

    def test_page_loads_without_the_token(self):
        for path in ("/", "/page.js", "/clean.js", "/sentences.js"):
            status, headers, body = self.call(path, token=None)
            self.assertEqual(status, 200)
            self.assertNotIn(b"secret", body)
        self.assertIn("frame-ancestors 'none'", self.call("/", token=None)[1]["Content-Security-Policy"])
        self.assertEqual(self.call("/token.txt", token=None)[0], 401)

    def test_only_its_own_page_needs_no_token(self):
        port = self.server.server_port
        cases = [
            ("same-origin", f"127.0.0.1:{port}", 200),
            ("same-origin", f"localhost:{port}", 200),
            ("same-origin", f"evil.example:{port}", 401),  # a name pointed at this Mac
            ("cross-site", f"127.0.0.1:{port}", 401),
            ("same-site", f"localhost:{port}", 401),  # another program's page on this Mac
            ("none", f"127.0.0.1:{port}", 401),
        ]
        for site, host, expected in cases:
            headers = {"Sec-Fetch-Site": site, "Host": host}
            self.assertEqual(self.speak("Hi.", token=None, headers=headers)[0], expected, (site, host))
        self.assertEqual(self.said, ["Hi.", "Hi."])

    def test_mp3(self):
        status, headers, body = self.call("/mp3?rate=24000", bytes(48000))
        self.assertEqual((status, headers["Content-Type"]), (200, "audio/mpeg"))
        self.assertEqual(soundfile.info(io.BytesIO(body)).format, "MP3")
        self.assertEqual(self.call("/mp3?rate=24000", bytes(48000), token=None)[0], 401)
        for path, bad in (("/mp3", b"00"), ("/mp3?rate=9", b"00"), ("/mp3?rate=24000", b""), ("/mp3?rate=24000", b"000")):
            self.assertEqual(self.call(path, bad)[0], 400, (path, bad))

    def test_health_and_unknown_paths(self):
        self.assertEqual(self.call("/health")[0], 200)
        self.assertEqual(self.call("/other")[0], 404)
        self.assertEqual(self.call("/other", b"{}")[0], 404)

    def test_bad_requests(self):
        for body in (b"", b"nope", b"[]", b"{}", b'{"text": 5}', b'{"text": " -- "}', b"\xff"):
            self.assertEqual(self.call("/speak", body)[0], 400, body)
        self.assertEqual(self.speak("a" * (MAX_CHARS + 1))[0], 413)
        self.assertEqual(self.call("/speak", b"a" * (MAX_BODY + 1))[0], 413)
        self.assertEqual(self.said, [])

    def test_survives_a_failed_sentence(self):
        self.assertEqual(self.speak("boom")[0], 500)
        self.assertEqual(self.speak("Still here.")[0], 200)


class TokenTest(unittest.TestCase):
    def test_token_is_private_and_kept(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / ".token"
            token = load_token(path)
            self.assertGreaterEqual(len(token), 40)
            self.assertEqual(load_token(path), token)
            self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)


class WavTest(unittest.TestCase):
    def test_wav(self):
        with wave.open(io.BytesIO(to_wav(np.array([0, 1, -2], np.float32), 24000))) as f:
            self.assertEqual((f.getframerate(), f.getnchannels(), f.getnframes()), (24000, 1, 3))
            self.assertEqual(np.frombuffer(f.readframes(3), "<i2").tolist(), [0, 32767, -32767])


class Mp3Test(unittest.TestCase):
    def test_same_length_and_sound(self):
        tone = np.sin(np.arange(24000 * 3) * 2 * np.pi * 440 / 24000) * 0.5
        audio, rate = soundfile.read(io.BytesIO(to_mp3((tone * 32767).astype("<i2").tobytes(), 24000)))
        self.assertEqual(rate, 24000)
        self.assertAlmostEqual(len(audio) / rate, 3, delta=0.1)
        self.assertEqual(np.argmax(np.abs(np.fft.rfft(audio[: rate * 2]))) / 2, 440)


if __name__ == "__main__":
    unittest.main()
