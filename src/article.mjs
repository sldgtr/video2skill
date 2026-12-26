// Shared by the browser and Node. Treat all article content as data. In
// particular, do not create a DOM that could fetch subresources from a page.
const WARNING = /\b(?:warnings?|caution|danger|important|never|do not|don't|must not|avoid|stop if|irreversible|back up|backup|rollback|risk)\b|⚠|警告|注意|危险|风险|切勿|不要|禁止|不得|请勿|务必|不可逆|备份|回滚/i;
const REQUIREMENT = /\b(?:prerequisites?|requirements?|required|requires?|must|only if|only on|only for|applies to|before|unless|if|when|you need|at least)\b|前置|先决|准备工作|环境要求|适用于|只支持|仅支持|只在|仅限|条件|需要|必须|至少|如果|若|仅当|之前|否则|前提/i;
const CHECK = /\b(?:check|verify|validate|confirm|expect(?:ed)?|make sure|ensure|you should see|success criteria|test that)\b|验证|检查|确认|预期|确保|应当看到|应该看到|验收|成功标志/i;
const STEP = /^(?:(?:step\s*\d+|first|next|then|finally|open|select|choose|click|press|create|install|run|start|edit|set|add|save|copy|paste|change|enable|disable|download|configure|connect|navigate|switch|enter|type|restart|build)\b|第[一二三四五六七八九十百\d]+步|步骤|首先|然后|接着|最后|打开|选择|点击|单击|按下|创建|新建|安装|运行|启动|执行|编辑|设置|添加|保存|复制|粘贴|修改|启用|下载|配置|连接|进入|切换|输入|重启|构建)/i;
const COMMAND = /^(?:(?:\$|PS>)\s+|(?:node|npm|npx|pnpm|yarn|bun|deno|git|python3?|pip3?|pipx|uv|conda|cargo|docker|kubectl|make|cd|mkdir|cp|mv|rm|curl|wget|bash|sh|export|brew|apt(?:-get)?|ffmpeg|echo|ls|chmod|dotnet|java|ruby|terraform|aws|gh|ssh|winget|powershell|pwsh|sudo|doas|Set-Location|Remove-Item)\s+|\.{1,2}[\\/]\S+|\$env:\w+\s*=)/i;
const LIST = /^(?:[-*+•]\s+|\d{1,4}[.)、）]\s*|[一二三四五六七八九十]+、\s*)(?:\[[ xX]\]\s*)?/;
const CONDITION = /\b(?:if|unless|when|only on|only for|before|provided that)\b|如果|若|仅当|只在|仅限|之前|前提/i;
const WARNING_LABEL = /^(?:⚠\s*)?(?:warning|caution|important|danger|警告|注意|危险|重要|风险提示)\s*[:：]?$/i;
const NOISE = /^(?:subscribe(?: to (?:our|my|the) (?:newsletter|channel))?|like and subscribe|share(?: this (?:post|article))?|advertisement|sponsored(?: content)?|sign (?:in|up)|log in|back to top|skip to (?:main )?content|next article|previous article|related (?:posts|articles)|home|menu|导航|首页|广告|关注我们|点赞关注|订阅|分享|返回顶部|相关推荐|推荐阅读|上一篇|下一篇|登录|注册|展开全文|全文完)[.!！。]*$/i;
// This protects unannotated input during selection. Keep caller-supplied risk
// flags independently of these heuristics, even for an unfamiliar command.
const RISK = /\b(?:sudo|doas|pkexec|runas|administrator|rm|rmdir|del|erase|remove-item|unlink|shred|mkfs|truncate|diskpart|set-executionpolicy|msiexec|netsh|new-service|schtasks|curl|wget|invoke-webrequest|invoke-restmethod|irm|iwr|reset --hard|git clean|drop (?:table|database)|delete|overwrite|destructive|credentials?|password|secret|api[_ -]?key|access[_ -]?token)\b|(?:^|\s)(?:-g|--global)\b|管理员|提权|删除|清空|覆盖|全局安装|密码|密钥|令牌/i;

