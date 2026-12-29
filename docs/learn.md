# Learn one tutorial

Start with a public tutorial you can process or a local file. Use the v1.6.0 ZIP or a checkout. The hosted demo handles text only.

## Try it without an account

~~~sh
node bin/video2skill.mjs learn examples/workflow-article.md --mode host --out my-first-lesson
node bin/video2skill.mjs verify my-first-lesson
~~~

Open `my-first-lesson/SKILL.md` alongside `recipe.json`. The chapter guide points to source passages. The full runbook remains available for a manual check. Use a new folder for the next lesson.

`--mode host` prepares text evidence for you or your current assistant. It does not sample frames or send images to a model. `--mode local` additionally reviews the prepared material with the installed managed model, see [the managed model](managed.md). `--mode fast` samples frames with FFmpeg and reads them locally with OCR and approximate pixel measurements, without running a vision model. On the CLI, `auto` uses the installed managed model when available and otherwise prepares a brief. The learning shortcut never installs weights, switches to a paid API or requests a remote provider. Requested links still contact their source. Use the regular [workflow command](workflow.md) to choose a separate provider.

Fast mode can also use local speech transcription. On the CLI, pass `--transcribe small` or another installed model, since a fast run does not add speech automatically. On an MCP server, `VIDEO2SKILL_WHISPER=small` lets learning use that installed local model.

On an MCP server, `VIDEO2SKILL_ALLOW_VISION=1` enables local image work. Setting `VIDEO2SKILL_LEARN_FAST=1` as well makes `auto` choose fast. `mode: "host"` stays text only and rejects gallery or image sharing.

## Read a recording

~~~sh
node bin/video2skill.mjs learn tutorial.mp4 --goal "Keep exact settings and note missing steps" --out tutorial-review
node bin/video2skill.mjs learn tutorial.vtt --segment-seconds 180 --mode host --format brief
~~~

