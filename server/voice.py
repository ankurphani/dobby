"""Chatterbox Turbo: English text -> speech, on this Mac's GPU."""

import io
import threading
import wave

import numpy as np

REPO = "ResembleAI/chatterbox-turbo"


class Voice:
    def __init__(self):
        import torch
        from chatterbox.models.s3gen import flow_matching
        from chatterbox.models.t3 import t3
        from chatterbox.tts_turbo import ChatterboxTurboTTS

        # Silence the progress bars it prints for every sentence.
        t3.tqdm = flow_matching.tqdm = lambda it, *a, **k: it
        flow_matching.print = lambda *a, **k: None

        self.device = "mps" if torch.backends.mps.is_available() else "cpu"
        self._lock = threading.Lock()  # one sentence at a time: the GPU is slower shared
        self._calls = 0
        self.model = ChatterboxTurboTTS.from_local(model_dir(), self.device)
        self.wav("Hello.")  # the first call is slow; pay for it now

    def wav(self, text: str) -> bytes:
        with self._lock:
            audio = self.model.generate(text).squeeze(0).detach().cpu().numpy()
            self._calls += 1
            if self.device == "mps" and self._calls % 20 == 0:
                import torch

                torch.mps.empty_cache()  # it only grows otherwise
        return to_wav(audio, self.model.sr)


def model_dir() -> str:
    """The downloaded model. Goes online only if it isn't on this Mac yet (~4 GB)."""
    from huggingface_hub import snapshot_download
    from huggingface_hub.errors import LocalEntryNotFoundError

    files = ["*.safetensors", "*.json", "*.txt", "*.pt"]
    try:
        return snapshot_download(REPO, allow_patterns=files, local_files_only=True)
    except LocalEntryNotFoundError:
        print("Downloading the Chatterbox Turbo model (about 4 GB)...", flush=True)
        return snapshot_download(REPO, allow_patterns=files)


def to_wav(audio: np.ndarray, rate: int) -> bytes:
    samples = (np.clip(audio, -1, 1) * 32767).astype("<i2")
    out = io.BytesIO()
    with wave.open(out, "wb") as f:
        f.setnchannels(1)
        f.setsampwidth(2)
        f.setframerate(rate)
        f.writeframes(samples.tobytes())
    return out.getvalue()
