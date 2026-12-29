# Dobby

A Chrome extension that reads highlighted text aloud. Highlight text on any page, click
**Read**. While it reads, **Pause** and **Resume** as often as you like, or click **Stop** to
end it. In the Chatterbox voice, Resume goes on from the same spot; the browser's own voice
starts the sentence again.

Highlighting only shows the button. Nothing is read, or sent anywhere, until you click it.

It reads in the Chatterbox voice while the speech server below is running. When it isn't,
the browser's own voice reads instead, and the button says **Stop (basic voice)**. Hindi,
Bengali and other non-Latin text always uses the browser's voice.

## Install

You need a Mac with Apple silicon (M1 or later) and about 7 GB of free disk space.

1. Paste this into Terminal. It installs Chatterbox if it isn't there yet, downloads the
   voice (about 4 GB, only once), and starts the speech server now and whenever you log in:

   ```bash
   curl -fsSL https://raw.githubusercontent.com/ankurphani/dobby/main/install.sh | bash
   ```

2. Open `chrome://extensions` (Brave: `brave://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked** and choose the `extension` folder inside `Dobby` in your home folder.

It works right away in tabs that are already open.

To update, run the same command again, then click the reload icon on the extension's card.
To uninstall:

```bash
bash ~/Dobby/install.sh --uninstall
```

On other computers, download this repository and do steps 2 and 3 with its `extension`
folder: Dobby then reads in the browser's own voice.

## Speech server

Chatterbox Turbo, running on this Mac (English only). It listens only on `127.0.0.1:47823`,
and answers only its own page and requests with the secret token it saves in
`extension/token.txt`, where the extension finds it. It doesn't log what it reads.

The installed one stays loaded, using about 4 GB of memory, so that reading starts at once.
Its messages are in `~/Dobby/server.log`.

To run it from a checkout instead, set it up once:

```bash
uv venv --python 3.11 .venv
uv pip install --python .venv/bin/python -r server/requirements.txt
uv pip install --python .venv/bin/python --no-deps chatterbox-tts==0.1.7
```

Then start it (Ctrl+C stops it). Only one server can run at a time, and the browser has to
load the `extension` folder of the same copy, because of the token:

```bash
.venv/bin/python server/server.py
```

## Text to MP3

While the speech server runs, open <http://127.0.0.1:47823/>, paste text, click **Make MP3**,
then **Download MP3**. It uses the same Chatterbox voice (English only), takes up to
12,000 words at a time, and nothing leaves this Mac.

## Speed

To measure the speech server's speed while it runs:

```bash
.venv/bin/python server/benchmark.py
```

## Test

```bash
npm install
npx playwright install chromium
npm test                # sentence splitting
npm run test:browser    # the extension in Chromium, silently, with a fake speech server
node tests/page.js      # the Text to MP3 page, with a beep as its voice (REAL=1: the real voice)
REAL=1 node tests/long.js    # one long reading through the running speech server
BROWSER_PATH="/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" npm run test:browser    # in Brave
(cd server && ../.venv/bin/python -m unittest)    # the speech server's checks
```
