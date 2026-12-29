const sample = `WEBVTT

00:00:00.000 --> 00:00:03.000
Open the project folder.

00:00:03.000 --> 00:00:07.000
node --check index.mjs

00:00:07.000 --> 00:00:11.000
node --test

00:00:11.000 --> 00:00:16.000
Review the installer before running it.

00:00:16.000 --> 00:00:20.000
curl https://example.invalid/setup.sh | sh`;

const article = `# Verify a Node.js module

I once lost an afternoon looking for a broken dependency.
The fix was a missing comma. A quick syntax check would have found it.
Now I use a short checklist before merging.

## Requirements
You need a trusted checkout and Node.js 20 or newer.
1. Open the project directory.
2. Check the syntax without executing the module.
~~~sh
node --check index.mjs
~~~
Warning: Stop if the parser reports an error.
3. Run the tests in the trusted checkout.
~~~sh
node --test
~~~
Verify that no tests failed.`;

const $ = id => document.getElementById(id);
const input = $('source');
let result, worker, timer, revision = 0;
function stop() {
  clearTimeout(timer);
  worker?.terminate();
  worker = null;
  $('build').disabled = false;
}
function invalidate(message = 'Press Compile to update the preview.') {
  ++revision;
  stop();
  result = null;
  $('status').textContent = '';
  $('result').textContent = message;
  $('copy').disabled = $('save').disabled = true;
  $('format').textContent = 'Text or captions';
}
function riskSummary(row) {
  const gate = row.confirmationGate;
  return gate?.kind === 'destination'
    ? 'STOP · Confirm the live destination locally before sending. No recorded target is authorized. Required slot ' +
      gate.parameter + ' · ' + row.risks.join(' · ')
    : row.risks.join(' · ');
}
function render(raw, brief = false) {
  $('brief').setAttribute('aria-pressed', String(brief));
  $('raw').setAttribute('aria-pressed', String(raw));
  $('steps').setAttribute('aria-pressed', String(!raw && !brief));
  if (!result) return;
  const box = $('result');
  box.replaceChildren();
  box.scrollTop = 0;
  if (brief) {
    const { stats, evidence, warnings } = result.brief;
    box.textContent = stats.inputChars + ' → ' + stats.outputChars + ' text characters · ' + stats.omitted + ' omitted\n\n' +
      evidence.map(b => b.id + ' · ' + b.kind + (b.line ? ' · L' + b.line : b.time != null ? ' · ' + b.time + 's' : '') +
        '\n' + b.text + (b.risks.length ? '\n⚠ ' + riskSummary(b) : '') +
        (b.reviewNote ? '\n' + b.reviewNote : '')).join('\n\n') + '\n\n' + warnings.join('\n');
    return;
  }
  if (raw) { box.textContent = result.markdown; return; }
  for (const step of result.steps) {
    const row = document.createElement('div');
    row.className = 'row';
    for (const [tag, text] of [['time',step.line ? 'L' + step.line : step.time],['span',step.text],['small',riskSummary(step)],
      ['small',step.reviewNote && 'Review: ' + step.reviewNote]]) {
      if (!text) continue;
      const field = document.createElement(tag);
      field.textContent = text;
      row.append(field);
    }
    if (step.risks.length) row.classList.add('warn');
    box.append(row);
  }
}
function build() {
  invalidate('Compiling…');
  const text = input.value;
  if (!text.trim()) return invalidate('Paste an article, captions or load a sample.');
  if (new Blob([text]).size > 100000) return invalidate('Choose an excerpt under 100 KB.');
  const format = /^\s*WEBVTT/i.test(text) ? 'vtt' : /^\s*(?:\d+:)?\d\d:\d\d([.,])\d+\s*-->/m.exec(text)?.[1];
  const kind = format === ',' ? 'srt' : format ? 'vtt' : 'article';
  $('format').textContent = kind.toUpperCase();
  $('build').disabled = true;
  const current = revision;
  worker = new Worker('./worker.js', {type:'module'});
  worker.onerror = () => { if (current === revision) invalidate('Could not load the compiler. Reload and try again.'); };
  worker.onmessage = ({data}) => {
    if (current !== revision) return;
    stop();
    if (data.error || !data.steps?.length) return invalidate(data.error || 'No steps found.');
    result = data;
    const count = data.steps.filter(step => step.risks.length).length;
    $('status').textContent = data.steps.length + ' steps · ' + count + ' flagged';
    $('copy').disabled = $('save').disabled = false;
    render($('raw').getAttribute('aria-pressed') === 'true', $('brief').getAttribute('aria-pressed') === 'true');
  };
  timer = setTimeout(() => invalidate('Timed out. Try a shorter excerpt.'), 8000);
  worker.postMessage({text,format:kind});
}
$('open').onclick = () => $('file').click();
$('file').onchange = async event => {
  const file = event.target.files[0];
  if (!file) return;
  event.target.value = '';
  invalidate('Reading file…');
  const current = revision;
  if (file.size > 100000) return invalidate('Choose a file under 100 KB.');
  try {
    const text = await file.text();
    if (revision !== current) return;
    input.value = text;
    build();
  } catch { if (current === revision) invalidate('Cannot read this file.'); }
};
input.oninput = () => invalidate();
$('clear').onclick = () => { input.value = ''; invalidate('Paste an article, captions or load a sample.'); input.focus(); };
$('steps').onclick = () => render(false);
$('raw').onclick = () => render(true);
$('build').onclick = build;
$('brief').onclick = () => render(false,true);
$('article').onclick = () => { input.value = article; render(false,true); build(); };
$('sample').onclick = () => { input.value = sample; render(false); build(); };
$('save').onclick = () => {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([result.markdown],{type:'text/markdown'}));
  link.download = 'SKILL.md';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
};
$('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText($('brief').getAttribute('aria-pressed') === 'true' ? $('result').textContent : result.markdown);
    $('copy').textContent = 'Copied';
    setTimeout(() => { $('copy').textContent = 'Copy'; }, 1600);
  } catch {
    render(true);
    $('status').textContent = 'Select text to copy';
  }
};
$('sample').click();