export function classifyBlock(text, context = {}) {
  if (context.heading) return 'heading';
  if (context.code) return 'command';
  const body = text.replace(LIST, '').replace(/^[>*`\s]+/, '');
  if (/^(?:node(?:\.js)?|python|ruby|java|git|npm|docker)\s+v?\d/i.test(body)) return 'requirement';
  if (COMMAND.test(body)) return 'command';
  if (WARNING.test(body)) return 'note';
  if (CHECK.test(body)) return 'check';
  if (REQUIREMENT.test(body)) return 'requirement';
  if (STEP.test(body)) return 'step';
  if (context.section && (context.list || LIST.test(text))) return context.section;
  if (context.list || LIST.test(text)) return 'step';
  if (context.quote || /^(?:note|tip|提示|说明|备注)\s*[:：]/i.test(body)) return 'note';
  return 'prose';
}

function sectionKind(text) {
  if (/^(?:prerequisites?|requirements?|before you (?:start|begin)|dependencies|前置条件|准备工作|环境要求|依赖|先决条件)\s*[:：]?$/i.test(text)) return 'requirement';
  if (/^(?:verification|checks?|expected results?|验证|检查|验收|预期结果)\s*[:：]?$/i.test(text)) return 'check';
  if (WARNING_LABEL.test(text)) return 'note';
}

function noise(text) {
  return NOISE.test(text) || /^(?:\[|\()(?:music|applause|laughter|silence|音乐|掌声|笑声)(?:\]|\))$/i.test(text);
}

const ENTITIES = new Map(Object.entries({
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–',
  mdash: '—', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  bull: '•', middot: '·', rarr: '→', copy: '©', trade: '™', colon: ':',
  sol: '/', bsol: '\\', vert: '|', dollar: '$', grave: '`', equals: '='
}));

function decode(text) {
  return text.replace(/&(#(?:x[a-f\d]{1,6}|\d{1,7})|[a-z]{1,12});/gi, (raw, name) => {
    if (name[0] !== '#') return ENTITIES.get(name.toLowerCase()) ?? raw;
    const cp = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return cp && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : '\ufffd';
  });
}

// Scan once, including quoted '>' characters in attributes. A failed parse
// must not restart a greedy search for a closing bracket at every '<'.
function* tokens(source, warnings) {
  const tag = /<(\/?)([a-z][\w:-]*)(?=[\s/>])/iy;
  let cursor = 0;
  while (cursor < source.length) {
    const start = source.indexOf('<', cursor);
    if (start < 0) {
      yield { offset: cursor, text: source.slice(cursor) };
      break;
    }
    if (start > cursor) yield { offset: cursor, text: source.slice(cursor, start) };
    if (source.startsWith('<!--', start)) {
      const end = source.indexOf('-->', start + 4);
      if (end < 0) {
        warnings.add('Unclosed HTML comment. Review the source for missing content.');
        break;
      }
      cursor = end + 3;
      continue;
    }
    tag.lastIndex = start;
    const match = tag.exec(source);
    if (!match && !/^<[!?]/.test(source.slice(start, start + 2))) {
      yield { offset: start, text: '<' };
      cursor = start + 1;
      continue;
    }
    let quote = '';
    cursor = match ? tag.lastIndex : start + 2;
    for (; cursor < source.length; cursor++) {
      const ch = source[cursor];
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '>' || ch === '<') break;
    }
    if (source[cursor] !== '>') {
      warnings.add('Malformed HTML tag. Review the source for missing content.');
      continue;
    }
    cursor++;
    if (!match) continue;
    const name = match[2].toLowerCase();
    const closing = Boolean(match[1]);
    if (!closing && /^(?:script|style|noscript|iframe|textarea|xmp)$/.test(name)) {
      // Find the first closing name, then its terminator. Searching for [^>]*>
      // at every closing name can take quadratic time on a damaged document.
      const close = new RegExp('</' + name + '(?=[\\s/>])', 'ig');
      close.lastIndex = cursor;
      const end = close.test(source) ? source.indexOf('>', close.lastIndex) : -1;
      if (end < 0) {
        warnings.add('Unclosed HTML content. Review the source for missing content.');
        break;
      }
      cursor = end + 1;
      continue;
    }
    yield { name, closing, offset: start, attrs: source.slice(tag.lastIndex, cursor - 1) };
  }
}

