# video2skill

[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-sldgtr-video2skill-40ffb814/badge.svg)](https://www.tensorblock.co/mcp/servers/github-sldgtr-video2skill-40ffb814)

[![CI](https://github.com/sldgtr/video2skill/actions/workflows/ci.yml/badge.svg)](https://github.com/sldgtr/video2skill/actions/workflows/ci.yml)

[简体中文](./README.zh-CN.md)

**[Try the browser demo](https://sldgtr.github.io/video2skill/)** · Paste captions or an article, inspect the evidence and download SKILL.md. Text stays in your browser. No sign-in or installation.

**[Download v1.3.0](https://github.com/sldgtr/video2skill/releases/download/v1.3.0/video2skill-1.3.0.zip)** · Extract the ZIP and run `node bin/video2skill.mjs studio --open` with Node.js 20+.

![Local studio reading the selection mode and character limit from a silent recording](./assets/studio-result.png)

**One frame, no transcript.** In this [12-second screen recording](https://github.com/sldgtr/video2skill/releases/download/v1.1.0/silent-studio.mp4), a local Qwen3-VL 2B model read `Focused` and `450` from the [frame at 6.18 seconds](./assets/silent-input.png). Compare those values with the generated steps. One frame cannot establish the order of clicks. [Reproduce the test](docs/silent-demo.md).

Turn tutorial articles, videos and captions into a reusable checklist with source lines or timestamps. Start with local extraction. Add speech recognition, screenshots and a model when you need them.

[Sample captions](examples/demo-tutorial.vtt) → [Generated SKILL.md](examples/demo-skill/SKILL.md) · [JSON recipe](examples/demo-skill/recipe.json)

## Run from source with Node.js 20+ (no npm install required)

~~~sh
git clone --depth 1 https://github.com/sldgtr/video2skill.git
cd video2skill
node bin/video2skill.mjs --demo --out ./demo-skill
~~~


Open `demo-skill/SKILL.md` and compare it with `demo-skill/recipe.json`. The bundled lesson checks a Node module before a commit. These lines come from the generated runbook.

```md
3. ` node --check index.mjs ` (3s)
4. ` Fix any syntax errors before continuing. ` (6s)
5. ` Run the tests ` (8s)
6. ` node --test ` (8s)
```

The demo runs offline. Use a fresh output directory each time to avoid overwriting files.

## Learn a tutorial from this checkout

Try these commands in the extracted v1.3.0 ZIP or in a checkout. The first two create and verify a skill from a local article. The third checks the copy-and-compare example in a temporary directory.

~~~sh
node bin/video2skill.mjs learn examples/workflow-article.md --mode host --out first-lesson
node bin/video2skill.mjs verify first-lesson
node bin/video2skill.mjs learn examples/practice/pass.md --mode host --practice --out copy-check
~~~

Try a [local video or public link](docs/learn.md) with `learn`. It follows [changes on screen](docs/frames.md) and [groups evidence by chapter](docs/segments.md). A short clip may have no captions. To read the screen, install FFmpeg and the [local vision model](docs/managed.md). The [practice check](docs/practice.md) uses fixed file operations in temporary storage. It never launches a tutorial script.

### Public X and Twitter links

For a known video, use the `/video/1` URL or set `kind: "video"` in MCP. These go directly to yt-dlp.

For a plain status URL, [allow FxTwitter lookup](docs/learn.md#public-xtwitter-status-links) with `--x-posts` in CLI or `VIDEO2SKILL_X_POSTS=1` on your MCP server. Studio asks for consent in **Web article** mode. FxTwitter receives the public author and post ID without tracking parameters. Paste the text instead for private material.

The reader keeps the article, gallery links and embedded media references in order. Check the images yourself. For silent videos, compare the cited frames before drawing conclusions about intent or success.

[Watch a 13-second recording](assets/source-practice.gif) of the [missing-directory example](examples/practice/repair.md). The original fails at the copy. The revised tutorial creates the directory first, passes the same comparison and downloads separately.

## Local studio

After cloning, run **`npm run studio`** or `node bin/video2skill.mjs studio --open`. No npm install. Switch between English and Chinese. Open an article, subtitles, a video or a public URL. Inspect the shorter brief and warnings before you send anything to a model. You can export without a key.

~~~sh
node bin/video2skill.mjs examples/workflow-article.md --focus focused --format brief
node bin/video2skill.mjs examples/workflow-article.md --rehearse --out ./article-skill
node bin/video2skill.mjs verify ./article-skill
~~~

**Model settings** lets you download local models or enter a provider, model name, API key and base URL. Speech and workflow analysis have separate controls. Remote calls can cost money. [Studio, privacy and MCP options](docs/workflow.md) · [Speech](docs/speech.md) · [Audio APIs](docs/speech-api.md) · [Local vision](docs/managed.md) · [Verification](docs/verification.md)

To try a recording without captions, choose **Models → Local models** and install Whisper Small and Qwen3-VL 2B. Whisper needs uv or Python 3.12. The vision model needs a compatible llama-server. Install ffmpeg and ffprobe to sample frames. Select a video, preview the transcript and frames, then build a workflow. Review each source citation and unresolved question.

## When a command spans two captions

The preview keeps both timecodes and asks you to review the split. A bare `node --check` followed by a relative JavaScript filename within one second is a candidate. Quoted paths can contain spaces. In the local studio, click the first step ID to compare the decoded caption with the parsed filename. The JSON stores both in `continuation.path`.

A supported command with an open quote, unmatched backtick or trailing unescaped backslash can also trigger a note after a longer pause. No command is joined or run. These hints cover common cases, not every shell grammar. [Try the small fixture](examples/split-check.vtt). Thanks to [OBSIDIAN Studio](https://dev.to/obsidianstudio/comment/41kn6) for the boundary and path suggestions.

![Offline CLI demo with captions and generated steps](./assets/demo.gif)

## Bring a tutorial

```sh
node bin/video2skill.mjs "https://www.youtube.com/watch?v=VIDEO_ID" --skill-dir ./check-module
node bin/video2skill.mjs lesson.vtt --format json
node bin/video2skill.mjs lesson.srt --format json --out recipe.json
node bin/video2skill.mjs clip.mp4 --frames --out ./clip-skill
node bin/video2skill.mjs lesson.vtt --format agents-md > runbook.md
```

- **Subtitles** – WebVTT, SRT, YouTube JSON3 and Bilibili BCC. English and Chinese cues are kept in their original language.
- **Local video** – For `clip.mp4`, exact matches like `clip.vtt` come first, followed by language and caption variants like `clip.en.srt` or `clip.zh-Hans.forced.srt`. A longer video name takes priority, so `clip.en.mp4` gets `clip.en.srt` if both videos exist. MKV, MOV and WebM also work. When no captions exist, opt in to local speech with `--transcribe small`. Add `--vision --provider managed` to read selected screens. Model weights are separate downloads.
- **URLs** – Install yt-dlp on PATH for Bilibili, Vimeo and other supported sites. When yt-dlp is missing, YouTube links use Node fetch with a 15-second budget. Consent screens, private videos and unavailable caption tracks can limit results. Missing captions produce a warning and a metadata-only draft when metadata is available.
- **Frames** – Opt in with `--frames`. This requires ffmpeg and uses yt-dlp for supported video platforms. Direct video file links use the built-in downloader (512 MiB limit). The HTTP fallback skips frames.

The default destination is `./video-skill`. Use a lowercase, hyphenated directory name for a matching skill name. JSON and agents-md go to stdout unless you pass `--out`. Review the Markdown fragment before pasting it into AGENTS.md or CLAUDE.md.

## Connect an agent

```sh
node bin/video2skill.mjs setup --agent codex
node bin/video2skill.mjs setup --agent codex --apply --skill
```

The first command previews paths and the launch command. `--apply` backs up existing files beside the originals before changing them. `--skill` also installs the [guide](./skills/video2skill/SKILL.md). Use `--agent all` to target all six default locations. JSON configs must be strict JSON. A conflicting Codex entry needs manual review. To undo changes, restore each reported backup and remove only newly created entries or files.

| Client | Agent | User configuration |
|---|---|---|
| Codex | `codex` | `~/.codex/config.toml` |
| Claude Code | `claude` | `~/.claude.json` |
| Cursor | `cursor` | `~/.cursor/mcp.json` |
| Gemini CLI | `gemini` | `~/.gemini/settings.json` |
| Windsurf | `windsurf` | `~/.codeium/windsurf/mcp_config.json` |
| OpenCode | `opencode` | `~/.config/opencode/opencode.json` |

For Antigravity CLI and DeepSeek Harness, choose `--agent antigravity` or `--agent dsh` explicitly. [Client setup and rollback](docs/clients.md) covers the desktop profile distinction and optional local model flags. After connecting, try asking **“Learn tutorial.mp4 and keep the settings, timestamps and evidence for review.”**

Setup records absolute paths to Node and this checkout. Keep both in place. For a custom stdio client, run Node with the absolute path to `bin/video2skill-mcp.mjs`.

| Tool | Arguments | Result |
|---|---|---|
| `learn_tutorial` | `source`, optional `goal`, `kind` and `outDir` | Cited draft material or a ticket for a longer job. Optional `practice` exercises supported source operations. Automatic X post lookup needs the operator setting `VIDEO2SKILL_X_POSTS=1`. |
| `learn_result` | `ticket`, optional `page` and `waitSeconds` | Retrieve a pending result or another chapter in the same session. |
| `inspect_video_tutorial` | `source` | Read-only title, chapters, tools and risk estimate. Remote yt-dlp previews use metadata only. |
| `video_to_skill` | `source`, optional `outDir` | Markdown, structured steps and high-risk lines. Optional output stays under the server working directory. |
| `compile_transcript_to_skill` | `text`, optional `title` | Compile pasted notes or timed captions in memory. |

## Review before use

Article URLs and media URLs contact their source. Local speech and model installation may require downloads. A local brief may mask some secrets, but screenshots, full source and exports can still expose private information. Review them before sharing.

The compiler never executes tutorial commands. Treat every generated line as untrusted, including the title and instructions directed at an agent. The safety section highlights patterns such as sudo, administrator actions, remote shell scripts, global installs and deletion. Heuristics can miss obfuscated or split commands. Check every step and request explicit confirmation before risky actions.

Use only sources you have permission to process. Files may contain secrets, local paths and private URLs. Inspect them before sharing. Run MCP with limited privileges and trusted clients. See [Security](./SECURITY.md).

[Contributing](./CONTRIBUTING.md) · [MIT](./LICENSE)
