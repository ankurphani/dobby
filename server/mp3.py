"""16-bit mono samples -> MP3."""

import io

import numpy as np
import soundfile


def to_mp3(samples: bytes, rate: int) -> bytes:
    audio = np.frombuffer(samples, "<i2")
    out = io.BytesIO()
    with soundfile.SoundFile(out, "w", samplerate=rate, channels=1, format="MP3", subtype="MPEG_LAYER_III") as f:
        for start in range(0, len(audio), rate):  # a second at a time
            f.write(audio[start : start + rate])
    return out.getvalue()