- For `lesson.mp4`, the reader tries an exact match such as `lesson.srt` before variants such as `lesson.zh-Hans.forced.srt`. It skips `lesson.part2.srt` and reserves `lesson.en.srt` for `lesson.en.mp4` when that video is present. If no matching subtitles exist, automatic local mode can use an installed [Whisper model](speech.md). Choose `--transcribe small` for a specific installed model. Use `--mode host` without a transcription option to avoid automatic inference.
- Use FFmpeg for frame sampling. `--mode fast` records local OCR and approximate pixel measurements without a vision model. The managed vision model used by local mode adds interpretation. `--max-frames` sets a ceiling of 1–36. `--no-frames` skips visual analysis. A brief transition, a few changed digits or a repeated screen can be missed.
- Segments follow chapters, headings, elapsed time and evidence limits. The default interval is 300 seconds. `--segment-seconds` accepts 15–3600. One short chapter can cover several actions. Several excerpts can refer to the same caution. Text references start with S, images with F and segments with C.
- Public links include supported video sites, direct HTTP(S) files with a path ending in `.mp4`, `.mov`, `.mkv` or `.webm`, and public X/Twitter status links (see [below](#public-xtwitter-status-links)). The direct downloader checks each redirect, content type and container header, with limits of 512 MiB and 120 seconds. Do not supply credentials or signed private links. Web pages require readable article text. Dynamic or authenticated pages are better handled by pasting text you are allowed to share.
- Compare the settings with the original video. A button visible in a frame is not proof that someone clicked it. Local OCR, measurements and model readings are approximate and can confuse sample text with the surrounding controls. Treat warnings about missed actions, uncertain or conflicting readings and unsupported numbers as reasons to review the original. If a video or attachment was not read, skipped or failed, do not report it as seen.

In Studio, open a video or choose **Video link**, then select Frames (Auto or 1 to 6) before previewing to enable local measurements and OCR without a vision model. FFmpeg is required. For a public X article link in **Web article** mode, check FxTwitter for the text and the `pbs.twimg.com` box for local image readings as described below. Changing the URL clears both permissions. Images stay local until you request a workflow.

To see an image plan before inference, use the regular command with `--format brief`. With `learn --format brief`, fast mode is used when you pass `--mode fast` or `--gallery`. Otherwise the evidence is prepared in host mode without sampling frames.

~~~sh
node bin/video2skill.mjs tutorial.mp4 --vision --frame-count auto --max-frames 9 --format brief
~~~

## Public X/Twitter status links

A public `x.com` or `twitter.com` URL ending in `/video/1` goes to yt-dlp. For a known video on an ordinary status URL, choose **Video link** in Studio or set `kind: "video"` in MCP. Neither route needs FxTwitter.

For automatic detection on an ordinary status URL, allow a lookup with FxTwitter. The lookup sends the public author and post ID, dropping tracking parameters. Only submit public posts you can process. If the service is unavailable, paste the text or use a local file.

- Read the post text in the CLI with `node bin/video2skill.mjs learn "https://x.com/USER/status/ID" --x-posts --mode host --out x-review`, using the actual username and numeric status ID.
- To read public post photos locally as well, use `--gallery` with `--x-posts` in `fast`, `auto` or `local` mode. FFmpeg normalizes the public images from `pbs.twimg.com` for OCR and pixel measurements. The default gallery preview skips the vision model. Explicit local mode adds a model review. It is not available in host mode or with `--no-frames`.

~~~sh
node bin/video2skill.mjs learn 'https://x.com/USER/status/ID' --x-posts --gallery --mode fast --out x-review
~~~

- On an MCP server, set `VIDEO2SKILL_X_POSTS=1` to allow the FxTwitter text lookup. Gallery downloads also require `VIDEO2SKILL_ALLOW_VISION=1` and either `gallery: true` in the call or `VIDEO2SKILL_GALLERY=1` on the server. Pass `gallery: false` to opt out of a server default for one call. Tool callers cannot grant these permissions themselves.
- In Studio, choose **Web article** for a public X status URL and check the FxTwitter box to read the text. A second checkbox for `pbs.twimg.com` images becomes available after that. Studio downloads the public images for local measurements and OCR only when both boxes are checked. Changing the URL clears both permissions. For an X video, choose **Video link** instead.

Automatic mode keeps long articles even when they embed videos. Other posts containing video go to yt-dlp. To read just the post text, pass `--article --x-posts` or use MCP `kind: "article"` with server permission. Default review keeps prose and gallery links together. Gallery mode keeps the full article selection so each image can cite its own source line. The budget still applies per segment. Without gallery mode, a smaller budget or focused selection may omit material. Without gallery enabled, image links and embedded video markers only show where to look in the original. The reader does not fetch those attachments or any replies. With gallery enabled, it downloads only structured public photo attachments from the post or article, limited to static JPEG and PNG images, up to 36. Skipped or failed images produce warnings. Check every image and silent-video frame against the original before drawing conclusions about actions, intent, quality or success.

If a proxy returns synthetic IPs, you can opt into Google DNS for exact lookup hosts with `VIDEO2SKILL_PUBLIC_DNS_HOSTS`. The value is a comma-separated list of exact hostnames, for example `api.fxtwitter.com,pbs.twimg.com`. Each hop is checked separately and subdomains do not inherit approval. Only those hostnames go to Google DNS, and yt-dlp networking is unchanged. The CLI also accepts `--public-dns` for an explicit opt-in.

## Share images with the current assistant

The default learning result is text only. Actual images can be returned to the current assistant only after the user approves sharing them and the server operator enables both `VIDEO2SKILL_ALLOW_VISION=1` and `VIDEO2SKILL_SHARE_IMAGES=1`. The tool call must also pass `shareImages: true`. The default is false. With both server switches on, a permitted `shareImages: true` also selects fast mode when `mode` is omitted or `auto`. Host mode remains text only and rejects `shareImages` or `gallery`.

When a ready shared job has images, `learn_tutorial` or `learn_result` returns `imageAccess` and includes the `ticket` again. `imageAccess` reports `count`, `totalPages`, `page`, `expiresAt` and guidance. Call `learn_images` with `{ticket, page}` and read every page in order until `nextPage` is `null`. Each page carries frame metadata followed by the actual JPEG images. One page holds at most three images and 2 MiB. Image pages are independent of the text chapter `page` used by `learn_result`.

Images are kept only in MCP process memory for five minutes. The server caps shared images at 24 MiB across jobs and drops older image sets when space is needed. Expired or dropped images return no data and an expired `imageAccess`. Do not describe images as reviewed after expiry or failure. Before submitting images again, confirm that the existing approval covers a new shared job. Images returned by `learn_images` may be sent to the assistant's provider. Never enable sharing automatically for private material, and explain the destination before asking for consent.

### Save an assistant review

Only on the user's explicit request, the assistant can save its own reviewed notes with `save_visual_skill`. Pass the shared `ticket`, a new workspace-relative `outDir` and `items`. Each item has a `kind` (`observation`, `lesson`, `exercise`, `check` or `unknown`), short plain text and `refs` containing existing S or F IDs, with at least one F across the review. Every cited image page must be retrieved with `learn_images` on that same live ticket first. These notes are unverified interpretations and suggested exercises, never executable steps or practice material. Text is limited to plain prose without commands, markup, paths, links or secrets. The server validates the structure and writes a new bundle with an Assistant review section and no image files. Use at most 24 items, with up to 400 characters and 1–8 distinct references per item. The saved review carries an explicit warning that the notes remain unverified.

For example, after retrieving a page containing F1 and F2, the assistant could submit these items if the images actually support the comparison.

~~~json
[
  {"kind":"observation","text":"The second image has a narrower band of light.","refs":["F1","F2"]},
  {"kind":"exercise","text":"Keep the colors fixed and vary the width of the light band.","refs":["F1","F2"]},
  {"kind":"check","text":"Compare both versions at the same scale.","refs":["F1","F2"]}
]
~~~

## Paste a timed transcript

Pass the original caption string as `source` with `kind: "text"`. A JSON3 document uses millisecond offsets. BCC uses seconds and accepts a `body` array or the cue array itself. Use the original JSON without a Markdown fence. An article that quotes a fenced example stays an article.

For example, pasting this BCC document into `learn_tutorial` in host mode with `segmentSeconds: 300` should give two chapters with evidence at 1 and 302 seconds.

~~~json
{"body":[{"from":1,"to":2,"content":"Open Settings."},{"from":302,"to":303,"content":"Click Save."}]}
~~~

## Ask a connected assistant

[Set up the client](clients.md) from a stable directory. Example request after setup

> Learn the workflow in tutorial.mp4. Keep exact settings, cite each chapter and flag missing steps. Give me a draft for review.

The MCP server resolves file paths inside its own working directory. For pasted articles or captions (WebVTT, SRT, YouTube JSON3 or Bilibili BCC), the host calls `learn_tutorial` with `kind: "text"`. The default handoff sends selected text to the host. Video can use local OCR and measurements in fast mode or the offline model in local mode when enabled by the operator. Only the installed assistant decides whether to select a tool. An already running client may need to reload its configuration.

- A response with `status: "working"` carries a ticket. Call `learn_result` with that ticket and `waitSeconds: 20` in the same session until ready. Never resubmit a busy source. If `nextPage` is present, read that chapter with the ticket and `page`. Only one job can be active. The process holds up to three jobs. Completed jobs expire after 15 minutes or on disconnect. Shared images expire separately after five minutes and are requested through `learn_images` rather than the chapter `page`.
- Results can reach the assistant's own provider, even with local video processing. Tool responses contain selected text, frame measurements, OCR readings, references and diagnostics. Raw images are omitted from the default handoff and returned only through `learn_images` for an approved shared job. Review the input and destination before sharing.
- Request a new workspace-relative `outDir` only to save a bundle. This saves the server's draft, which can differ from the host's final answer. Saved assistant review notes through `save_visual_skill` stay separate and unverified. Installation and execution remain separate user decisions.
- For explicit checks use `practice: true`. For eligible corrections use `repairDir` with practice and omit `outDir`. Read the original and revision results separately. See [practice](practice.md) for the precise limits.
