# video2skill

[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-sldgtr-video2skill-40ffb814/badge.svg)](https://www.tensorblock.co/mcp/servers/github-sldgtr-video2skill-40ffb814)

[![CI](https://github.com/sldgtr/video2skill/actions/workflows/ci.yml/badge.svg)](https://github.com/sldgtr/video2skill/actions/workflows/ci.yml)

[简体中文](./README.zh-CN.md)

**[Try the browser demo](https://sldgtr.github.io/video2skill/)** · Paste VTT or SRT captions, inspect flagged steps and download SKILL.md. Captions stay in your browser. No sign-in or installation.

![Offline CLI demo with captions and generated steps](./assets/demo.gif)

Turn a tutorial into a SKILL.md and a machine-readable recipe. The compiler reads captions, chapters and descriptions, preserves timestamps and flags commands that need a second look. It uses Node.js 20+ built-ins and requires no API key.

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

## Bring a tutorial

```sh
node bin/video2skill.mjs "https://www.youtube.com/watch?v=VIDEO_ID" --skill-dir ./check-module
node bin/video2skill.mjs lesson.vtt --format json
node bin/video2skill.mjs lesson.srt --format json --out recipe.json
node bin/video2skill.mjs clip.mp4 --frames --out ./clip-skill
node bin/video2skill.mjs lesson.vtt --format agents-md > runbook.md
```

- **Subtitles** – WebVTT, SRT, YouTube JSON3 and Bilibili BCC. English and Chinese cues are kept in their original language.
- **Local video** – Put `clip.vtt` or `clip.en.srt` beside `clip.mp4`. MKV, MOV and WebM also work. No speech recognition or OCR is bundled.
- **URLs** – Install yt-dlp on PATH for Bilibili, Vimeo and other supported sites. When yt-dlp is missing, YouTube links use Node fetch with a 15-second budget. Consent screens, private videos and unavailable caption tracks can limit results. Missing captions produce a warning and a metadata-only draft when metadata is available.
- **Frames** – Opt in with `--frames`. This requires ffmpeg and downloads a low-resolution copy for remote input using yt-dlp. The HTTP fallback skips frames.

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

Setup records absolute paths to Node and this checkout. Keep both in place. For a custom stdio client, run Node with the absolute path to `bin/video2skill-mcp.mjs`.

| Tool | Arguments | Result |
|---|---|---|
| `inspect_video_tutorial` | `source` | Read-only title, chapters, tools and risk estimate. Remote yt-dlp previews use metadata only. |
| `video_to_skill` | `source`, optional `outDir` | Markdown, structured steps and high-risk lines. Optional output stays under the server working directory. |
| `compile_transcript_to_skill` | `text`, optional `title` | Compile pasted notes or timed captions in memory. |

## Review before use

The compiler never executes tutorial commands. Treat every generated line as untrusted, including the title and instructions directed at an agent. The safety section highlights patterns such as sudo, administrator actions, remote shell scripts, global installs and deletion. Heuristics can miss obfuscated or split commands. Check every step and request explicit confirmation before risky actions.

Use only sources you have permission to process. Files may contain secrets, local paths and private URLs. Inspect them before sharing. Run MCP with limited privileges and trusted clients. See [Security](./SECURITY.md).

[Contributing](./CONTRIBUTING.md) · [MIT](./LICENSE)
