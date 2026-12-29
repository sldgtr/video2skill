# Reviewing long tutorials

Pass `segmentSeconds` to `prepareReview` to opt into chapter review. This example only prepares the evidence. It makes no network requests.

```js
import { compileTranscript } from './src/compiler.mjs';
import { prepareReview } from './src/workflow.mjs';
import { requestCount } from './src/segments.mjs';

const raw = compileTranscript(
  'WEBVTT\n\n00:01.000 --> 00:02.000\nOpen settings.\n\n' +
  '02:05.000 --> 02:06.000\nClick Save.',
  'Settings', { preserveCues: true }
);
const recipe = prepareReview(raw, { segmentSeconds: 120, budget: 3000 });
console.table(recipe.segments);
console.log(requestCount(recipe)); // 2
```

## What to check before sending

- Inspect `recipe.brief.evidence`, the goal, and the actual images. Masking catches common credentials in text. It cannot sanitize pixels or guarantee that secrets are absent. Raw source steps remain in the local export.
- `recipe.segments` lists each C identifier, title, first and last primary evidence time, and allowed S/F source IDs. Untimed text uses zero. Times describe sampled evidence, so a single event can have equal start and end times. A condition, warning or possible split command immediately before a boundary may also appear in the next request.
- Chapter starts, headings and elapsed time (15–3600 seconds) start new windows. A window can split further at complete passages to respect the character budget (100–100000, default 6000), 60 references and six frame descriptions per request. The budget counts masked source text including copied context. JSON, instructions, the goal and image observations add overhead. Check the model context limit separately. Increase the budget if an indivisible passage and its context cannot fit.
- The preview permits up to 256 segments and 36 frames. For model review, each distinct image gets its own transcription request to keep labels on the right frame. Each segment then gets one workflow request. Seven distinct frames and three segments therefore cost ten model requests. Fast mode skips both kinds of model call. Identical image bytes reuse measurements and readings without losing source positions. The count excludes media retrieval, speech recognition and provider setup. Without segmentation the original single workflow request and optional single vision request apply.

## How to audit the result

Only call `reason(recipe, images, settings)` after approving the preview. Keep the same frame order and timestamps. Requests run serially within one managed server session when using the managed provider. There is no separate model call to merge results. A failed request stops the run and earlier requests may already have been billed.

Every workflow row has a `segmentId` and cites evidence in that segment. Check `workflow.segmentGoals` for individual objectives. Sections preserve segment order and retain repeated actions with distinct citations. Only equal text with the same citation set is collapsed within a section. Each response allows up to 100 rows per section. Longer combined workflows are retained. Empty excerpts can contribute checks or requirements. An entirely actionless result fails.

To audit the plan, rebuild the brief with `prepareBrief(recipe, recipe.brief)` from `src/brief.mjs`, compare it to the saved brief, then compare `planSegments(recipe)` from `src/segments.mjs` to the saved segments. Frame observations do not affect these boundaries. A valid citation establishes where to look. Manually check the interpretation, especially conditions and flagged actions.
