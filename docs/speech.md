# Transcribe a local tutorial

Use a local MP4, MKV, MOV or WebM file with spoken instructions. Run the following commands from the repository root with Node.js 20+ and either [uv](https://docs.astral.sh/uv/) or Python 3.12 on your PATH. Use a fresh output directory.

```sh
node bin/video2skill.mjs models
node bin/video2skill.mjs models pull whisper:small
node bin/video2skill.mjs tutorial.mp4 --transcribe small --language en --out ./lesson
```

The pull command prepares a private Python environment, installs faster-whisper, reuses a complete cached model when available and checks that it loads on the CPU. The first pull can download Python through uv, Python packages and the selected model. It leaves system Python packages alone. The bundled PyAV decoder handles audio without a separate ffmpeg installation.

| Model | Approximate model download | When to use it |
| --- | ---: | --- |
| `tiny` | 75 MB | Quick trial on a slower CPU |
| `base` | 145 MB | Smaller download for everyday clips |
| `small` | 485 MB | Starting point for multilingual tutorials |

To switch models, change both `whisper:small` and `--transcribe small` to the matching name. The environment and temporary working memory need additional space.

Video2Skill uses existing captions first. To test speech recognition, choose a clip without matching subtitle files beside it. Omit `--language en` for automatic detection, or supply a language code such as `zh` or `fr`. Review the timestamps and instructions in `lesson/SKILL.md` and `lesson/recipe.json`, especially names and spoken commands.

## Work offline

Once the runtime and model are installed, local recognition runs on the CPU in offline mode. The worker reads the first audio track in memory and never downloads missing models during transcription. You can disconnect after the pull and repeat the last command with a different output directory.

| Environment variable | Purpose |
| --- | --- |
| `VIDEO2SKILL_SPEECH_HOME` | Override the runtime directory, which defaults to `~/.video2skill/speech`. The virtual environment lives under `venv`. |
| `VIDEO2SKILL_PYTHON` | Point to a trusted Python executable with faster-whisper already installed. This skips automatic environment setup. |
| `HF_HOME` | Choose a Hugging Face cache location. Use the same setting for installation and transcription. Existing Hub cache overrides still apply. |
| `HF_ENDPOINT` | Select a trusted Hugging Face compatible endpoint before pulling. The default public models come from Systran on Hugging Face. |
| `HF_HUB_OFFLINE` | Set to `1` to require a cached model even during a pull. Python package setup may still need network access. |

For a machine with a preinstalled runtime and a local CTranslate2 Whisper model, use the absolute directory containing `model.bin`, `config.json`, `tokenizer.json` and the model vocabulary. Replace the example paths with your own.

```sh
export VIDEO2SKILL_PYTHON="/opt/speech/bin/python"
node bin/video2skill.mjs tutorial.mp4 --transcribe "/opt/models/whisper-small" --out ./offline-lesson
```

The equivalent in PowerShell is

```powershell
$env:VIDEO2SKILL_PYTHON = 'C:\speech\Scripts\python.exe'
node bin/video2skill.mjs tutorial.mp4 --transcribe 'C:\models\whisper-small' --out .\offline-lesson
```

## Troubleshooting

- **Model missing** — Check the selected name and cache location, then rerun the pull command. If the model needs downloading, check network access, the configured endpoint and whether `HF_HUB_OFFLINE` is set.
- **No audio or speech** — Confirm that the first audio track contains audible speech. A transcript or matching subtitle file also works.
- **Long recordings** — Split recordings into parts of at most two hours each. The worker checks both the declared duration and decoded mono audio at 16 kHz, limiting the raw audio buffer to about 440 MiB. Model inference needs additional memory. Split further if a slow CPU hits the one-hour worker timeout.
