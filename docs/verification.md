# Verify a generated skill

For a detected outbound action, verification rebuilds the [destination gate](destination-confirmation.md), its required local slot and the static `runtimePolicy`. The check rejects missing stop flags, changed evidence, prefilled targets, altered policy and authorization fields inside a gate. Recipes from v1.5 without `runtimePolicy` remain readable through a legacy comparison. The runtime applies the same live checks to new and legacy bundles. A passing result never grants permission to send. See [runtime authorization](runtime-authorization.md).

To check the bundled example offline, run this from the checkout.

```sh
node bin/video2skill.mjs verify examples/demo-skill
```

The command reads the bundle and prints a JSON report with `ok`, `errors` and `warnings`. A failed check returns exit status 1. Address the first error and rerun the check. A passing report can still contain important warnings.

To rehearse an export and check the saved result, choose a new destination.

```sh
node bin/video2skill.mjs examples/workflow-article.md --rehearse --skill-dir reviewed-article
node bin/video2skill.mjs verify reviewed-article
```

`--rehearse` performs a temporary document round trip before the normal export. The second command checks the files at the chosen destination. For a read-only check of existing output, use `verify` alone. Source ingestion and optional model calls happen before rehearsal and retain their usual network, storage and cost implications.

## What gets checked

- `verifyRecipe(recipe)` checks the version 1 recipe, ordered step IDs, weights, times, article line numbers, command text, recognized risks, required confirmations and the static runtime policy. It reconstructs a supplied evidence brief from the original steps and checks model citations against that selection and the supplied frame IDs. Legacy v1.5 recipes without `runtimePolicy` still pass. Changed policy fields, live IDs or permission fields fail.
- A silent video can have zero transcript steps when a fast review has measured frames or OCR text, or when a workflow cites observed frames. Review the original footage at the cited times. Check automatic speech transcripts against the audio, especially filenames, punctuation and values.
- `verifyBundle(dir)` reads `recipe.json` and `SKILL.md` from a local directory and compares the Markdown with the current renderer. The CLI derives a skill name from the directory. A matching browser export using the default video-tutorial name is accepted with a warning if saved under another directory. Renaming a bundle, editing the Markdown or changing renderer versions can cause a mismatch. Review those differences before regenerating a copy in a new directory.
- Visual checks compare the summary to the measured evidence, check gallery image references against article lines and preserve numeric disagreement warnings. When a host review is present, each note must cite existing evidence. The live server also checks that cited image pages were retrieved on the same ticket. Offline verification cannot confirm retrieval or comprehension.
- Bundle verification rejects parent traversal, symbolic links and linked document or frame files. It checks the file signature of each referenced PNG, JPEG or WebP directly under `keyframes/`. It does not decode an image or verify that its contents match the source video. Files outside the referenced set are not inspected.
- `rehearse(recipe)` uses the normal writer in a fresh system temporary directory outside the working directory. It reads the documents back, checks the JSON round trip and generated Markdown, then removes its own files. It also tries to parse JSON-looking article code examples as data. A syntax warning may indicate an incomplete example or a different language. Rehearsal validates frame path syntax only. Use `verify` after export to check the actual images.

All three functions are available in `src/verify.mjs`. The first returns the report synchronously. The other two return a promise for the same report. Neither verification nor rehearsal fetches sources, calls a model, installs dependencies or runs tutorial commands. Verification also does not connect an adapter, approve an action or send anything. Studio **Simulate authorization checks** and `node bin/video2skill.mjs authorization-demo` use separate in-memory scenarios only.

## Limits and manual review

Documents must be UTF-8 and each file must fit within 32 MiB. Verification also bounds structural depth, source step count and risk-scanner input. For commands longer than 4,096 characters, check the assigned command category manually. Risk and confirmation checks still apply. Split unusually long or repetitive passages into smaller source documents if a limit is reported.

Use a stable local directory while verifying. A check is a snapshot, so changing files afterward invalidates the result.

A pass confirms consistency of the supplied data. It cannot authenticate the original source, establish that a citation supports a model's interpretation, detect every unsafe command or prove a workflow succeeds. Compare the actions with their source passages, inspect any gaps and confirm risky operations explicitly before acting.

Revised practice bundles also require `revised-source.md`. Verification checks the stored digest, recompiles the text with normalized line endings and compares the resulting source ID and steps. This detects disagreement inside the bundle. It does not authenticate who produced it.

When a structured frame reading lists button labels, a simple English or Chinese click instruction using a different name is held for review. Quoted input values that combine separate lines can also be flagged. A matching label is still only an observation. Check the original video for mouse movement and the effect of each action.

An instruction such as “choose the option on screen” may include a labelled reading when its segment has one sampled frame and one unambiguous field. The original model references remain in `modelRefs`. The added frame is identified by `linkedReading` and verified against that segment. Check the original frame to confirm which setting the narration referred to.
