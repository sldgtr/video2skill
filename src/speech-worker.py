"""Small JSON worker for CPU speech recognition. Only 'install' may fetch files."""

import io
from itertools import chain
import json
import os
from pathlib import Path
import sys

MAX_SECONDS = 2 * 60 * 60
SAMPLE_RATE = 16000
MAX_PCM_BYTES = MAX_SECONDS * SAMPLE_RATE * 4  # mono float32


class SpeechError(Exception):
    """A message safe to return to the caller, without raw URLs or credentials."""


def model_directory(name, install):
    from faster_whisper.utils import download_model

    def complete(directory):
        # A missing tokenizer would make Whisper try to fetch one separately.
        return all((directory / file).is_file() for file in ("config.json", "model.bin", "tokenizer.json"))

    if not install and Path(name).is_absolute():
        directory = Path(name)
        if not complete(directory):
            raise SpeechError("Incomplete local model. Expected config.json, model.bin and tokenizer.json.")
        return directory, True
    if name not in ("tiny", "base", "small"):
        raise SpeechError("Unknown speech model.")
    try:
        cached = Path(download_model(name, local_files_only=True))
        if complete(cached):
            return cached, True
    except OSError:
        pass
    if not install:
        raise SpeechError(f"Whisper {name} is not cached. Run node bin/video2skill.mjs models pull whisper:{name}.")
    try:
        directory = Path(download_model(name, local_files_only=False))
    except Exception as error:
        raise SpeechError(
            f"Could not download Whisper {name}. Check the network, HF_ENDPOINT, HF_HUB_OFFLINE and cache space."
        ) from error
    if not complete(directory):
        raise SpeechError(f"Whisper {name} download is incomplete. Retry the installation.")
    return directory, False


def decode(filename):
    import av
    import numpy as np

    # PyAV ships with faster-whisper. Decode the open file in memory, denying
    # secondary protocol access by playlist demuxers and leaving no audio copy.
    pcm = io.BytesIO()
    resampler = av.AudioResampler(format="fltp", layout="mono", rate=SAMPLE_RATE)
    limit = "Speech recognition supports up to 2 hours of audio. Split the recording and retry."
    with open(filename, "rb") as source, av.open(source, options={"protocol_whitelist": "none", "format_whitelist": "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,wav"}) as media:
        if not media.streams.audio:
            raise SpeechError("No audio track found in the video.")
        track = media.streams.audio[0]
        if track.duration is not None and track.time_base and track.duration * track.time_base > MAX_SECONDS:
            raise SpeechError(limit)
        # The declared duration can be missing or wrong. Bound decoded bytes too.
        for frame in chain(media.decode(audio=0), [None]):
            if frame is not None and (not frame.sample_rate or frame.samples > MAX_SECONDS * frame.sample_rate):
                raise SpeechError(limit)
            for sample in resampler.resample(frame):
                if pcm.tell() + sample.samples * 4 > MAX_PCM_BYTES:
                    raise SpeechError(limit)
                pcm.write(sample.to_ndarray())
    audio = np.frombuffer(pcm.getbuffer(), dtype=np.float32)
    if not audio.size or not audio.any():
        raise SpeechError("No speech detected. The audio track is empty or silent.")
    return audio


def main(mode, name, *args):
    if mode not in ("install", "transcribe"):
        raise SpeechError("Unknown speech worker operation.")
    if mode == "transcribe":
        os.environ["HF_HUB_OFFLINE"] = "1"
        os.environ["TRANSFORMERS_OFFLINE"] = "1"
    from faster_whisper import WhisperModel

    directory, cached = model_directory(name, mode == "install")
    if mode == "transcribe":
        filename, language = args
        try:
            audio = decode(filename)
        except (OSError, ValueError) as error:
            raise SpeechError("Cannot decode the audio track. Check the file and codec.") from error
    model = WhisperModel(
        str(directory), device="cpu", compute_type="int8", local_files_only=True,
        cpu_threads=min(4, os.cpu_count() or 1),
    )
    if mode == "install":
        return {"cached": cached}
    segments, _ = model.transcribe(
        audio, language=language or None, beam_size=3, word_timestamps=True,
        vad_filter=True, condition_on_previous_text=False,
    )
    return [
        {"text": s.text.strip(), "startSec": round(s.start, 3), "endSec": round(s.end, 3)}
        for s in segments if s.text.strip()
    ]


if __name__ == "__main__":
    try:
        print(json.dumps(main(*sys.argv[1:]), allow_nan=False))
    except ImportError:
        sys.exit("Speech runtime is incomplete. Reinstall or check VIDEO2SKILL_PYTHON.")
    except SpeechError as error:
        sys.exit(f"Local speech recognition failed: {error}")
    except Exception:
        sys.exit("Local speech recognition failed. Check the model files, language code and available memory.")
