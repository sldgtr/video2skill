# Workflow studio and model settings

From the repository root, run `node bin/video2skill.mjs studio --open`. On a headless system use `studio` without the flag and open the printed private link on that device. The studio binds to 127.0.0.1 on a random port. Stop it with Ctrl+C. The auto-open version also stops after an hour without API activity. Do not share the URL or expose the port.

1. Paste an article, use the file picker or choose a URL. Previewing an article URL requests that page. Use public, authorized material. A saved HTML file or pasted body works for dynamic pages. On proxy networks, the optional public DNS setting sends the hostname, without path or query, to Google DNS. Private IPs stay blocked. No cookies or login sessions are imported.
2. For uploaded video, choose local speech, an optional audio service or frame sampling. The file picker sends the file to the local server only. Browser uploads cannot discover sibling subtitle files. Use the CLI to pair a video with a sidecar. Uploads are limited to 512 MiB for video and 2 MiB for text. The studio accepts YouTube, Bilibili, Vimeo and public X video links via yt-dlp, plus direct MP4, MOV, MKV and WebM links via the built-in downloader. Use ffmpeg and ffprobe for frames.
3. Prepare a preview. Review the selected passages, any warning and every image. Focused selects procedural content, balanced includes neighbors and full considers all passages. All respect a text budget measured in UTF-16 code units. Whole risk and caution blocks can exceed the target. Counts exclude prompt overhead. A blank selection needs a larger budget or a shorter excerpt. IDs S1, S2 and so on refer to source passages. F1, F2 and so on refer to sampled frames or [public gallery images](learn.md#public-xtwitter-status-links). You can inspect local OCR and image measurements without sending the image to a model. Gallery mode keeps full text and uses the original article line for each image.
4. Download the local result now, copy the brief for another agent or open **Build workflow**. Enter an optional goal, for example “Keep only the Linux steps and list every point where I should stop.” The studio previews the planned request count. In [segmented mode](segments.md), each distinct image has its own transcription request and each chapter has a workflow request. A numeric value absent from the cited text or frame reading is flagged for confirmation. This literal check cannot detect every error or conversion. Without segmentation all images share one transcription request, followed by one workflow request. Unsegmented text alone uses one request. There is no automatic retry or provider fallback.
5. Open the references, verify observed values against the original and check the risk panel. Use **Test export in a temporary folder** there to rehearse document generation. Save SKILL.md and JSON together. The studio uses the default skill name `video-tutorial`. The original source may contain secrets even when the model input is masked.

### Local choices

- [Whisper setup](speech.md) covers Tiny, Base and Small, custom model directories and language selection. The first download needs Python 3.12 or uv and access to the model host.
- [Managed Qwen3-VL 2B](managed.md) uses a verified 1.55 GB model download plus a local llama-server. Both model and projector are checked before use. The temporary server stops after inference. See the managed model guide for runtime settings.
- Ollama must be running before installing its presets. Use Qwen3-VL for images, or Qwen2.5 0.5B / 1.5B for text only. For LM Studio or llama.cpp, start a compatible server and set the actual model ID. A loopback address alone cannot guarantee a third-party server stays offline.
- For many frames or long passages, check the model's context size. If a small model returns an invalid or truncated plan, reduce the budget and frame count, or export the local evidence instead.

### Provider configuration

`node bin/video2skill.mjs models` lists the current presets, default URLs, models and environment variable names. The UI pre-fills these values. Replace the model and base URL as needed. Use the API root without the operation suffix. Studio never reuses shell credentials. Enter keys separately for speech and workflow inference. A provider or URL change clears that field. The app does not save these keys to disk.

| Provider ID | API base | CLI key |
| --- | --- | --- |
| ollama | http://127.0.0.1:11434/v1 | Optional, Studio only |
| lmstudio | http://127.0.0.1:1234/v1 | Optional, Studio only |
| llama | http://127.0.0.1:8080/v1 | Optional, Studio only |
| openai | https://api.openai.com/v1 | OPENAI_API_KEY |
| anthropic | https://api.anthropic.com/v1 | ANTHROPIC_API_KEY |
| gemini | https://generativelanguage.googleapis.com/v1beta/openai | GEMINI_API_KEY |
| deepseek | https://api.deepseek.com | DEEPSEEK_API_KEY |
| qwen | https://dashscope.aliyuncs.com/compatible-mode/v1 | DASHSCOPE_API_KEY |
| openrouter | https://openrouter.ai/api/v1 | OPENROUTER_API_KEY |
| custom | Your OpenAI-compatible API root | VIDEO2SKILL_API_KEY |

Anthropic uses the native Messages API. Other inference servers need Chat Completions with optional image support. Endpoint overrides on cloud presets use the custom key. Model availability varies by region and account. Set credentials through your environment or secret manager, never in a URL or a command argument.

### CLI examples

~~~sh
node bin/video2skill.mjs examples/workflow-article.md --focus focused --format brief
node bin/video2skill.mjs guide.html --provider managed --goal "Keep the checks" --rehearse --out ./guide-skill
node bin/video2skill.mjs --article https://example.org/guide --format brief
node bin/video2skill.mjs lesson.mp4 --transcribe small --vision --frame-count 2 --provider managed --out ./review
node bin/video2skill.mjs verify ./review
~~~

Only add `--public-dns` to an article or direct video URL if you consent to the DNS request described above. `--frames` saves local PNG files for a skill. `--vision` creates separate temporary samples for model input. The flags can be used independently. [Speech APIs](speech-api.md) receive compressed audio if captions are missing. Selecting a remote provider authorizes the corresponding data transfer and may incur charges.

### MCP and the host agent

Start with [learn_tutorial](learn.md) for a single source. For a long job keep the same session and collect the ticket with `learn_result`. The defaults for this shortcut are independent of `VIDEO2SKILL_PROVIDER`. Set `VIDEO2SKILL_LEARN_LOCAL=1` and `VIDEO2SKILL_ALLOW_VISION=1` to enable managed visual learning for trusted clients.

All three existing tools remain available. A low-cost handoff uses the current agent for reasoning. Example arguments for `compile_transcript_to_skill`

~~~json
{"text":"# First run\n1. Open Settings.\n2. Select a language.\nVerify the menu changes.","article":true,"focus":"focused","briefOnly":true}
~~~

For a URL, pass `source` to `video_to_skill`. Add `article: true` for a web article. Relative paths are resolved inside the MCP process working directory. Local paths outside it, links and parent traversal are rejected. Start the process in a trusted project directory.

Optional features are disabled until the server operator configures them. `VIDEO2SKILL_WHISPER=small` enables local fallback for `transcribe: true`. `VIDEO2SKILL_PROVIDER=managed` enables `useModel: true`. A custom provider can use `VIDEO2SKILL_MODEL` and `VIDEO2SKILL_BASE_URL` plus the corresponding environment key. Images additionally require `VIDEO2SKILL_ALLOW_VISION=1` and `vision: true`. Only give these permissions to trusted clients. The MCP request cannot create a new destination, install models or provide keys. Remote audio APIs are CLI/Studio features. A server operator can opt into public DNS for learning with `VIDEO2SKILL_PUBLIC_DNS=1` or limit it to exact comma-separated hostnames with `VIDEO2SKILL_PUBLIC_DNS_HOSTS` alone.
