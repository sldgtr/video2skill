# Practice a small file tutorial offline

From a checkout, run the bundled examples with Node 20 or later.

```sh
node --test test/practice.test.mjs
```

To inspect the reports, run this ES module from the repository root.

```js
import { readFile } from 'node:fs/promises';
import { compileArticle } from './src/brief.mjs';
import { practice } from './src/practice.mjs';

for (const name of ['pass', 'fail', 'repair']) {
  const text = await readFile('examples/practice/' + name + '.md', 'utf8');
  console.log(await practice(compileArticle(text)));
}
```

[Copy and compare](../examples/practice/pass.md) passes three source blocks. [Detect a mismatch](../examples/practice/fail.md) fails at S3 because the two files contain different language settings. Change `fr` to `en` in an in-memory copy of the second example to reproduce the fix.

## What gets checked

Practice starts with [recipe verification](verification.md). Only explicit article command blocks and recognized subtitle commands supply actions. Headings appear in `context`. Other passages, including prose, prerequisites and manual checks, remain uncovered. Suggestions, visual observations and inferred workflows never supply actions.

The following spellings describe fixed internal operations. A whole code block must match, with one operation per line, single spaces as shown and no prompts or extra flags.

| Source | Check |
| --- | --- |
| A standalone JSON object or array in an article code block | Write the exact recipe text, read back the bytes and parse JSON. |
| `mkdir demo` | Create a private directory and verify its type and identity. |
| `echo 'hello' > demo/a.txt` | Write a literal with one LF, read back and compare bytes. JSON destinations must parse. |
| `cp demo/a.txt b.txt` | Copy bytes from a file created earlier in this run and compare the result. |
| `cmp demo/a.txt b.txt` | Read two distinct artifacts and compare bytes, including line endings. |
| `node --check demo.js` | Compile an existing practice artifact as a [classic JavaScript script](https://nodejs.org/docs/latest-v20.x/api/vm.html#new-vmscriptcode-options). This checks syntax only. Modules, runtime behavior and project settings are outside its scope. |

Use a bare filename or one previously created folder and a filename. Names are case-sensitive ASCII letters, digits, underscores or hyphens, up to 48 characters before the required lowercase `.txt`, `.json` or `.js` extension. Leading hyphens and Windows device names are refused. Destinations must be new. Literals may not start with a hyphen or contain single quotes, backslashes or control characters. Limits are 256 source steps, 16,384 UTF-16 units per command block and 128 operations.

## Reading the report

Only `passed` sets `ok` to true. Counts refer to source steps. Each check includes the S-number, status and a short diagnostic without raw input. A multi-line block counts once.

- `passed` means all non-heading source steps completed the listed checks.
- `partial` means some checks passed and others need manual review.
- `unsupported` means no step could be exercised.
- `failed` identifies the first unsuccessful operation. Later actions are skipped.
- `blocked` reports invalid evidence, high or unknown risk, an ambiguous or unknown command, exceeded limits, or isolation and cleanup errors. Inspect `error` and `checks`. Preflight rejection stops all operations.

## One proposed repair

[Copy a note to a missing folder](../examples/practice/repair.md) fails at operation 2 of S2. The original report keeps `"ok": false`, `"status": "failed"`, the failure counts and the skipped S3. It also includes this field.

```json
{ "proposedFix": { "before": "S2", "beforeOperation": 2, "action": "mkdir demo", "recheck": "passed" } }
```

`before` identifies the source block. Within that block `beforeOperation` counts operations from 1 and locates the insertion immediately before the failure. The display text in `action` is never executed. Practice cleans up the first workspace and replays the entire plan in a new temporary folder with one extra internal directory operation. A passing recheck includes the final comparison in S3. A second failure leaves `recheck` at `failed` without another attempt. An isolation or cleanup problem yields `blocked` with a diagnostic in `proposedFix.error`.

Only a missing destination folder during a supported write or copy qualifies. Every action must be recognized, the plan must fit the operation limit after insertion, and no existing instruction may already create that folder. Missing input, conflicting destinations, unsafe paths, invalid syntax and differing file contents get no automatic correction. The original recipe and source files stay unchanged.

## Exporting a verified revision

Call the following from an ES module in the checkout to get a separate Markdown tutorial in memory.

~~~js
import { readFile } from 'node:fs/promises';
import { compileArticle } from './src/brief.mjs';
import { repairedPracticeSource } from './src/practice.mjs';

const recipe = compileArticle(await readFile('examples/practice/repair.md', 'utf8'));
const { text, before, action, originalId } = await repairedPracticeSource(recipe);
~~~

The copy starts with **Revised practice copy**. The original heading text becomes a subheading. Command blocks retain every recipe line, including blank lines. Here the copy adds one directory operation immediately before the copy operation in S2. The returned `before` and `action` describe that verified insertion. `originalId` is the input recipe ID. The function accepts no patch or output path. It recompiles the Markdown, compares the resulting blocks with the expected sequence, then requires a fresh passing practice run.

Export is limited to local article recipes with a plain first heading matching the title, simple headings and recognized text-file operations. It refuses warnings, missing context, masked passages, likely credentials, rich Markdown, external media, JSON and JavaScript examples. Any failed check rejects the export with a fixed diagnostic. The copy preserves the compiled source blocks. The recipe cannot recover original markup, comments or material discarded before compilation. Review private text manually before sharing, since arbitrary secrets can look like ordinary words.

## Save a reviewed copy

~~~sh
node bin/video2skill.mjs learn examples/practice/repair.md --mode host --practice --out original-check --repair-out corrected-check
node bin/video2skill.mjs verify corrected-check
~~~

The first command deliberately exits with code 2 because the original fails. A successful corrected replay leaves a separate `SKILL.md`, `recipe.json` and `revised-source.md` in a new directory. Never replace an existing skill automatically. In the studio, open **Practice** and choose **Prepare a revised copy** if offered. In `learn_tutorial`, use `practice: true` and a new relative `repairDir` instead of `outDir`. Only a fully checked revision can be exported.

## Isolation and limits

No shell, subprocess, package manager, network call, project test or JavaScript execution is involved. Source paths are logical keys. Physical artifacts have generated names in a fresh system temporary directory outside the working tree. Folder membership is tracked logically. Reads use only handles returned by [exclusive file creation](https://nodejs.org/docs/latest-v20.x/api/fs.html#file-system-flags). Cleanup checks identities and removes only created entries. A cleanup error blocks success and may leave temporary data.

Use a trusted local temporary filesystem. This is a bounded set of file checks, with no protection against a hostile same-user process racing filesystem changes. A pass says nothing about installation, a live application, a model's interpretation, the original tutorial's completeness or permission to run its commands.
