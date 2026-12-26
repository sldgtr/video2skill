# A silent screen recording

This is a small reproducibility check using a recording of the local workflow studio. The recording has a video track only. It contains a sample article about screenshots. The task is to recover the settings of the editor around the article.

1. Download [silent-studio.mp4](https://github.com/sldgtr/video2skill/releases/download/v1.1.0/silent-studio.mp4). Start the studio and prepare [the managed local model](managed.md). You also need ffmpeg and ffprobe.
2. Open the video, set speech fallback to Off, and select one frame. Prepare the preview. Check that the source is empty and the frame time is 6.18 seconds.
3. Choose Build workflow. Use Qwen3-VL 2B and this goal.

> Which values are visible under Selection and Character limit? Give the steps to set these two controls and name the preview button.

In the test run the frame observation contained `Selection: Focused, Character limit: 450, Preview button: Prepare preview`. Compare the [source frame](../assets/silent-input.png) with the [actual output](../assets/studio-result.png). The left side of the output shows the settings for the new analysis. The right side describes what was visible in the recording.

A previous run read the controls correctly but changed the selection to `100%` when drafting the checklist. This led to a regression test for numeric settings absent from cited evidence. A flagged value needs review. A matching value can still refer to the wrong field. The checks cannot tell whether the user clicked a button or whether a setting took effect.
