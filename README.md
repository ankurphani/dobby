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

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose the `extension` folder.

It works right away in tabs that are already open. Brave works the same way
(`brave://extensions`).

After changing the code, click the reload icon on the extension's card.

## Speech server

Chatterbox Turbo, running on this Mac (English only). To set it up once:

```bash
uv venv --python 3.11 .venv
uv pip install --python .venv/bin/python -r server/requirements.txt
uv pip install --python .venv/bin/python --no-deps chatterbox-tts==0.1.7
```

To start it (Ctrl+C stops it):

```bash
.venv/bin/python server/server.py
```

The first start downloads the model (about 4 GB) if it isn't on this Mac yet. The server
listens only on `127.0.0.1:47823`, and answers only its own page and
requests with the secret token it saves in `extension/token.txt`, where the extension finds it. It doesn't log what it reads.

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
