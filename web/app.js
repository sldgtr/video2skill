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
  $('format').textContent = 'VTT / SRT';
}
function render(raw) {
  $('raw').setAttribute('aria-pressed', String(raw));
  $('steps').setAttribute('aria-pressed', String(!raw));
  if (!result) return;
  const box = $('result');
  box.replaceChildren();
  box.scrollTop = 0;
  if (raw) { box.textContent = result.markdown; return; }
  for (const step of result.steps) {
    const row = document.createElement('div');
    row.className = 'row';
    for (const [tag, text] of [['time',step.time],['span',step.text],['small',step.risks.join(' · ')],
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
  const text = input.value.trim();
  if (!text) return invalidate('Paste timed captions or load the sample.');
  if (new Blob([text]).size > 100000) return invalidate('Choose an excerpt under 100 KB.');
  const format = /^WEBVTT/i.test(text) || !/\d\d,\d{3}\s*-->/.test(text) ? 'vtt' : 'srt';
  $('format').textContent = format.toUpperCase();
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
    render($('raw').getAttribute('aria-pressed') === 'true');
  };
  timer = setTimeout(() => invalidate('Timed out. Try a shorter excerpt.'), 8000);
  worker.postMessage({text,format});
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
$('clear').onclick = () => { input.value = ''; invalidate('Paste timed captions or load the sample.'); input.focus(); };
$('steps').onclick = () => render(false);
$('raw').onclick = () => render(true);
$('build').onclick = build;
$('sample').onclick = () => { input.value = sample; build(); };
$('save').onclick = () => {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([result.markdown],{type:'text/markdown'}));
  link.download = 'SKILL.md';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
};
$('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(result.markdown);
    $('copy').textContent = 'Copied';
    setTimeout(() => { $('copy').textContent = 'Copy'; }, 1600);
  } catch {
    render(true);
    $('status').textContent = 'Select text to copy';
  }
};
$('sample').click();
