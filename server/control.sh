#!/bin/sh
# What the browser runs for the settings page. See control.py.
here="$(cd "$(dirname "$0")" && pwd)"
exec "$here/../.venv/bin/python" "$here/control.py"
