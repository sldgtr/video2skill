# Learn one tutorial

Start with a public tutorial you can process or a local file. Use the v1.3.0 ZIP or a checkout. The hosted demo handles text only.

## Try it without an account

~~~sh
node bin/video2skill.mjs learn examples/workflow-article.md --mode host --out my-first-lesson
node bin/video2skill.mjs verify my-first-lesson
~~~

Open `my-first-lesson/SKILL.md` alongside `recipe.json`. The chapter guide points to source passages. The full runbook remains available for a manual check. Use a new folder for the next lesson.

`--mode host` prepares material for you or your current assistant to interpret. The CLI does not contact an assistant on your behalf. `--mode local` requires [the managed model](managed.md). `--mode auto` on the CLI uses that model when installed, otherwise it prepares a brief. The learning shortcut never installs weights or switches to a paid API. Requested links still contact the source. Use the regular [workflow command](workflow.md) to choose a separate provider.

## Read a recording

~~~sh
node bin/video2skill.mjs learn tutorial.mp4 --goal "Keep exact settings and note missing steps" --out tutorial-review
node bin/video2skill.mjs learn tutorial.vtt --segment-seconds 180 --mode host --format brief
~~~

- For `lesson.mp4`, the reader tries an exact match such as `lesson.srt` before variants such as `lesson.zh-Hans.forced.srt`. It skips `lesson.part2.srt` and reserves `lesson.en.srt` for `lesson.en.mp4` when that video is present. If no matching subtitles exist, automatic local mode can use an installed [Whisper model](speech.md). Choose `--transcribe small` for a specific installed model. Use `--mode host` without a transcription option to avoid automatic inference.
- Use FFmpeg and the managed vision model for silent recordings. The [frame selector](frames.md) looks at low-resolution changes and timed cues. `--max-frames` sets a ceiling of 1–36. `--no-frames` skips visual analysis. A brief transition, a few changed digits or a repeated screen can be missed.
- Segments follow chapters, headings, elapsed time and evidence limits. The default interval is 300 seconds. `--segment-seconds` accepts 15–3600. One short chapter can cover several actions. Several excerpts can refer to the same caution. Text references start with S, images with F and segments with C.
- Public links include supported video sites, direct HTTP(S) files with a path ending in `.mp4`, `.mov`, `.mkv` or `.webm`, and public X/Twitter status links (see [below](#public-xtwitter-status-links)). The direct downloader checks each redirect, content type and container header, with limits of 512 MiB and 120 seconds. Do not supply credentials or signed private links. Web pages require readable article text. Dynamic or authenticated pages are better handled by pasting text you are allowed to share.
- Compare the settings with the original video. A button visible in a frame is not proof that someone clicked it. A local model can confuse sample text with the surrounding controls. Treat warnings about missed actions, uncertain readings and unsupported numbers as reasons to review.

To see an image plan before inference, use the regular command with `--format brief`. The learning shortcut forces `--format brief` to host mode, which does not sample frames.

~~~sh
node bin/video2skill.mjs tutorial.mp4 --vision --frame-count auto --max-frames 9 --format brief
~~~

## Public X/Twitter status links

A public `x.com` or `twitter.com` URL ending in `/video/1` goes to yt-dlp. For a known video on an ordinary status URL, choose **Video link** in Studio or set `kind: "video"` in MCP. Neither route needs FxTwitter.

For automatic detection on an ordinary status URL, allow a lookup with FxTwitter. The lookup sends the public author and post ID, dropping tracking parameters. Only submit public posts you can process. If the service is unavailable, paste the text or use a local file.

- Run `node bin/video2skill.mjs learn "https://x.com/USER/status/ID" --x-posts --mode host --out x-review` with the actual username and numeric status ID.
- On an MCP server, set `VIDEO2SKILL_X_POSTS=1` in the server environment. Tool callers cannot grant this permission.
- In Studio, choose **Web article** and check the FxTwitter box to read the text. Changing the URL clears consent.

Automatic mode keeps long articles even when they embed videos. Other posts containing video go to yt-dlp. To read just the post text, pass `--article --x-posts` or use MCP `kind: "article"` with server permission. Default review keeps prose and gallery links together. A smaller budget or focused selection may omit material. Image links and embedded video markers indicate where to look in the original. The reader does not inspect those attachments or fetch replies.

If a proxy returns synthetic IPs, you can opt into Google DNS for the lookup host alone with `VIDEO2SKILL_PUBLIC_DNS_HOSTS=api.fxtwitter.com`. Append the hostname to an existing comma-separated list if needed. This sends that hostname to Google and leaves yt-dlp networking unchanged.

## Paste a timed transcript

Pass the original caption string as `source` with `kind: "text"`. A JSON3 document uses millisecond offsets. BCC uses seconds and accepts a `body` array or the cue array itself. Use the original JSON without a Markdown fence. An article that quotes a fenced example stays an article.

For example, pasting this BCC document into `learn_tutorial` in host mode with `segmentSeconds: 300` should give two chapters with evidence at 1 and 302 seconds.

~~~json
{"body":[{"from":1,"to":2,"content":"Open Settings."},{"from":302,"to":303,"content":"Click Save."}]}
~~~

## Ask a connected assistant

[Set up the client](clients.md) from a stable directory. Example request after setup

> Learn the workflow in tutorial.mp4. Keep exact settings, cite each chapter and flag missing steps. Give me a draft for review.

The MCP server resolves file paths inside its own working directory. For pasted articles or captions (WebVTT, SRT, YouTube JSON3 or Bilibili BCC), the host calls `learn_tutorial` with `kind: "text"`. The default handoff sends selected text to the host. Video can use offline analysis when enabled by the operator. Only the installed assistant decides whether to select a tool. An already running client may need to reload its configuration.

- A response with `status: "working"` carries a ticket. Call `learn_result` with that ticket and `waitSeconds: 20` in the same session until ready. Never resubmit a busy source. If `nextPage` is present, read that chapter with the ticket and `page`. Only one job can be active. The process holds up to three jobs. Completed jobs expire after 15 minutes or on disconnect.
- Results can reach the assistant's own provider, even with local video processing. Tool responses contain selected text, frame readings, references and diagnostics. The learning shortcut does not return raw images or API keys. Review the input and destination before sharing.
- Request a new workspace-relative `outDir` only to save a bundle. This saves the server's draft, which can differ from the host's final answer. Installation and execution remain separate user decisions.
- For explicit checks use `practice: true`. For eligible corrections use `repairDir` with practice and omit `outDir`. Read the original and revision results separately. See [practice](practice.md) for the precise limits.
