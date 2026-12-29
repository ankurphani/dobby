"""The start/stop helper's checks. launchctl is faked: nothing on this Mac is started."""

import json
import plistlib
import socket
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import control


class ControlTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.socket = socket.socket()
        self.addCleanup(self.socket.close)
        self.socket.bind(("127.0.0.1", 0))
        plist = Path(folder.name) / "test.plist"
        plist.write_bytes(plistlib.dumps({"EnvironmentVariables": {"DOBBY_PORT": str(self.socket.getsockname()[1])}}))
        self.loaded, self.calls, self.broken = False, [], False
        for name, value in (("PLIST", plist), ("launchctl", self.launchctl)):
            patch = mock.patch.object(control, name, value)
            patch.start()
            self.addCleanup(patch.stop)

    def launchctl(self, command, *args):
        if command == "print":
            return SimpleNamespace(returncode=0 if self.loaded else 113)
        self.calls.append(command)
        if self.broken:
            return SimpleNamespace(returncode=5, stderr="Input/output error\n")
        self.loaded = command == "bootstrap"
        return SimpleNamespace(returncode=0, stderr="")

    def test_start_and_stop(self):
        self.assertEqual(control.answer({"command": "status"}), {"state": "off"})
        self.assertEqual(control.answer({"command": "start"}), {"state": "starting"})
        self.assertEqual(control.answer({"command": "start"}), {"state": "starting"})
        self.socket.listen()
        self.assertEqual(control.answer({"command": "status"}), {"state": "on"})
        self.assertEqual(self.calls, ["bootstrap"])  # once
        self.socket.close()
        self.assertEqual(control.answer({"command": "stop"}), {"state": "off"})

    def test_leaves_another_server_alone(self):
        self.socket.listen()
        self.assertEqual(control.answer({"command": "status"}), {"state": "other"})
        self.assertEqual(control.answer({"command": "start"}), {"state": "other"})
        self.assertEqual(self.calls, [])

    def test_errors(self):
        self.broken = True
        self.assertEqual(control.answer({"command": "start"}), {"error": "Input/output error"})
        for bad in ("start", None, {"a": 1}, {"command": "rm"}, {"command": ["start"]}):
            self.assertEqual(control.answer(bad), {"error": "unknown command"})
        with mock.patch.object(control, "PLIST", Path("/nowhere.plist")):
            self.assertIn("isn't installed", control.answer({"command": "status"})["error"])

    def test_the_browsers_format(self):
        body = json.dumps({"command": "nonsense"}).encode()
        out = subprocess.run([sys.executable, control.__file__], input=struct.pack("=I", len(body)) + body, capture_output=True).stdout
        self.assertEqual(struct.unpack("=I", out[:4])[0], len(out) - 4)
        self.assertEqual(json.loads(out[4:]), {"error": "unknown command"})


if __name__ == "__main__":
    unittest.main()
