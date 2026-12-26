# Transcribe a tutorial with a speech API

video2skill checks for captions first. With `--speech-provider`, a video missing captions triggers one multipart audio upload. The selected service receives speech and may charge for it. Use a recording you have permission to share. See [local transcription](speech.md) for an offline option.

Run from the checkout with Node.js 20+, FFprobe and FFmpeg built with `libmp3lame`. Use a fresh output directory for each command.

```sh
node bin/video2skill.mjs tutorial.mp4 --speech-provider openai --language en --out ./openai-review
node bin/video2skill.mjs tutorial.mp4 --speech-provider groq --speech-model whisper-large-v3-turbo --out ./groq-review
node bin/video2skill.mjs tutorial.mp4 --speech-provider custom --speech-base-url http://127.0.0.1:8000/v1 --speech-model my-model --out ./custom-review
```

| Provider | Default model | API key environment variable | Timing |
| --- | --- | --- | --- |
| [OpenAI](https://developers.openai.com/api/docs/guides/speech-to-text) | `gpt-transcribe` | `OPENAI_API_KEY` | Plain JSON has no segment times |
| [Groq](https://console.groq.com/docs/speech-to-text) | `whisper-large-v3-turbo` | `GROQ_API_KEY` | Requests segment times with `verbose_json` |
| Custom | Supply a model and base URL | `VIDEO2SKILL_SPEECH_API_KEY` | Uses valid segments if returned |

Use a two-letter language code or omit `--language` for automatic detection. The client appends `/audio/transcriptions` to the base URL. Remote endpoints require HTTPS and a key. Loopback servers can run without authentication. Overriding a preset URL selects the separate custom speech key. Keep credentials out of URLs. Speech settings are independent of `--provider`, which controls workflow review.

The client extracts the first audio track as a mono 16 kHz MP3 in memory. It removes video, subtitles, chapters and source metadata. It waits for extraction to finish, uploads `audio.mp3` once and skips automatic retries. Long plain transcripts are grouped at sentence boundaries. Missing or implausible timestamps stay unknown.

The local limits are 8 GiB per input video, 60 minutes and 24 MB of encoded audio. Split longer recordings before use. Supported video containers include MP4, MOV, MKV and WebM.
