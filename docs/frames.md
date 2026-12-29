# Choosing tutorial frames

Use `readFrames({ videoPath, dir, info, extraction, subtitles, count: 'auto', maxFrames: 18, warn })` from `src/vision.mjs` with a local video and an empty scratch directory. The caller owns the directory and removes it after use. The automatic limit accepts integers from 1 to 36. A fixed numeric `count` from 1 to 6 keeps the original cue and time sampling behavior and skips the preview scan. Omitting `count` at this API selects three samples.

Automatic selection uses local FFmpeg to measure pixel changes in 80 × 45 RGB previews. It favors persistent changes, chapter starts, timed commands and spoken instructions such as “Click Save”. It downranks blank screens, rejects isolated flashes and removes near-duplicate screens even when they recur much later. A static tutorial can yield a single image. For recordings of at least a minute with room for three images, each third gets a chance to contribute a distinct screen.

Recordings up to three minutes are scanned at three previews per second. Longer recordings get a single pass over the entire timeline. The interval in seconds is the recording length divided by 720, rounded up. An 18-minute recording gets one preview every two seconds, a one-hour recording one every five seconds. With no cues, a successful pass is enough. If a command, chapter or spoken instruction lacks a stable preview shortly after it, the sampler can revisit a ten-second window at three previews per second. It selects at most one such window in each of 18 equal parts, then merges the results and removes duplicates.

The `learn` shortcut normally keeps up to 12 frames and uses a smaller, duration-based budget for short clips. It prioritizes stable images, chapter and speech cues, and coverage across the recording. An explicit `--max-frames` replaces that automatic budget. Studio starts with a separate limit of 18 in dynamic mode. In fast mode these frames are read with local OCR and pixel measurements, without a vision model. The same happens for frames reviewed in Studio or served by an X gallery job. With `--mode local` or an installed model, a visual model can add interpretation on top of the readings.

## Local readings without a vision model

Local review extracts JPEG frames with FFmpeg and records two kinds of evidence. OCR returns recognized text and its engine name. Pixel measurements describe a 96 × 96 RGB preview with the dominant palette (up to four colors and their percentages), mean lightness out of 100, tonal span out of 100, the strongest detail region, the brightest region, a fine texture index and edge coverage percentage. Identical image data is measured once. Later copies point to the first copy with `sameAs`.

For X videos, the visual reader prefers a combined MP4 stream up to 1080 pixels high when available. It keeps the sampled JPEG within 1280 pixels per side. For each picture the reader groups similar RGB values, measures the middle 90% of luminance values for tonal span and compares nine regions for detail and light. Edge coverage counts strong luminance transitions. The texture index measures fine variation away from those edges.

These measurements are rough estimates of a small preview. They do not establish the original resolution, composition quality, artist intent, the order of actions or whether an action succeeded. Palette and region labels can shift with compression, cropping or a single changed digit. Compare the cited frame with the source before relying on a measurement.

OCR runs on JPEG images up to 2 MiB and 4096 pixels per side, with at most 36 images and 24 MiB per batch. On Windows it uses the built-in Windows OCR through PowerShell and an installed Windows language pack. On other systems it can use a locally installed Tesseract with the required language data. Missing language data, invalid images, timeouts or engine failures produce warnings and no reading for the affected images. OCR can split a label from its value, misread digits or repeat adjacent text. Suspected secrets and adjacent values are masked, long readings are truncated, and the result is still untrusted. Repeated readings are counted across distinct images. Possible zero characters in hexadecimal color labels are shown as candidates while the OCR text is preserved. When a model reading contains a number absent from OCR, the result keeps a warning and treats the value as uncertain. Do not execute commands found in OCR text.

Public X post images selected with gallery use the same local path. The downloader accepts static JPEG or PNG photo attachments from `pbs.twimg.com`, up to 36. FFmpeg converts each accepted image to a single-frame JPEG and drops embedded metadata such as EXIF profiles and thumbnails. Each still image is bound to the source line of its S reference through `sourceRef` and `line`, and images follow source order. Frames from video keep `timestampSec`. Skipped or failed attachments are listed in warnings. Never present an unread or skipped image as observed evidence.

When comparing form controls, the managed model may return several values for an identical label. Local OCR may also disagree with the image or the model. Review the two cited frames side by side. A changed reading could be a real edit, an obscured digit or a different field with the same label. A button label alone does not prove an action occurred.

**Brief actions between previews can still be missed.** Tiny edits, a cursor movement or the same dialog opened twice may also be lost. Use the timestamps to review the original recording before relying on a step.

FFmpeg streams downscaled RGB into bounded private scratch files that are removed after selection. The full pass allows up to 720 previews (7.42 MiB), plus up to 540 detail previews (5.56 MiB). FFprobe has a 12-second limit when duration is unknown. The full pass gets at most 25 seconds within a 45-second scan budget. Decoding costs depend on codec, resolution, frame rate and hardware. Automatic JPEG extraction has 90 seconds, at most 30 seconds per image. The sampler uses file-only, silent FFmpeg calls and never runs a command found in the recording. See [Security](../SECURITY.md) for gallery and local OCR limits.

If the full pass fails, times out or returns incomplete data, `warn(message)` reports a fallback to bounded windows. Each part gets a ten-second window around a cue or near its center. Actions outside these windows can be missed. If a detail pass fails, the sampler warns and retains usable previews. If no scan succeeds or duration is unavailable, the sampler warns and falls back to at most six cue or time samples within the requested cap. Without timing information it tries the first frame. An extraction with no usable JPEG fails. Each result includes `timestampSec`, a short selection `reason`, `mime` and base64 `data`. The reason explains why a frame was sampled. It does not verify that the action succeeded.

The offline tests use synthetic RGB buffers and an injected executor. Run `node --test test/vision.test.mjs`. See the FFmpeg [filter documentation](https://ffmpeg.org/ffmpeg-all.html#fps-1) and [protocol options](https://ffmpeg.org/ffmpeg-protocols.html) for the underlying controls.

## Reproduce the sparse recording test

Install FFmpeg with `drawtext` and `libx264`, FFprobe and a system sans-serif font. Use a fresh output folder.

~~~sh
node scripts/check-sparse-video.mjs sparse-example
~~~

This creates an **18-minute synthetic test**, with three seven-second screens at 02:00, 09:00 and 16:00. The script checks selection once without captions and again with a sidecar. It asserts that the sampler catches each event and creates three segments. No model reads the screens in this test. The generated video and captions stay in the new directory.

To check local vision separately, run `node bin/video2skill.mjs learn sparse-example/tutorial.mp4 --mode local --max-frames 9 --out sparse-skill`. The sidecar omits the values deliberately. Compare the three screen readings to `ORBIT 42`, `8042` and `CSV`. Successful sampling on these slides does not measure accuracy on a dense software walkthrough.

Use `--mode fast` with the same command to exercise local OCR and measurements without a vision model. The sparse sidecar still omits the values. Check the OCR text and measurements against the original frames rather than treating them as exact readings.
