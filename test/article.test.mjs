import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extractArticle, classifyBlock, distill } from '../src/article.mjs';

test('Markdown retains headings, source locations, conditions and fenced code verbatim', () => {
  const source = [
    '\ufeff# 离线安装', '', '## 前置条件', '- Node 20+ required', '1. 打开工作目录。',
    '> 注意：不要覆盖现有文件。', '````bash', '  node --check   "<file>.mjs"  ',
    '```', '', 'echo "a &amp; b"', '````', '若使用系统代理，请先配置例外。', '检查输出是否为成功。', '返回顶部'
  ].join('\r\n');
  const { title, blocks, warnings } = extractArticle(source);
  assert.equal(title, '离线安装');
  assert.deepEqual(blocks.map(b => [b.kind, b.line]), [
    ['heading', 1], ['heading', 3], ['requirement', 4], ['step', 5],
    ['note', 6], ['command', 8], ['requirement', 13], ['check', 14]
  ]);
  assert.equal(blocks[5].text, '  node --check   "<file>.mjs"  \n```\n\necho "a &amp; b"');
  assert.match(blocks[4].text, /不要覆盖/);
  assert.deepEqual(warnings, []);
  assert.equal(extractArticle(source, { title: ' 手动标题 ' }).title, '手动标题');
});

test('extract local example and retain every source command as evidence', async () => {
  const source = await readFile(new URL('../examples/workflow-article.md', import.meta.url), 'utf8');
  const { blocks, warnings } = extractArticle(source, { format: 'markdown' });
  assert.deepEqual(blocks.filter(b => b.kind === 'command').map(b => b.text),
    ['node --version', 'node --check src/article.mjs', 'node --test test/article.test.mjs']);
  assert.ok(blocks.some(b => b.kind === 'note' && b.text.includes('Warning')));
  assert.ok(blocks.some(b => b.kind === 'check' && b.text.includes('zero failures')));
  assert.deepEqual(warnings, []);
});

test('read front matter, underline headings and an unfinished fence without executing code', () => {
  const source = '---\ntitle: "Offline guide"\ntags: [test]\n---\nStart\n---\n~~~js\nglobalThis.__video2skillRan = true';
  const { title, blocks, warnings } = extractArticle(source, { format: 'md' });
  assert.equal(title, 'Offline guide');
  assert.deepEqual(blocks, [
    { text: 'Start', kind: 'heading', line: 5 },
    { text: 'globalThis.__video2skillRan = true', kind: 'command', line: 8 }
  ]);
  assert.match(warnings.join(' '), /fence.*line 7/);
  assert.equal(globalThis.__video2skillRan, undefined);
});

test('HTML recovers main content, inline text, encoded characters and source lines', () => {
  const html = [
    '<!doctype html><head><title>Logo | Setup</title><style>body {display:none}</style></head>',
    '<body><header>Logo</header><nav>Search site</nav><main><article>',
    '<h1 title="before > after">一次性 &amp; 离线</h1>',
    '<p>需要 <strong>Node.js</strong> 20&#43;。</p>',
    '<ol><li>打开 <em>项目</em> 目录。</li></ol>',
    '<pre><code>',
    'node --check  &quot;my file.mjs&quot; &amp;&amp; \\',
    '  <span class="token">echo</span> &#x27;&lt;done&gt;&#39;</code></pre>',
    '<aside class="warning">⚠ 不要把密钥写入文件。</aside>',
    '<p>验证&#xFF1A;输出为成功。</p>',
    '</article></main><footer>More links</footer></body>'
  ].join('\r\n');
  assert.deepEqual(extractArticle(html), {
    title: '一次性 & 离线',
    blocks: [
      { text: '一次性 & 离线', kind: 'heading', line: 3 },
      { text: '需要 Node.js 20+。', kind: 'requirement', line: 4 },
      { text: '打开 项目 目录。', kind: 'step', line: 5 },
      { text: 'node --check  "my file.mjs" && \\\n  echo \'<done>\'', kind: 'command', line: 7 },
      { text: '⚠ 不要把密钥写入文件。', kind: 'note', line: 9 },
      { text: '验证：输出为成功。', kind: 'check', line: 10 }
    ], warnings: []
  });
});