const BLOCK = /^(?:html|head|body|title|h[1-6]|main|article|section|header|footer|aside|nav|form|div|p|li|ol|ul|dl|dt|dd|pre|blockquote|figure|figcaption|table|tr|br|hr|details|summary)$/;
const VOID = /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/;
const HIDDEN = /^(?:nav|footer|form|dialog|button|select|object|canvas|audio|video|svg|template|menu)$/;
const JUNK = /(?:^|[\s_-])(?:ad|ads|advert|advertisement|adsbygoogle|sponsored|promo|navigation|nav|sidebar|cookie|comments?|newsletter|social|share|related|pagination|breadcrumb|toc|toolbar|copy-button)(?:$|[\s_-])/i;
function hidden(name, attrs, inlineLabel) {
  if (HIDDEN.test(name) && !inlineLabel) return true;
  for (const [, key, double, single, bare] of attrs.matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    const value = double ?? single ?? bare ?? '';
    switch (key.toLowerCase()) {
      case 'class': case 'id': if (JUNK.test(value)) return true; break;
      case 'role': if (/^(?:navigation|banner|contentinfo|search|dialog)$/i.test(value)) return true; break;
      case 'hidden': return true;
      case 'aria-hidden': if (/^true$/i.test(value)) return true; break;
      case 'style': if (/(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(value)) return true;
    }
  }
  return false;
}

function fromHtml(source, emit, warnings) {
  let line = 1, offset = 0, title = '', start, chunks = [], inline = false, prose = false;
  const stack = [{}];
  // Track the nearest opening tag by name. Stray closing tags cost O(1).
  const open = new Map();
  function flush() {
    if (!chunks.length) return;
    const scope = stack.at(-1);
    const raw = chunks.join('');
    chunks = [];
    const text = scope.code ? raw.replace(/^\n/, '') : raw.trim();
    if (scope.title) title ||= text;
    else emit(text, start, inline && !prose ? { ...scope, code: true } : scope);
    inline = prose = false;
  }
  for (const { name, text, offset: at, closing, attrs } of tokens(source, warnings)) {
    const scope = stack.at(-1);
    if (!name || (scope.code && name === 'br')) {
      if (scope.skip) continue;
      const chunk = text == null ? '\n' : decode(text);
      if (!chunks.length) {
        const leading = scope.code ? Number(!!text?.startsWith('\n')) : text.search(/\S/);
        if (leading < 0) continue;
        for (; offset < at + leading; offset++) if (source[offset] === '\n') line++;
        start = line;
      }
      if (scope.inline) inline = true;
      else if (/\S/.test(chunk)) prose = true;
      chunks.push(scope.code || scope.inline ? chunk : chunk.replace(/\s+/g, ' '));
      continue;
    }
    if (closing) {
      const index = open.get(name);
      if (index == null) continue;
      if (BLOCK.test(name) && !stack[index - 1].code) flush();
      while (stack.length > index) {
        const frame = stack.pop();
        if (frame.previous == null) open.delete(frame.name);
        else open.set(frame.name, frame.previous);
      }
      continue;
    }
    if (BLOCK.test(name) && !scope.code) flush();
    if (VOID.test(name)) continue;
    if ((name === 'td' || name === 'th') && chunks.length) chunks.push(' | ');
    const current = {
      name, previous: open.get(name), skip: scope.skip || hidden(name, attrs,
        name === 'button' && !scope.code && (scope.list || scope.name === 'p') && prose),
      main: scope.main || name === 'main' || name === 'article',
      title: scope.title || name === 'title',
      heading: /^h[1-6]$/.test(name) ? name : scope.heading,
      list: scope.list || name === 'li', quote: scope.quote || name === 'blockquote',
      code: scope.code || name === 'pre', inline: scope.inline || name === 'code'
    };
    if (stack.length > 4096) throw new RangeError('Article HTML is nested too deeply.');
    open.set(name, stack.length);
    stack.push(current);
  }
  flush();
  return title;
}

// Raw HTML is common in Markdown. Skip script bodies and comments across
// lines without touching fenced examples or single-backtick code spans.
function stripHidden(text, state) {
  const opening = /`[^`]*`|<!--|<(script|style|nav|footer|noscript|iframe)(?=[\s/>])/ig;
  const parts = [];
  let cursor = 0;
  while (cursor < text.length) {
    if (state.end) {
      state.end.lastIndex = cursor;
      const closing = state.end.exec(text);
      if (!closing) break;
      cursor = state.end.lastIndex;
      state.end = null;
    } else {
      opening.lastIndex = cursor;
      const tag = opening.exec(text);
      if (!tag) { parts.push(text.slice(cursor)); break; }
      if (tag[0][0] === '`') parts.push(text.slice(cursor, opening.lastIndex));
      else {
        parts.push(text.slice(cursor, tag.index));
        state.end = tag[1] ? new RegExp('</' + tag[1] + '\\s*>', 'ig') : /-->/g;
      }
      cursor = opening.lastIndex;
    }
  }
  return parts.join('').trim();
}

