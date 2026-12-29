"""Starts and stops the installed speech server for the extension's settings page.

The browser runs this (through control.sh) for one message at a time, and only for Dobby's
own extension: install.sh registers it. Messages both ways are JSON after a 4-byte length.

    {"command": "status" | "start" | "stop"}  ->  {"state": "off" | "starting" | "on" | "other"}
                                                  or {"error": "..."}

"other" is a server that the installer didn't start, such as one running in a Terminal.
"""

import json
import os
import plistlib
import socket
import struct
import subprocess
import sys
import time
from pathlib import Path

LABEL = os.environ.get("DOBBY_LABEL", "local.dobby.server")
PLIST = Path.home() / "Library/LaunchAgents" / f"{LABEL}.plist"
DOMAIN = f"gui/{os.getuid()}"


def launchctl(*args) -> subprocess.CompletedProcess:
    return subprocess.run(["/bin/launchctl", *args], capture_output=True, text=True)


def loaded() -> bool:
    return launchctl("print", f"{DOMAIN}/{LABEL}").returncode == 0


def listening() -> bool:
    """The server only accepts connections once the voice is loaded."""
    with PLIST.open("rb") as f:
        port = int(plistlib.load(f)["EnvironmentVariables"]["DOBBY_PORT"])
    with socket.socket() as s:
        s.settimeout(1)
        return s.connect_ex(("127.0.0.1", port)) == 0


def state() -> str:
    if loaded():
        return "on" if listening() else "starting"
    return "other" if listening() else "off"


def start():
    if state() != "off":
        return
    done = launchctl("bootstrap", DOMAIN, str(PLIST))
    if done.returncode and not loaded():
        raise RuntimeError(done.stderr.strip() or "launchctl failed")


def stop():
    """Until the next login, or Start."""
    launchctl("bootout", f"{DOMAIN}/{LABEL}")
    for _ in range(40):  # it returns before the server is gone
        if not loaded():
            return
        time.sleep(0.25)
    raise RuntimeError("the server didn't stop")


def answer(message) -> dict:
    command = message.get("command") if isinstance(message, dict) else None
    try:
        if command == "start":
            start()
        elif command == "stop":
            stop()
        elif command != "status":
            return {"error": "unknown command"}
        return {"state": state()}
    except FileNotFoundError:
        return {"error": "Dobby's speech server isn't installed"}
    except Exception as e:
        return {"error": str(e)}


def main():
    head = sys.stdin.buffer.read(4)
    if len(head) < 4:
        return
    message = json.loads(sys.stdin.buffer.read(struct.unpack("=I", head)[0]))
    body = json.dumps(answer(message)).encode()
    sys.stdout.buffer.write(struct.pack("=I", len(body)) + body)
    sys.stdout.buffer.flush()


if __name__ == "__main__":
    main()