test('drop script, hidden, navigation and advertising text even inside the article', () => {
  const html = [
    '<!-- blog -->', '<title>Guide &amp; FAQ</title>', '<article>',
    '<p>Open the app.</p>', '<!-- comment -->', '<sCript data-x=">">',
    'if (a < b) globalThis.__video2skillRan = true;', '</SCRIPT>',
    '<style>IGNORE</style><noscript>IGNORE</noscript>',
    '<nav><div>IGNORE</div></nav><div role="navigation">IGNORE</div>',
    '<section class="top-ad">IGNORE</section><div id="comments">IGNORE</div>',
    '<div aria-hidden="true">IGNORE</div><span hidden>IGNORE</span>',
    '<p style="display: none">IGNORE</p><input value="IGNORE">',
    '<button>Copy</button><iframe src="https://ignore.invalid">IGNORE</iframe>',
    '<div class="guide"><p>Verify that it works.</p></div>', '</article>'
  ].join('\n');
  const { blocks, title } = extractArticle(html);
  assert.equal(title, 'Guide & FAQ');
  assert.deepEqual(blocks, [
    { text: 'Open the app.', kind: 'step', line: 4 },
    { text: 'Verify that it works.', kind: 'check', line: 15 }
  ]);
  assert.equal(globalThis.__video2skillRan, undefined);
});

test('standalone HTML code and Markdown code survive whitespace and placeholder handling', () => {
  const { blocks } = extractArticle('<p><code>npm    test -- &lt;case&gt;</code></p>');
  assert.deepEqual(blocks, [{ text: 'npm    test -- <case>', kind: 'command', line: 1 }]);
  const mixed = '# Demo\nHello<script>steal()</script> world.\n```txt\n<script>literal</script>\n```';
  assert.deepEqual(extractArticle(mixed).blocks.map(b => b.text), ['Demo', 'Hello world.', '<script>literal</script>']);
  const indented = '<!-- doc -->\n# Demo\n\n    echo `<example>`\n      echo "  c"\n\nStep 2. Save.';
  assert.deepEqual(extractArticle(indented).blocks, [
    { text: 'Demo', kind: 'heading', line: 2 },
    { text: 'echo `<example>`\n  echo "  c"', kind: 'command', line: 4 },
    { text: 'Step 2. Save.', kind: 'step', line: 7 }
  ]);
});

test('plain text preserves original lines and classifies both languages', () => {
  const { title, blocks } = extractArticle('Local setup\n\n1) Install the app.\n若使用代理，请先退出。\n$ node --test\nVerify success.\n禁止删除原件。\nSubscribe', { format: 'text' });
  assert.equal(title, 'Local setup');
  assert.deepEqual(blocks.map(b => [b.kind, b.line]), [
    ['prose', 1], ['step', 3], ['requirement', 4], ['command', 5], ['check', 6], ['note', 7]
  ]);
  assert.equal(classifyBlock('Node.js 20 or later is required'), 'requirement');
  assert.equal(classifyBlock('运行本地测试。'), 'step');
  assert.equal(classifyBlock('PS> node --version'), 'command');
  assert.equal(classifyBlock('Do not run this as root.'), 'note');
});

test('classify terse lists using their section and reset the context on the next heading', () => {
  const source = '# Setup\n## 前置条件\n- 16 GB 内存\n## Steps\n- General settings\n## Verification\n- Green status';
  assert.deepEqual(extractArticle(source).blocks.map(b => b.kind),
    ['heading', 'heading', 'requirement', 'heading', 'step', 'heading', 'check']);
  const html = '<main><h2>Prerequisites</h2><ul><li>8 GB of RAM</li></ul><h2>Steps</h2><p>Open the app.</p></main>';
  assert.deepEqual(extractArticle(html).blocks.map(b => b.kind), ['heading', 'requirement', 'heading', 'step']);
});

test('preserve conditions and split warning bodies, with correct stats despite overlapping context', () => {
  const parsed = extractArticle('Warning:\nAll changes will be lost.');
  assert.deepEqual(parsed.blocks.map(b => b.kind), ['note', 'note']);
  const blocks = [
    { text: '[Music]' }, { text: 'Only if the drive is empty:', kind: 'requirement' },
    { text: 'Apply the change', risks: ['device write'] }, { text: '警告：', kind: 'note' },
    { text: '原有记录将全部丢失。', kind: 'prose' }, { text: 'node --check', reviewNote: 'Possible split command' }
  ];
  const result = distill(blocks, { budget: 0 });
  assert.deepEqual(result.blocks, blocks.slice(1));
  assert.equal(result.stats.outputChars, result.blocks.reduce((sum, item) => sum + item.text.length, 0));
  assert.equal(result.stats.omitted, 1);
  assert.match(result.warnings.join(' '), /budget/);
});