function fromLines(source, emit, warnings, markdown) {
  const lines = source.split('\n', 500_001);
  if (lines.length > 500_000) throw new RangeError('Article has too many lines.');
  const hiddenState = {};
  let title = '';
  for (let i = 0; i < lines.length; i++) {
    const line = i + 1;
    let text = lines[i].trim();
    if (!text) continue;
    const fence = !hiddenState.end && /^(`{3,}|~{3,})/.exec(text)?.[0];
    if (fence) {
      const start = ++i;
      for (; i < lines.length; i++) {
        const candidate = lines[i].trim();
        if (candidate.startsWith(fence) && /^(?:`+|~+)$/.test(candidate)) break;
      }
      if (i === lines.length) warnings.add('Unclosed code fence on line ' + line + '. Review the source.');
      emit(lines.slice(start, i).join('\n'), start + 1, { code: true });
      continue;
    }
    if (markdown && i === 0 && text === '---' && /^[\w-]+:/.test(lines[1] || '')) {
      const end = lines.indexOf('---', 1);
      if (end > 0) {
        for (; i < end; i++) {
          if (/^title:/i.test(lines[i])) title = lines[i].slice(6).trim().replace(/^["']|["']$/g, '');
        }
        continue;
      }
    }
    if (markdown) {
      if (!hiddenState.end && /^(?: {4}|\t)/.test(lines[i]) && !LIST.test(text)
          && (i === 0 || !lines[i - 1].trim())) {
        const code = [];
        let end = i;
        while (end < lines.length && /^(?: {4}|\t)/.test(lines[end])) {
          code.push(lines[end++].replace(/^(?: {4}|\t)/, ''));
        }
        emit(code.join('\n'), line, { code: true });
        i = end - 1;
        continue;
      }
      if (hiddenState.end || text.includes('<')) text = stripHidden(text, hiddenState);
      if (!text) continue;
      const heading = /^(#{1,6})\s+/.exec(text);
      const underline = /^(?:={3,}|-{3,})$/.test(lines[i + 1]?.trim() || '');
      if (heading || underline) {
        if (heading) text = text.slice(heading[0].length);
        else i++;
        emit(text, line, { heading: heading?.[1].length === 1 || (!heading && lines[i].includes('=')) ? 'h1' : 'h2' });
        continue;
      }
      if (/^(?:[-_*]{3,}|!\[[^\]]*\]\([^)]+\))$/.test(text)) continue;
      if (/^`[^`]+`$/.test(text)) {
        emit(text.slice(1, -1), line, { code: true });
        continue;
      }
    }
    const quote = /^>\s*/.exec(text);
    emit(quote ? text.slice(quote[0].length) : text, line, { quote });
  }
  if (hiddenState.end) warnings.add('Unclosed HTML in Markdown. Review the source for missing content.');
  return title;
}

function autoFormat(source) {
  const first = /\S/g;
  while (first.test(source)) {
    const offset = first.lastIndex - 1;
    if (!source.startsWith('<!--', offset)) {
      return /^<(?:!doctype|html|head|title|body|article|main|section|nav|header|footer|aside|div|h[1-6]|p|pre|code|ol|ul|li|script|style|blockquote|table)\b/i.test(source.slice(offset, offset + 16))
        ? 'html' : 'markdown';
    }
    const end = source.indexOf('-->', offset + 4);
    if (end < 0) return 'html';
    first.lastIndex = end + 3;
  }
  return 'markdown';
}

export function extractArticle(text, { format = 'auto', title } = {}) {
  if (typeof text !== 'string') throw new TypeError('Expected article text.');
  if (text.length > 8 * 1024 * 1024) throw new RangeError('Article exceeds 8 Mi characters.');
  const source = text.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
  if (format === 'auto') format = autoFormat(source);
  if (!['html', 'markdown', 'text', 'md', 'txt'].includes(format)) throw new Error('Unsupported article format.');
  const warnings = new Set();
  const entries = [];
  let hasMain = false, section, warningBody = false;
  function emit(text, line, context) {
    // Preserve the source line when a paragraph mixes story and instructions.
    // Never split code, flags or inline snippets on punctuation.
    if (!context.heading && !context.code && !context.list && !context.segment && !/^step\s+\d+\./i.test(text) &&
        !text.includes('\x60') && !COMMAND.test(text) && !LIST.test(text) && !RISK.test(text)) {
      const sentences = text.split(/(?<=[。！？])\s*|(?<=[.!?])\s+(?=[A-Z])/u);
      if (sentences.length > 1 && sentences.some(part => STEP.test(part))) {
        for (const part of sentences) emit(part, line, {...context, segment:true});
        return;
      }
    }
    if (!text.trim() || (!context.code && !context.list && noise(text))) return;
    if (context.heading) section = sectionKind(text);
    let kind = classifyBlock(text, section ? { ...context, section } : context);
    if (warningBody && kind === 'prose') kind = 'note';
    warningBody = WARNING_LABEL.test(text);
    if (entries.length >= 100_000) throw new RangeError('Article has too many blocks.');
    entries.push({ block: { text, kind, line }, h1: context.heading === 'h1', main: context.main });
    if (context.main) hasMain = true;
  }
  const pageTitle = format === 'html' ? fromHtml(source, emit, warnings)
    : fromLines(source, emit, warnings, format !== 'text' && format !== 'txt');
  const primary = entries.find(e => e.h1 && (!hasMain || e.main)) || entries.find(e => e.h1);
  const blocks = entries.filter(e => !hasMain || e.main || e === primary
    || WARNING.test(e.block.text) || RISK.test(e.block.text)).map(e => e.block);
  const first = blocks[0];
  const fallback = first?.kind === 'prose' && first.text.length <= 120 ? first.text : 'Article notes';
  const name = title?.trim() || primary?.block.text || pageTitle || blocks.find(b => b.kind === 'heading')?.text || fallback;
  if (!blocks.length) warnings.add('No readable article content found. Paste the article text or provide a local file.');
  return { title: name, blocks, warnings: [...warnings] };
}

const SCORE = new Map(Object.entries({
  command: 10, install: 10, configure: 10, run: 10, verify: 9, check: 9,
  requirement: 9, step: 8, note: 7, heading: 6, instruction: 5, prose: 1
}));

// Keep blocks atomic and retain the caller's objects, including timestamps,
// IDs and risk metadata. The budget counts UTF-16 code units of block text.
export function distill(blocks, { budget = 6000 } = {}) {
  if (!Number.isSafeInteger(budget) || budget < 0) throw new RangeError('Expected a non-negative integer budget.');
  if (!Array.isArray(blocks)) throw new TypeError('Expected a list of article or transcript blocks.');
  let inputChars = 0, outputChars = 0;
  const keep = new Set(), ranked = [], seen = new Set(), warnings = [];
  function retain(index) {
    if (keep.has(index)) return;
    keep.add(index);
    outputChars += blocks[index].text.length;
  }
  let warningBody = false;
  for (const [index, block] of blocks.entries()) {
    if (typeof block?.text !== 'string') throw new TypeError('Every block must have text.');
    const { text, kind, risks } = block;
    inputChars += text.length;
    const protectedBlock = risks?.length || block.requiresConfirmation || block.requiresElevation
      || block.reviewNote || kind === 'warning' || WARNING.test(text) || RISK.test(text);
    const continuation = warningBody && kind !== 'heading';
    warningBody = WARNING_LABEL.test(text.trim());
    if (protectedBlock || continuation) {
      // A warning label without its body, or a risky action without its
      // preceding condition, can change the meaning of a tutorial.
      const previous = blocks[index - 1];
      if (previous && CONDITION.test(previous.text)) retain(index - 1);
      retain(index);
      continue;
    }
    const trimmed = text.trim();
    if (!trimmed || (!['command','step','requirement','check','note'].includes(kind) && !block.command && noise(trimmed))) continue;
    const inferred = classifyBlock(trimmed);
    const score = Math.max(SCORE.get(kind) || 0, SCORE.get(inferred), block.command ? 10 : 0);
    if (score <= 5 && block.time == null && seen.has(trimmed)) continue;
    seen.add(trimmed);
    ranked.push({ index, score, length: text.length });
  }
  ranked.sort((a, b) => b.score - a.score || a.index - b.index);
  for (const { index, length } of ranked) {
    if (outputChars + length > budget) continue;
    retain(index);
  }
  const selected = blocks.filter((_, i) => keep.has(i));
  const omitted = blocks.length - selected.length;
  if (outputChars > budget) warnings.push('Exceeded the character budget to retain complete warnings and risk evidence.');
  if (omitted) warnings.push('Omitted ' + omitted + ' of ' + blocks.length + ' blocks. Review the original for missing context before use.');
  return { blocks: selected, stats: { inputChars, outputChars, omitted }, warnings };
}