test('invalid and empty inputs are explicit and never produce invented steps', () => {
  assert.throws(() => extractArticle(null), /text/);
  assert.throws(() => extractArticle('demo', { format: 'pdf' }), /format/);
  for (const input of ['  ', '<script>alert(1)</script>', '<style>body', '<div title="unfinished']) {
    const result = extractArticle(input);
    assert.deepEqual(result.blocks, []);
    assert.ok(result.warnings.length);
  }
  const bad = extractArticle('<p>Open</p><!-- unfinished');
  assert.deepEqual(bad.blocks, [{ text: 'Open', kind: 'step', line: 1 }]);
  assert.ok(bad.warnings.some(w => /comment/.test(w)));
});

test('distillation ranks late actions ahead of chatter then restores original order and metadata', () => {
  const blocks = [
    { id: 10, kind: 'prose', text: 'Chatter '.repeat(1000) },
    { id: 11, kind: 'instruction', text: 'If on Linux, use Bash.', timestampSec: 2.4 },
    { id: 14, kind: 'run', text: 'node --test', timestampSec: 8.25, risks: [] },
    { id: 20, kind: 'prose', text: 'Subscribe' },
    { id: 26, kind: 'verify', text: 'Expect 0 failures.', timestampSec: 11.1 }
  ].map(Object.freeze);
  const expected = [blocks[1], blocks[2], blocks[4]];
  const chars = entries => entries.reduce((sum, b) => sum + b.text.length, 0);
  const result = distill(Object.freeze(blocks), { budget: chars(expected) });
  assert.deepEqual(result.blocks, expected);
  assert.deepEqual(result.stats, { inputChars: chars(blocks), outputChars: chars(expected), omitted: 2 });
  assert.match(result.warnings.join(' '), /Omitted 2/);
});

test('retain all flagged risks and unflagged cautions even over budget, with explicit warnings', () => {
  const important = [
    { id: 1, kind: 'step', text: 'Unknown operation', risks: ['custom policy'] },
    { id: 2, kind: 'prose', text: '不要覆盖原始文件。', line: 9 },
    { id: 3, kind: 'command', text: 'sudo npm install -g demo\n  # preserve all lines' },
    { id: 4, text: 'Needs approval', requiresConfirmation: true },
    { id: 5, kind: 'warning', text: 'Custom warning' }
  ];
  const result = distill([{ text: 'Good morning' }, ...important], { budget: 2 });
  assert.deepEqual(result.blocks, important);
  assert.equal(result.stats.omitted, 1);
  assert.ok(result.stats.outputChars > 2);
  assert.match(result.warnings.join(' '), /budget.*risk/);
  assert.deepEqual(distill([]), { blocks: [], stats: { inputChars: 0, outputChars: 0, omitted: 0 }, warnings: [] });
  assert.throws(() => distill([], { budget: -1 }), /budget/);
  assert.throws(() => distill([{}]), /text/);
});

test('bounded work on malformed markup, dense punctuation, large paragraphs and long transcripts', { timeout: 10_000 }, () => {
  const html = '<main><p>' + 'a < b '.repeat(60_000) + '</p>' + '</unknown>'.repeat(30_000) + '<p>Verify results.</p></main>';
  assert.equal(extractArticle(html).blocks.at(-1).kind, 'check');
  const partial = extractArticle('<script>' + '</script '.repeat(60_000));
  assert.ok(partial.warnings.some(w => /Unclosed/.test(w)));
  assert.equal(partial.blocks.length, 0);
  const markdown = '# Guide\n' + '['.repeat(200_000) + '\n~~~\n' + 'x'.repeat(200_000) + '\n~~~';
  assert.equal(extractArticle(markdown).blocks.at(-1).text.length, 200_000);
  const transcript = Array.from({ length: 30_000 }, (_, i) => ({ text: 'Background ' + i, timestampSec: i }));
  transcript.push({ text: 'node --test', timestampSec: 30_000 });
  assert.deepEqual(distill(transcript, { budget: 11 }).blocks, [transcript.at(-1)]);
  assert.throws(() => extractArticle('<div>'.repeat(10000)), /nested/);
});
