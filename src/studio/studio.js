import { isXHost, parseXStatusUrl } from './x-status.mjs';

import { validMetrics, ocrDisagrees } from './visual-evidence.mjs';

const $ = id => document.getElementById(id);
const all = selector => document.querySelectorAll(selector);
const token = location.hash.slice(1);
const MiB = 1024 * 1024;
const videoExt = ['mp4', 'mkv', 'mov', 'webm'];
const textExt = ['md', 'txt', 'html', 'vtt', 'srt'];
const mobile = matchMedia('(max-width: 920px)');
let zh = false;
const t = (en, cn) => zh ? cn : en;
const number = value => Number(value).toLocaleString(t('en-US', 'zh-CN'));
const state = {
  catalog: null, kind: 'article', video: null, names: {}, data: null, view: 'evidence',
  busy: '', installedSpeech: new Set(),
};

function el(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text != null) element.textContent = text;
  return element;
}

const icons = {
  mark: 'M5 2.5h10l5 5v14H5z M15 2.5v5h5 M9 10l6 3.5L9 17z',
  lock: 'M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3 M12 14v3',
  languages: 'M3 6h12 M9 3v3 M12 6c-1 6-4 9-9 11 M6 10l5 5 M12 21l5-12 5 12 M14 17h6',
  sliders: 'M3 7h4m4 0h10 M3 17h10m4 0h4 M7 5h4v4H7z M13 15h4v4h-4z',
  folder: 'M3 19V5h6l2 2h9v3 M3 19l3-9h16l-3 9z',
  article: 'M5 3h14v18H5z M9 8h6 M9 12h6 M9 16h4',
  captions: 'M3 5h18v14H3z M6 11h3m3 0h6 M6 15h6m3 0h3',
  link: 'M10 7l2-2a5 5 0 0 1 7 7l-2 2 M7 10l-2 2a5 5 0 0 0 7 7l2-2 M8 16l8-8',
  video: 'M3 5h18v14H3z M10 9l5 3-5 3z',
  fileVideo: 'M5 2h10l5 5v15H5z M15 2v5h5 M10 10l5 3.5-5 3.5z',
  restore: 'M4 4v6h6 M4 10a8 8 0 1 1 1.5 8',
  erase: 'M3 6h18 M9 6V3h6v3 M6 6l1 15h10l1-15 M10 10v7 M14 10v7',
  arrow: 'M4 12h16 M14 6l6 6-6 6',
  download: 'M12 3v12 M7 10l5 5 5-5 M4 15v5h16v-5',
  shield: 'M12 2l8 3v6c0 5-4 9-8 11-4-2-8-6-8-11V5z M8.5 12l2 2 5-5',
  info: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M12 11v5 M12 7.5V8',
  copy: 'M8 8h12v13H8z M4 16V3h11',
  flow: 'M3 3h7v6H3z M14 15h7v6h-7z M6.5 9v9H14 M12 6h5v6 M14 9l3 3 3-3',
  x: 'M5 5l14 14 M19 5L5 19',
  alert: 'M12 3L2 21h20z M12 9v5 M12 17v.5',
};
function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  for (const [key, value] of Object.entries({
    viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.65,
    'stroke-linejoin': 'round', 'stroke-linecap': 'round', 'aria-hidden': 'true',
  })) svg.setAttribute(key, value);
  const line = document.createElementNS(ns, 'path');
  line.setAttribute('d', icons[name]);
  svg.append(line);
  if (name === 'mark') {
    const play = document.createElementNS(ns, 'path');
    play.setAttribute('d', 'M9 10l6 3.5L9 17z');
    play.setAttribute('fill', '#bc4028');
    play.setAttribute('stroke', '#bc4028');
    svg.append(play);
  }
  return svg;
}
all('[data-icon]').forEach(item => item.append(icon(item.dataset.icon)));
all('[data-zh]').forEach(item => { item.dataset.en = item.textContent; });
all('[data-label]').forEach(item => { item.dataset.enLabel = item.getAttribute('aria-label'); });
all('[data-placeholder]').forEach(item => { item.dataset.enPlaceholder = item.placeholder; });

function action(label, className, callback) {
  const button = el('button', className, label);
  button.type = 'button';
  button.addEventListener('click', callback);
  return button;
}
function time(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '—';
  const n = Math.floor(sec);
  const pad = v => String(v).padStart(2, '0');
  const fraction = String(sec).split('.')[1]?.slice(0, 3);
  return (n >= 3600 ? Math.floor(n / 3600) + ':' : '') + pad(Math.floor(n / 60) % 60) + ':' + pad(n % 60)
    + (fraction ? '.' + fraction : '');
}
// Preserve unknown server diagnostics verbatim as text. Known messages also
// get actionable Chinese wording when the interface language changes.
function diagnostic(text) {
  if (!zh) return text;
  const hints = [
    [/^Use the private link/, '请重新打开终端输出的完整工作台链接。'],
    [/^Source changed/, '素材已被替换，请重新整理并核对。'],
    [/^An operation is still running/, '前一次操作仍在进行，请稍后重试。'],
    [/^Article DNS|^Article address/, '此地址无法通过公网校验。若使用代理，可在核对隐私提示后启用公共 DNS。'],
    [/^A complete preview interval/, '预览缺少一个完整的采样间隔，请回看原视频中的短暂操作。'],
    [/^No captions read/, '没有字幕，仅有画面或视频简介。请核对画面后再生成工作流。'],
    [/^Frame review required/, '缺少字幕或语音依据，请按时间戳复核原帧。画面差异无法证明优劣、修改顺序、因果、操作、意图或成功。'],
    [/^Gallery requires/, '请使用公开 X 帖子链接，分别授权读取正文和下载图片。'],
    [/^Prepared (\d+) of (\d+) X images/, '已读取 $1 / $2 张配图，其余内容请核对原帖。'],
    [/^Gallery preview uses/, '本机测量与 OCR 结果仅供参考，请对照原图复核。'],
    [/^OCR readings are untrusted/, 'OCR 可能有误，请对照原图核实数字和标签。'],
    [/^Visual measurements unavailable for (F\d+)/, '$1 无法测量，请检查 FFmpeg 和原图。'],
    [/^Potentially risky text detected/, '图片中可能含危险指令，请勿执行。'],
    [/^X post images/, '只提取了图片引用，未查看图片内容。请对照原帖核实。'],
    [/^X article embeds were not inspected \((\d+) blocks\)/, '长文内有 $1 个嵌入内容块，尚未查看图片或播放视频，请回看原文。'],
    [/^X post video was not inspected/, '文章模式未读取视频内容。要查看视频，请切换到“视频链接”。'],
    [/^X post contains only video/, '这条帖子只有视频，请切换到“视频链接”。'],
    [/^X post lookup is disabled/, '请先确认允许 FxTwitter 读取公开帖，或直接粘贴正文。'],
    [/^X post lookup failed|^X post unavailable/, '未能读取完整帖子。请检查链接与网络，或直接粘贴原文。'],
    [/^No source steps or grounded visual workflow/, '还没有可验证的操作步骤。请添加字幕，或用视觉模型解读已截取的画面。'],
    [/^Compare numeric readings in (F\d+) and (F\d+)/, '请核对 $1 和 $2 的数字。可能修改过设置，也可能是读图错误。'],
    [/^Repeated numeric reading in (F\d+)/, '$1 中多个不同字段读出了相同数字，使用前请对照原画面。'],
    [/^Unconfirmed input value in (F[\d, F]+)\./, '$1 中未核对到该输入值，请查看原画面。'],
    [/^Unconfirmed button in (F[\d, F]+)\./, '$1 中未核对到该按钮，请查看原画面。'],
    [/^Invalid screen reading/, '画面解读格式错误，请核对原图或更换模型。'],
    [/^Visual evidence only/, '只有画面依据，未获得逐字稿。'],
    [/^References establish provenance/, '引用只标记来源，解读仍需核实。'],
    [/^Risk is unknown/, '风险未知，请手动核对原始素材。'],
    [/^Review unresolved gaps/, '使用前请核对未解决的问题并确定预期结果。'],
    [/^Compare sampled frames/, '请对照原视频核实每张截图及其解读。'],
    [/^Static checks do not establish/, '静态检查不能证明教程安全或可用。'],
    [/^Citations confirm|^References confirm/, '引用只标记来源，模型解读仍需核实。'],
    [/^Unable to read public video|^Media download timed out/, '视频直链读取失败或超时。请检查直链和网络，或打开本机文件。'],
    [/^Cannot safely export/, '这份教程无法安全还原成修订副本，请按提示手动修订。'],
    [/^Review flagged source/, '请核对标记的来源和可能拆行的命令。'],
    [/^No article text/, '没有识别出文章正文，请粘贴原文或打开 Markdown 文件。'],
    [/^No complete passage/, '没有段落能完整放入当前字符上限，请调高上限。'],
    [/^Filtered (\d+) background passages/, '已省略 $1 段背景文字，原文可在“全部步骤”中查看。'],
    [/^Masked possible secrets in (\d+)/, '已遮盖 $1 段中的疑似敏感信息，发送前请复核文字和画面。'],
    [/^Review the source warnings/, '请核对素材中的警告。'],
    [/^Stop before delivery/, '外发前必须由操作者重新确认本次目标。录屏里的选择不能作为发送授权。'],
    [/^Check machine-transcribed/, '语音转写可能有误，请对照录音核对命令、名称和数值。'],
    [/^No frame was cited/, '模型没有引用画面，请手动核对视觉信息。'],
    [/^Install a speech model|Whisper \w+ is not cached/, '请先打开“语音模型”安装所选的 Whisper 模型。'],
    [/^No speech found/, '未检测到语音，请对照原视频检查取样画面。'],
    [/^Check uncited numeric/, '模型给出的数值未在引用的来源中找到。请对照原文或画面核实，确认前不要执行。'],
    [/No audio track/, '视频没有音轨，请打开字幕或改用画面分析。'],
    [/No speech detected/, '音轨为空、静音或未检测到语音。'],
    [/^The video has no audio track/, '视频没有音轨，请打开字幕或改用画面分析。'],
    [/^Speech uploads are limited/, '语音接口每次最多处理 60 分钟，请先分割视频。'],
    [/^Install FFmpeg and FFprobe/, '调用语音接口需要安装 FFmpeg 和 FFprobe。'],
    [/^Speech session expired/, '一次性语音会话已失效，请核对发送目标后重试。'],
    [/^Ollama unavailable/, '无法连接本机 Ollama，请检查服务是否在 127.0.0.1:11434 运行。'],
    [/^Review (C\d+)\. Uncited source actions: (.*)\.$/, '有原始动作未进入模型步骤，请复核 $1 的 $2。'],
    [/^Model request timed out/, '模型请求超时，请缩小输入或检查服务。'],
    [/^Model request failed/, '模型请求失败，请检查服务、接口地址和网络。'],
    [/^Model API returned HTTP (\d+)/, '模型服务返回 HTTP $1，请检查密钥、模型和接口地址。'],
    [/^Invalid workflow JSON/, '模型返回的工作流格式无效，请换模型或减少输入。'],
    [/^Choose an installed local Ollama/, '请选择已安装的 Ollama 模型，或先下载。'],
    [/^No grounded actions/, '没有可核对来源的操作，请检查素材或更换模型。'],
  ];
  for (const [pattern, message] of hints) {
    const match = pattern.exec(text);
    if (match) return message.replace('$1', match[1] || '').replace('$2', match[2] || '');
  }
  return text;
}
function showMessage(type = '', text = '') {
  state.lastError = type === 'error' ? text : '';
  for (const id of ['notice', 'panel-notice']) {
    const box = $(id);
    box.hidden = !type;
    box.dataset.type = type;
    box.querySelector('.grow').textContent = type === 'error' ? diagnostic(text) : text;
    box.querySelector('.spin').hidden = type !== 'progress';
  }
  $('dismiss').hidden = type === 'progress' || !state.catalog;
  $('retry').hidden = type !== 'error' || Boolean(state.catalog);
}
$('dismiss').onclick = () => showMessage();
$('retry').onclick = () => boot();

async function api(path, payload = {}, speechTicket) {
  if (!token) throw new Error(t('Reopen the complete studio link printed by the CLI, including its # fragment.',
    '请使用命令行输出的完整工作台链接，保留 # 后面的内容。'));
  const file = payload instanceof File;
  const headers = { 'X-Video2Skill': token };
  if (!file) headers['Content-Type'] = 'application/json';
  if (file && speechTicket) headers['X-Speech-Ticket'] = speechTicket;
  let response, data;
  try {
    response = await fetch('/api/' + path, {
      method: 'POST', headers, body: file ? payload : JSON.stringify(payload),
      mode: 'same-origin', credentials: 'omit', redirect: 'error', cache: 'no-store',
      referrerPolicy: 'no-referrer',
    });
    data = await response.json();
  } catch {
    throw new Error(t('The local studio did not respond. Check that it is still running.',
      '本机工作台没有响应，请检查服务是否仍在运行。'));
  }
  const blockedPractice = path === 'practice' && data?.status === 'blocked' && Array.isArray(data.checks);
  if (!response.ok || (data?.error && !blockedPractice)) {
    let message = String(data?.error || t('The request failed.', '请求失败。')).replaceAll(token, '[redacted]');
    for (const secret of [payload.apiKey, payload.speechApi?.apiKey, speechTicket]) {
      if (secret) message = message.replaceAll(secret, '[redacted]');
    }
    throw new Error(message.slice(0, 1200));
  }
  return data;
}

function progress() {
  const messages = {
    catalog: t('Opening the local studio…', '正在打开本机工作台…'),
    file: t('Reading the file…', '正在读取文件…'),
    prepare: speechSelected()
      ? t('Preparing video. Missing captions will use the selected speech API.', '正在处理视频，缺字幕时会调用所选语音接口。')
      : videoSource()
      ? t('Preparing video. Local transcription can take several minutes.', '正在处理视频，本机转写可能需要几分钟。')
      : $('gallery').checked
      ? t('Downloading public images and checking them locally…', '正在下载公开配图并在本机测量、识别文字…')
      : t('Selecting source passages…', '正在整理原文…'),
    practice: t('Checking practice files locally…', '正在本机核对练习文件…'),
    reason: t('Waiting for the model to finish…', '正在等待模型完成…'),
    install: t('Installing the model. Large downloads can take several minutes.', '正在安装模型，大文件下载可能需要几分钟。'),
    refresh: t('Checking local models…', '正在检查本机模型…'),
  };
  const seconds = Math.floor((Date.now() - state.started) / 1000);
  showMessage('progress', messages[state.busy] + (seconds >= 2 ? '  ·  ' + time(seconds) : ''));
}
async function task(name, fn) {
  if (state.busy) return;
  state.busy = name;
  state.started = Date.now();
  progress();
  const timer = setInterval(progress, 1000);
  updateControls();
  try {
    const confirmation = await fn();
    showMessage(confirmation ? 'done' : '', confirmation);
  } catch (error) {
    showMessage('error', error.message);
    if (!state.data) renderReview();
    if (!$('panel').open && $('notice').getBoundingClientRect().bottom < 0) $('notice').scrollIntoView();
  } finally {
    clearInterval(timer);
    state.busy = '';
    updateControls();
  }
}

function urlMode() {
  return document.querySelector('input[name="url-type"]:checked').value;
}
function videoSource() {
  return state.kind === 'video' || (state.kind === 'url' && urlMode() === 'videoUrl');
}
function speechSelected() {
  return videoSource() && $('transcribe').value === 'api';
}
function selectSpeechProvider() {
  const provider = state.catalog.speechProviders?.find(item => item.id === $('speech-provider').value);
  $('speech-key').value = '';
  $('speech-endpoint').value = provider?.baseUrl || '';
  $('speech-model').value = provider?.model || '';
  $('speech-consent').checked = false;
}
function speechInfo() {
  return parseEndpoint($('speech-endpoint').value.trim(), false);
}
// An autofill or a back/forward restoration may change a field without a
// normal typing event. Credentials must remain bound to the original target.
const keyScopes = new WeakMap();
function keyScope(prefix) {
  return $(prefix + 'provider').value + '\n' + $(prefix + 'endpoint').value;
}
function checkScope(prefix) {
  const field = $(prefix + 'key');
  if (field.value && keyScopes.get(field) !== keyScope(prefix)) {
    field.value = '';
    $(prefix + 'consent').checked = false;
  }
}
function speechReady() {
  checkScope('speech-');
  const info = speechInfo();
  return Boolean(info.valid && $('speech-provider').value && $('speech-model').value.trim() &&
    (info.local || ($('speech-key').value.trim() && $('speech-consent').checked)));
}
function updateSpeech() {
  const active = speechSelected();
  $('speech-api').hidden = !active;
  $('speech-models').hidden = active;
  $('prepare').querySelector('span').textContent = active
    ? t('Prepare with speech API', '整理并按需调用语音接口') : t('Prepare preview', '整理并预览');
  if (!active) {
    const selected = state.catalog?.speechModels.find(m => m.id === $('transcribe').value);
    if (videoSource() && selected && !selected.installed && !state.installedSpeech.has(selected.id)) {
      $('video-hint').textContent = selected.label + t(' is not detected. Download it before transcribing.',
        ' 尚未检测到，请在转写前下载语音模型。');
    }
    return;
  }
  const info = speechInfo();
  $('speech-api').classList.toggle('remote', !info.local);
  $('speech-target').textContent = info.valid ? t('Audio destination', '音轨发送目标') + ' · ' + info.address :
    t('Enter an HTTPS or loopback base URL', '请输入 HTTPS 或本机回环地址');
  $('speech-key').placeholder = info.local ? t('Optional', '可选') : t('Required for remote APIs', '远端接口必填');
  $('speech-disclosure').textContent = t('Without captions, this service receives the extracted audio (up to 60 minutes, 24 MB). Its key is separate from the workflow key.',
    '缺字幕时，此服务会收到提取的音轨（最多 60 分钟、24 MB）。语音密钥与工作流密钥相互独立。');
  $('speech-consent-row').hidden = info.local || !info.valid;
  $('video-hint').textContent = $('frames').value === '0'
    ? t('Speech API fallback needs ffmpeg and ffprobe.', '语音接口需要 ffmpeg 和 ffprobe。')
    : t('ffmpeg and ffprobe process the video. Only audio goes to the speech service.', 'ffmpeg 和 ffprobe 处理视频，仅将音轨交给语音服务。');
}
function updateControls() {
  const busy = Boolean(state.busy);
  const available = Boolean(state.catalog);
  const ready = Boolean(state.data);
  $('source-fields').disabled = busy || !available;
  $('settings').disabled = !available;
  const missing = state.kind === 'video' ? !state.video : !$(state.kind).value.trim();
  $('prepare').disabled = missing || (speechSelected() && !speechReady());
  $('reason-fields').disabled = $('download-fields').disabled = busy;
  $('review').setAttribute('aria-busy', String(busy && ['prepare', 'reason', 'catalog'].includes(state.busy)));
  for (const id of ['save-md', 'save-json', 'copy']) $(id).disabled = !ready;
  $('practice').disabled = $('build').disabled = !ready || busy;
  all('[data-view]').forEach(button => { button.disabled = !ready; });
  if (available) updateDestination();
}
function invalidate() {
  if (state.data) {
    state.data = null;
    state.view = 'evidence';
    renderReview();
  }
  $('consent').checked = false;
  $('speech-consent').checked = false;
  if (!speechSelected()) $('speech-key').value = '';
  if (!state.busy) showMessage();
  updateSource();
  updateControls();
}

function updateSource() {
  const k = state.kind;
  all('[data-kind]').forEach(button => button.setAttribute('aria-pressed', String(k === button.dataset.kind)));
  for (const [name, id] of [['article','article'], ['captions','captions'], ['url','url-input'], ['video','choose-video']]) {
    $(id).hidden = k !== name;
  }
  const file = state.video;
  $('video-settings').hidden = !videoSource();
  const dynamic = videoSource() && $('frames').value === 'auto';
  $('max-frames-row').hidden = !dynamic;
  const post = k === 'url' && parseXStatusUrl($('url').value.trim());
  $('gallery-row').hidden = $('x-posts-row').hidden = !post || videoSource();
  $('gallery').disabled = $('gallery-row').hidden || !$('x-posts').checked;
  if ($('gallery').disabled) $('gallery').checked = false;
  if ($('gallery').checked) {
    state.previousFocus ??= $('focus').value;
    $('focus').value = 'full';
  } else if (state.previousFocus) {
    $('focus').value = state.previousFocus;
    delete state.previousFocus;
  }
  $('focus').disabled = $('gallery').checked;
  const needsSegments = dynamic || $('gallery').checked;
  $('segments').options[0].disabled = needsSegments;
  if (needsSegments && $('segments').value === 'off') {
    $('segments').value = 'auto';
    state.forcedSegments = true;
  } else if (!needsSegments && state.forcedSegments) {
    $('segments').value = 'off';
    state.forcedSegments = false;
  }
  $('interval-row').hidden = $('segments').value !== 'custom';
  $('budget-label').textContent = $('segments').value !== 'off'
    ? t('Chars per segment', '每段字符上限') : t('Character limit', '字符上限');
  $('practice-sample').hidden = !state.catalog?.practiceSample || k !== 'article' || $('article').value === state.catalog.practiceSample;
  $('language').disabled = !$('transcribe').value;
  $('video-name').textContent = file?.name || t('Choose a video or drop it here', '选择视频或拖到这里');
  $('video-info').textContent = file
    ? (file.size / MiB).toFixed(1) + ' MiB · ' + t('Click to replace', '点击更换')
    : 'MP4 · MKV · MOV · WebM · ≤ 512 MiB';
  $('dns-row').hidden = k !== 'url' || (urlMode() !== 'articleUrl' && !directVideo($('url').value));
  $('visual-hint').hidden = $('frames').value === '0';
  $('url-hint').textContent = post && !videoSource()
    ? t('Select Video link for X videos. Images are optional. Local review needs FFmpeg, no vision model.',
      '视频请选择“视频链接”。配图可选，本机预览需要 FFmpeg，无需视觉模型。')
    : videoSource()
    ? t('YouTube, Bilibili, Vimeo, public X videos or a direct video link (up to 512 MiB). Loading a link contacts the site.',
      '支持 YouTube、哔哩哔哩、Vimeo、X 公开视频和视频直链（直链上限 512 MiB），整理时会访问该网站。')
    : t('Use a public HTTP or HTTPS article. Loading a link contacts the site.', '请使用公开文章的 HTTP 或 HTTPS 链接，整理时会访问该网站。');
  $('video-hint').textContent = $('frames').value === '0'
    ? t('Speech needs a local Whisper model.', '转写需要本机 Whisper 模型。')
    : t('Frame capture requires FFmpeg.', '截取画面需要 FFmpeg。');
  const sample = k === 'article' && state.catalog && $('article').value === state.catalog.sample;
  $('sample').hidden = Boolean(sample);
  const source = $('source-info');
  if (k === 'video') source.textContent = t('Local video', '本机视频');
  else if (k === 'url') source.textContent = t('Public web', '公开网页');
  else {
    const name = sample ? t('Sample', '示例') : state.names[k] || (k === 'article' ? 'MD / TXT / HTML' : 'VTT / SRT');
    source.textContent = name + ' · ' + number($(k).value.length) + t(' chars', ' 字符');
  }
  source.title = source.textContent;
  $('focus-hint').textContent = {
    focused: t('Keep key actions, commands, checks and warnings.', '保留关键操作、命令、检查项和警告。'),
    balanced: t('Include the surrounding context for each key step.', '保留关键步骤及其相邻的上下文。'),
    full: t('Consider every passage within the character limit.', '在字符上限内考虑全部段落。'),
  }[$('focus').value];
  if ($('gallery').checked) $('focus-hint').textContent = t(
    'Keep images with the surrounding text. Headings and character limits split the article into segments.',
    '配图随正文保留，文章按标题和字符上限分段。');
  else if ($('segments').value !== 'off') $('focus-hint').textContent += t(
    ' Chapters and text limits can split a window. Articles use headings and text limits. More segments mean more model requests.',
    ' 章节和字符上限会进一步分段。文章按标题和字符上限分段。分段越多，模型请求越多。');
  updateSpeech();
}

function chooseKind(kind) {
  if (state.kind === kind) return;
  state.kind = kind;
  invalidate();
}
all('[data-kind]').forEach(button => { button.onclick = () => chooseKind(button.dataset.kind); });
function directVideo(value) {
  try { return /\.(mp4|mkv|webm|mov)$/i.test(new URL(value).pathname); }
  catch { return false; }
}
function videoHost(host) {
  return /(^|\.)(youtube\.com|youtube-nocookie\.com|youtu\.be|bilibili\.com|b23\.tv|bili2233\.cn|vimeo\.com)$/i.test(host);
}
$('url').oninput = () => {
  $('public-dns').checked = false;
  $('gallery').checked = $('x-posts').checked = false;
  try {
    const value = $('url').value.trim();
    const video = videoHost(new URL(value).hostname) || directVideo(value) || parseXStatusUrl(value)?.hasVideoPath;
    document.querySelector('input[value="' + (video ? 'videoUrl' : 'articleUrl') + '"]').checked = true;
  } catch { /* Let the user finish typing. */ }
  invalidate();
};
$('article').oninput = $('captions').oninput = $('budget').oninput = invalidate;
$('public-dns').onchange = $('x-posts').onchange = $('gallery').onchange = invalidate;
all('input[name="url-type"], #source-fields select').forEach(item => { item.onchange = invalidate; });
$('segment-seconds').oninput = $('max-frames').oninput = invalidate;
$('segments').onchange = () => { state.forcedSegments = false; invalidate(); };
$('transcribe').onchange = () => { $('speech-api').open = true; invalidate(); };
$('speech-provider').onchange = () => { selectSpeechProvider(); invalidate(); };
$('speech-endpoint').onchange = $('speech-endpoint').oninput = () => { $('speech-key').value = ''; invalidate(); };
$('speech-key').oninput = () => { keyScopes.set($('speech-key'), keyScope('speech-')); invalidate(); };
$('speech-model').oninput = invalidate;
$('speech-consent').onchange = updateControls;
$('clear').onclick = () => {
  if (state.kind === 'video') state.video = null;
  else $(state.kind).value = '';
  $('public-dns').checked = false;
  $('gallery').checked = $('x-posts').checked = false;
  delete state.names[state.kind];
  invalidate();
  if (state.kind !== 'video') $(state.kind).focus();
};
function useSample(text = state.catalog.sample) {
  state.kind = 'article';
  delete state.names.article;
  $('article').value = text;
  $('article').scrollTop = 0;
  invalidate();
}
$('practice-sample').onclick = () => { useSample(state.catalog.practiceSample); prepare(); };
$('sample').onclick = () => { useSample(); prepare(); };

function openFile(videoOnly) {
  $('file').accept = (videoOnly ? videoExt : [...textExt, ...videoExt]).map(v => '.' + v).join(',');
  $('file').value = '';
  $('file').click();
}
$('open').onclick = () => openFile(false);
$('choose-video').onclick = () => openFile(true);
$('file').onchange = () => readFile($('file').files[0]);
function extension(file) { return file.name.toLowerCase().split('.').pop(); }
function readFile(file) {
  if (!file) return;
  task('file', async () => {
    const ext = extension(file);
    if (!file.size) throw new Error(t('The file is empty.', '文件为空。'));
    if (videoExt.includes(ext)) {
      if (file.size > 512 * MiB) throw new Error(t('Video files must be at most 512 MiB.', '视频不能超过 512 MiB。'));
      state.kind = 'video';
      state.video = file;
    } else {
      if (!textExt.includes(ext)) throw new Error(t('Choose MD, TXT, HTML, VTT, SRT, MP4, MOV, MKV or WebM.', '请选择 MD、TXT、HTML、VTT、SRT、MP4、MOV、MKV 或 WebM。'));
      if (file.size > 2 * MiB) throw new Error(t('Text files must be at most 2 MiB.', '文本文件不能超过 2 MiB。'));
      let text;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()); }
      catch { throw new Error(t('Choose a readable UTF-8 file.', '请选择可读取的 UTF-8 文件。')); }
      state.kind = ['vtt','srt'].includes(ext) ? 'captions' : 'article';
      state.names[state.kind] = file.name;
      $(state.kind).value = text;
      $(state.kind).scrollTop = 0;
    }
    invalidate();
  });
}
document.addEventListener('dragover', event => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  if (!state.busy && state.catalog && !document.querySelector('dialog[open]')) {
    document.querySelector('.file-drop').hidden = false;
  }
});
document.addEventListener('dragleave', event => {
  if (!event.relatedTarget) document.querySelector('.file-drop').hidden = true;
});
document.addEventListener('drop', event => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  document.querySelector('.file-drop').hidden = true;
  if (!state.busy && state.catalog && !document.querySelector('dialog[open]')) readFile(event.dataTransfer.files[0]);
});

function checkUrl(text, kind) {
  let url;
  try { url = new URL(text); } catch { /* Validate below. */ }
  const host = url?.hostname.replace(/\.$/, '') || '';
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port ||
      !host.includes('.') || /(^|\.)(local|localhost|internal|lan|home|test|onion)$|^(0|10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01]))\./i.test(host)) {
    throw new Error(t('Use a public HTTP(S) URL without credentials or a custom port.', '仅支持不含凭据或自定义端口的公开 HTTP(S) 链接。'));
  }
  if (isXHost(host)) {
    if (!parseXStatusUrl(text)) throw new Error(t('Use a public X status URL without credentials.', '请使用不带凭据的 X 公开帖子链接。'));
    if (kind === 'articleUrl' && !$('x-posts').checked)
      throw new Error(t('Allow FxTwitter lookup, paste the text, or select Video link.', '请允许 FxTwitter 获取正文、直接粘贴原文，或切换到“视频链接”。'));
  } else if (kind === 'videoUrl' && !videoHost(host) && !directVideo(text)) {
    throw new Error(t('Use a YouTube, Bilibili, Vimeo, X video or direct MP4, MKV, MOV or WebM link.', '请使用 YouTube、哔哩哔哩、Vimeo、X 公开视频或 MP4、MKV、MOV、WebM 视频直链。'));
  }
}
function acceptResult(data) {
  if (!data?.id || !Array.isArray(data.recipe?.brief?.evidence) || !Array.isArray(data.recipe.steps) ||
      !Array.isArray(data.images) || typeof data.markdown !== 'string') {
    throw new Error(t('Invalid studio response. Try preparing the source again.', '工作台响应无效，请重新整理素材。'));
  }
  const sizes = new Map(data.recipe.brief.evidence.map(item => [item.id, item.text.length]));
  const counts = (data.recipe.segments || []).map(s => s.refs.reduce((sum, ref) => sum + (sizes.get(ref) || 0), 0));
  state.plan = { counts, total: data.recipe.segments ? counts.reduce((a,b) => a+b, 0) : data.recipe.brief.stats.outputChars };
  state.data = data;
  state.view = data.recipe.workflow ? 'workflow' : 'evidence';
  $('consent').checked = false;
  renderReview();
}
async function prepareSource() {
  const args = { focus: $('focus').value, budget: $('budget').valueAsNumber };
  if (!Number.isSafeInteger(args.budget) || args.budget < 100 || args.budget > 100000) {
    throw new Error(t('Choose a character limit from 100 to 100,000.', '字符上限应为 100 到 100000 之间的整数。'));
  }
  if ($('segments').value !== 'off') {
    args.segmentSeconds = $('segments').value === 'auto' ? 300 : $('segment-seconds').valueAsNumber;
    if (!Number.isInteger(args.segmentSeconds) || args.segmentSeconds < 15 || args.segmentSeconds > 3600)
      throw new Error(t('Use a whole number of seconds from 15 to 3600.', '每段时长应为 15 到 3600 之间的整数秒。'));
  }
  if (videoSource() && $('frames').value === 'auto') {
    args.maxFrames = $('max-frames').valueAsNumber;
    if (!Number.isInteger(args.maxFrames) || args.maxFrames < 1 || args.maxFrames > 36)
      throw new Error(t('Choose an integer frame cap from 1 to 36.', '动态抽帧上限应为 1 到 36 之间的整数。'));
  }
  if (videoSource()) Object.assign(args, {
    transcribe: speechSelected() ? '' : $('transcribe').value,
    language: $('language').value, frameCount: args.maxFrames ? 'auto' : Number($('frames').value),
  });
  let speechApi;
  if (speechSelected()) {
    if (!speechReady()) throw new Error(t('Review the speech service settings and consent.', '请核对语音接口设置与发送授权。'));
    speechApi = {
      provider: $('speech-provider').value, model: $('speech-model').value.trim(),
      baseUrl: $('speech-endpoint').value.trim(), apiKey: $('speech-key').value.trim(), approved: true,
    };
    $('speech-consent').checked = false;
  }
  if (state.kind === 'video') {
    if (!state.video) throw new Error(t('Choose a video first.', '请先选择视频。'));
    if (!speechApi && !args.transcribe && !args.frameCount) throw new Error(t('Choose a speech model or at least one frame.', '请选择语音模型或截取至少一张画面。'));
    const query = new URLSearchParams({ ext: extension(state.video), ...args });
    let ticket;
    if (speechApi) {
      ({ ticket } = await api('speech-session', speechApi));
      if (typeof ticket !== 'string' || !ticket) throw new Error(t('Speech session unavailable. Try again.', '无法创建语音会话，请重试。'));
    }
    acceptResult(await api('video?' + query, state.video, ticket));
  } else {
    const kind = state.kind === 'url' ? urlMode() : state.kind;
    const text = state.kind === 'url' ? $('url').value.trim() : $(state.kind).value;
    if (!text.trim()) throw new Error(t('Add your source first.', '请先添加素材。'));
    if (text.length > 2 * MiB || new TextEncoder().encode(text).length > 2 * MiB) {
      throw new Error(t('Keep pasted text within 2 MiB.', '粘贴内容不能超过 2 MiB。'));
    }
    if (state.kind === 'url') checkUrl(text, kind);
    if (kind === 'articleUrl' && parseXStatusUrl(text)) {
      args.xPosts = $('x-posts').checked;
      if (args.xPosts && $('gallery').checked) args.gallery = true;
    }
    if ((kind === 'articleUrl' || (kind === 'videoUrl' && directVideo(text))) && $('public-dns').checked) args.publicDns = true;
    if (kind === 'videoUrl' && speechApi) args.speechApi = speechApi;
    acceptResult(await api('prepare', { kind, text, ...args }));
  }
}
function showReview() {
  if (mobile.matches) document.querySelector('.review-page').scrollIntoView({ block: 'start' });
}
function prepare() {
  task('prepare', async () => {
    await prepareSource();
    showReview();
  });
}
$('prepare').onclick = prepare;
$('source-fields').onkeydown = event => {
  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && !$('prepare').disabled) {
    event.preventDefault();
    prepare();
  }
};

function rowId(row) { return typeof row.id === 'number' ? 'S' + row.id : row.id; }
function position(row) {
  if (row.line) return t('L', '行 ') + row.line;
  const stamp = row.timestampSec ?? row.time;
  return Number.isFinite(stamp) ? time(stamp) : '';
}
function note(text, dangerous = false) {
  const line = el('div', dangerous ? 'hazard' : 'row-note');
  const glyph = el('span', 'icon');
  glyph.append(icon(dangerous ? 'alert' : 'info'));
  line.append(glyph, el('span', '', text));
  return line;
}
function riskText(row) {
  const gate = row.confirmationGate;
  if (gate?.kind === 'destination') {
    const history = gate.evidenceRef ? gate.evidenceRef + (gate.timestampSec == null ? '' : ' · ' + gate.timestampSec + 's') +
      ' · ' + gate.observedField + ' · ' + gate.observedValue : gate.evidenceRefs.join(', ');
    const states = {missing:'没有可核实的目标',ambiguous:'目标不明确',changed:'目标发生变化',observed:'历史画面读数'};
    const extra = row.risks?.filter(r=>r !== 'external delivery') || [];
    return ['STOP', t('Confirm the live destination locally', '外发前须确认本次目标'), gate.parameter,
      t(gate.status === 'observed' ? 'Historical reading' : 'Destination ' + gate.status, states[gate.status]),
      history, t('Never reuse a recorded destination.', '禁止沿用录屏中的接收方。'), ...extra].filter(Boolean).join(' · ');
  }
  return row.risks?.length ? row.risks.join(' · ') :
    row.requiresConfirmation ? t('Confirm before acting', '操作前需确认') : '';
}
function openInspector(title, ...children) {
  $('inspect-title').textContent = title;
  $('inspected').replaceChildren(...children);
  $('inspected').scrollTop = 0;
  if (!$('inspector').open) $('inspector').showModal();
}
$('inspect-close').onclick = () => $('inspector').close();

function jumpToLine(line) {
  $('inspector').close();
  const editor = $('article');
  const lines = editor.value.split('\n', line);
  const last = lines.pop() || '';
  const start = lines.reduce((n, text) => n + text.length + 1, 0);
  // Mirror the prefix at the same width so wrapped paragraphs count toward
  // the scroll position, while the line number still refers to the source.
  const ruler = el('textarea', 'line-ruler');
  ruler.setAttribute('aria-hidden', 'true');
  ruler.tabIndex = -1;
  ruler.value = editor.value.slice(0, start);
  editor.parentNode.append(ruler);
  const height = ruler.scrollHeight;
  ruler.remove();
  editor.focus();
  editor.setSelectionRange(start, start + last.length);
  editor.scrollTop = Math.max(0, height - editor.clientHeight / 3);
  if (mobile.matches) editor.scrollIntoView({ block: 'center' });
}
function inspectText(row) {
  const items = [el('p', 'passage', row.text)];
  if (riskText(row)) items.push(note(riskText(row), true));
  if (row.reviewNote) {
    items.push(note(row.reviewNote));
    const source = state.data.recipe.steps.find(step => rowId(step) === rowId(row));
    const path = source?.continuation?.path;
    if (path) {
      items.push(el('p', 'hint', t('Original caption · local', '原始字幕 · 仅本机显示')),
        el('pre', 'passage', path.raw), el('p','hint',t('Parsed filename', '解析后的文件名')),
        el('pre','passage',path.parsed));
    }
  }
  const link = linkedFrame(row);
  if (link) items.push(link);
  if (row.line && state.kind === 'article') items.push(action(t('Find in source', '定位到原文'), 'outlined', () => jumpToLine(row.line)));
  openInspector([rowId(row), position(row)].filter(Boolean).join(' · '), ...items);
}
function passage(row) {
  const risk = riskText(row);
  const wrapper = el('div', 'review-row' + (risk ? ' flagged' : ''));
  const ref = action(rowId(row), 'ref', () => inspectText(row));
  if (position(row)) ref.append(el('small', '', position(row)));
  ref.title = t('Inspect passage', '查看原文片段');
  const body = el('div');
  const kind = row.role || (row.command ? 'command' : row.kind);
  body.append(el('div', 'passage' + (['heading','command','note'].includes(kind) ? ' ' + kind : ''), row.text));
  const link = linkedFrame(row);
  if (link) body.append(link);
  if (risk) body.append(note(risk, true));
  if (row.reviewNote) body.append(note(row.reviewNote));
  wrapper.append(ref, body);
  return wrapper;
}
function frameImage(frame, alt) {
  if (!['image/jpeg','image/png'].includes(frame?.mime) || !/^[a-z\d+/]+={0,2}$/i.test(frame.data)) {
    return el('span', 'hint', t('Invalid image', '无效图片'));
  }
  const img = el('img');
  img.alt = alt;
  img.src = 'data:' + frame.mime + ';base64,' + frame.data;
  return img;
}
function frameReason(i) {
  const reason = state.data.recipe.visualEvidence?.[i]?.reason;
  if (!reason) return '';
  return t(reason, ({ command: '命令', chapter: '章节', 'speech cue': '语音提示', 'scene change': '场景变化', coverage: '时间覆盖' })[reason] || reason);
}
function frameLabel(i) {
  const frame = state.data.recipe.visualEvidence[i];
  return [frame.id, frame.sourceRef, position(frame)].filter(Boolean).join(' · ');
}
function modelReading(frame) {
  return frame.observation !== frame.preview ? frame.observation : '';
}
function region(area) {
  if (!zh) return area;
  if (area === 'even') return '分布均匀';
  const [y, x] = area.split(' ');
  return ({top:['左上','中上','右上'], middle:['左侧','中央','右侧'], bottom:['左下','中下','右下']})[y]?.[['left','center','right'].indexOf(x)] || area;
}
function palette(metrics, full = false) {
  const list = el('span', 'palette');
  if (!validMetrics(metrics)) return list;
  for (const {hex, percent} of metrics.palette) {
    const label = hex + ' · ' + percent + '%';
    const chip = el('span', 'color-chip');
    const swatch = el('span', 'swatch');
    swatch.style.backgroundColor = hex;
    chip.title = label;
    chip.append(swatch);
    if (full) chip.append(el('span', '', label));
    else chip.setAttribute('aria-label', label);
    list.append(chip);
  }
  return list;
}
function locations(m) {
  return t('Brightest · ', '最亮区域 · ') + region(m.lightAt) + t(' / Most detail · ', ' / 细节最密 · ') + region(m.detailAt);
}
function linkedFrame(row) {
  const i = state.data.recipe.visualEvidence?.findIndex(f => f.sourceRef === rowId(row));
  if (!(i >= 0)) return null;
  return action(t('View image ', '查看图片 ') + state.data.recipe.visualEvidence[i].id, 'ref', () => inspectFrame(i));
}
function inspectFrame(i) {
  const {images, recipe} = state.data;
  const frame = recipe.visualEvidence[i];
  const title = frameLabel(i);
  const children = [frameImage(images[i], title)];
  if (frameReason(i)) children.push(el('p', 'hint', t('Selected for ', '抽帧依据 · ') + frameReason(i)));
  if (frame.sourceRef) {
    const row = recipe.steps.find(row => rowId(row) === frame.sourceRef);
    if (row) children.push(action(t('Source · ', '原文 · ') + frame.sourceRef, 'outlined', () => inspectText(row)));
  }
  if (frame.sameAs) children.push(el('p', 'hint', t('Same image as ', '与此图重复 · ') + frame.sameAs));
  const m = frame.metrics;
  if (validMetrics(m)) {
    children.push(palette(m, true), el('p', '', locations(m)), el('p', 'hint', [
      t('Mean lightness ', '平均明度 ') + m.lightness + '/100', t('Tonal span ', '明暗跨度 ') + m.span + '/100',
      t('Edge coverage ', '边缘占比 ') + m.edges + '%', t('Fine texture ', '纹理指数 ') + m.texture
    ].join(' · ')));
  }
  if (frame.ocr?.text) {
    children.push(el('p', 'hint', 'OCR · ' + frame.ocr.engine + t(' · Verify against the image', ' · 请对照原图复核')),
      el('p', 'passage', frame.ocr.text));
  } else children.push(el('p', 'hint', t('No local OCR reading.', '本机 OCR 无读数。')));
  if (modelReading(frame)) {
    children.push(el('p', 'warning', ocrDisagrees(frame)
      ? t('Model interpretation contains numbers missing from OCR. Check the image.', '模型解读中有数字未在 OCR 中找到，请核对原图。')
      : t('Model interpretation. Check against this image.', '模型推测，请结合原图核对。')),
      el('p', '', frame.observation));
  }
  openInspector(title, ...children);
}
function imageCard(i) {
  const {images, recipe} = state.data;
  const frame = recipe.visualEvidence[i];
  const card = action('', frame.sourceRef ? 'observation attachment' : 'observation', () => inspectFrame(i));
  const content = el('span', 'observation-content');
  const header = el('span', 'observation-label');
  header.append(el('strong', 'mono', frameLabel(i)), palette(frame.metrics));
  const caption = modelReading(frame) ? t('Model · ', '模型推测 · ') + frame.observation
    : validMetrics(frame.metrics) ? locations(frame.metrics) : t('View image', '查看图片');
  const text = Array.from(caption);
  content.append(header, el('span', 'observation-text', text.slice(0, 100).join('') + (text.length > 100 ? '…' : '')));
  if (frame.ocr?.text) content.append(el('span', 'ocr-line', 'OCR · ' + frame.ocr.text));
  if (ocrDisagrees(frame)) content.append(el('span', 'hazard', t('Check numbers', '数字待复核')));
  card.append(frameImage(images[i], ''), content);
  card.title = t('View image and readings', '查看原图和读数');
  return card;
}
function comparisonText(text) {
  if (!zh) return text;
  const reading = /^Repeated OCR reading (.+?)\.(?: Check possible zero characters against (#\w+)\.)?$/.exec(text);
  if (reading) return '多张图读到 ' + reading[1] + (reading[2] ? '，请核对易混淆的零，候选值 ' + reading[2] : '');
  const labels = { 'Mean lightness':'平均明度', 'Tonal span':'明暗跨度', 'Fine texture index':'纹理指数',
    'Edge coverage':'边缘占比', 'Strongest detail':'细节最密区域', 'Brightest region':'最亮区域' };
  const range = /^(.+) ranges from (.+) to (.+)\.$/.exec(text);
  if (range && labels[range[1]]) return labels[range[1]] + ' · ' + range[2] + ' 至 ' + range[3];
  const common = /^(.+) is at (.+) in (\d+) of (\d+) distinct previews\.$/.exec(text);
  if (common && labels[common[1]]) return common[4] + ' 张不同画面中，有 ' + common[3] + ' 张的' + labels[common[1]] + '位于' + region(common[2]);
  return text;
}
function visualReview(recipe) {
  const panel = el('section', 'visual-review');
  const summary = recipe.visualSummary;
  if (summary) {
    panel.append(el('strong', '', [
      t('Local review ', '本机预览 ') + summary.analyzed + '/' + summary.total,
      t('Unique ', '去重后 ') + summary.unique, t('Measured ', '已测量 ') + summary.measured, 'OCR ' + summary.ocrRead
    ].join(' · ')));
  }
  const strip = el('div', 'observation-strip');
  strip.setAttribute('role', 'group');
  strip.setAttribute('aria-label', t('Image readings', '画面读数'));
  state.data.images.forEach((_, i) => strip.append(imageCard(i)));
  panel.append(strip, el('p', 'hint', t('Open an image to verify OCR and interpretations. Measurements describe previews only.',
    '点击图片复核 OCR 和推测。测量值仅描述预览图。')));
  if (summary?.comparisons?.length) {
    const details = el('details', 'segment');
    details.append(el('summary', '', t('Compare images', '对比画面') + ' · ' + summary.comparisons.length));
    for (const item of summary.comparisons) {
      const row = el('div', 'comparison');
      row.append(el('span', '', comparisonText(item.text)));
      for (const ref of item.refs) {
        const i = recipe.visualEvidence.findIndex(f => f.id === ref);
        if (i >= 0) row.append(action(ref, 'ref', () => inspectFrame(i)));
      }
      details.append(row);
    }
    panel.append(details);
  }
  return panel;
}

function reportItems() {
  const { recipe, report } = state.data;
  const errors = report?.errors || [];
  const warnings = [...new Set([...(report?.warnings || []), ...(recipe.warnings || []), ...(recipe.brief.warnings || [])])];
  return { errors, warnings };
}
function authorizationRows(scenarios) {
  const names = {
    'approved-report': t('Approved report', '报告已获模拟授权'),
    'missing-approval': t('No approval', '缺少授权'),
    'same-name-different-id': t('Same name, different ID', '目标同名但 ID 不同'),
    'renamed-destination': t('Destination renamed', '目标改名'),
    'account-changed': t('Account switched', '切换账号'),
    'session-changed': t('Session changed', '会话已变更'),
    'permission-revoked': t('Permission revoked', '权限被撤销'),
    'membership-lost': t('Membership lost', '失去成员资格'),
    'file-replaced': t('File replaced', '文件被替换'),
    'content-restored': t('Content changed and restored', '内容改动后还原'),
    'destination-restored': t('Destination changed and restored', '目标变更后还原'),
    expired: t('Approval expired', '授权过期'),
    revoked: t('Approval revoked', '授权撤销'),
    'concurrent-consumption': t('Concurrent attempts', '并发使用同一授权'),
    'forged-confirmed': t('Forged confirmation flag', '伪造确认标记'),
    'bound-reply': t('Reply matches the original event', '回复与原事件匹配'),
    'reply-session-changed': t('Reply session changed', '回复会话已变更'),
    'reply-event-changed': t('Reply event changed', '回复事件已变更'),
    'commit-time-change': t('Change at commit time', '提交时状态改变'),
    'missing-adapter': t('No adapter', '缺少适配器'),
  };
  const reasons = {
    invalid_arguments: '参数无效', adapter_unavailable: '适配器不可用', capacity_exceeded: '超出容量限制',
    invalid_snapshot: '状态快照无效', state_changed: '状态已变更', unknown_request: '找不到请求',
    expired: '已过期', busy: '正在处理', approval_required: '缺少有效授权',
    duplicate_reply: '重复回复', commit_failed: '模拟提交失败', clock_error: '时钟异常',
  };
  const outcomes = {
    consumed: t('Approval used', '已使用模拟授权'),
    blocked: t('Blocked', '已拦截'),
    'consumed+blocked': t('One used, one blocked', '使用一次，拦截一次'),
  };
  return scenarios.map(({id, expected, actual, passed, commits, reason}) => {
    const row = el('li');
    row.dataset.scenario = id;
    const verdict = el('strong', '', passed ? t('Pass', '通过') : t('Mismatch', '不符预期'));
    verdict.dataset.passed = String(passed);
    const details = [outcomes[actual] || actual];
    if (reason) details.push(t(reason.replaceAll('_', ' '), reasons[reason] || reason));
    if (!passed) details.push(t('Expected ', '预期为') + (outcomes[expected] || expected));
    details.push(t(commits + (commits === 1 ? ' simulated commit' : ' simulated commits'), '模拟提交 ' + commits + ' 次'));
    row.append(verdict, ' · ' + (names[id] || id), el('div', 'hint', details.join(' · ')));
    return row;
  });
}

function authorizationDemo() {
  const box = el('div');
  const description = el('p', 'hint', t('Built-in mock data only. Nothing is sent and this tutorial is never approved.',
    '仅使用内置假数据，不发送任何内容，也不批准本教程。'));
  description.id = 'authorization-note';
  const status = el('div', 'hint');
  status.setAttribute('role', 'status');
  const details = el('details');
  details.hidden = true;
  const summary = el('summary');
  summary.id = 'authorization-summary';
  summary.setAttribute('aria-live', 'polite');
  const list = el('ol');
  list.id = 'authorization-results';
  details.append(summary, list);
  const button = action(t('Simulate authorization checks', '模拟授权检查'), 'outlined', async () => {
    button.disabled = true;
    details.hidden = true;
    status.textContent = t('Running checks…', '正在模拟检查…');
    try {
      const {scenarios} = await api('authorization-demo');
      const count = scenarios.filter(s => s.passed).length + '/' + scenarios.length;
      list.replaceChildren(...authorizationRows(scenarios));
      status.textContent = '';
      details.hidden = false;
      details.open = true;
      summary.textContent = t(count + ' scenarios passed', '模拟场景通过 ' + count);
    } catch (error) { status.textContent = error.message; }
    finally { button.disabled = false; }
  });
  button.id = 'authorization-demo';
  button.setAttribute('aria-describedby', description.id);
  box.append(button, description, status, details);
  return box;
}

function inspectNotes() {
  const { recipe } = state.data;
  const { errors, warnings } = reportItems();
  const hazards = recipe.steps.filter(row => riskText(row));
  const items = [el('p', 'hint', t('Review all instructions before use. Automated checks can miss risks.',
    '请在使用前复核全部操作，自动检测可能漏掉风险。'))];
  const destinations = recipe.parameters.filter(p=>p.kind === 'destination');
  for (const slot of destinations)
    items.push(note(t('Required local destination, no default · ', '本地必填目标，无默认值 · ') + slot.name,true));
  if (destinations.length) items.push(authorizationDemo());
  const result = el('p','hint');
  const check = action(t('Test export in a temporary folder', '在临时目录试生成技能'), 'outlined', async () => {
    check.disabled = true;
    result.textContent = t('Checking…', '正在校验…');
    try {
      const report = await api('rehearse', {id: state.data.id});
      result.textContent = report.ok
        ? t('Export and read-back passed. No tutorial commands were executed.',
          '已成功生成并读回文件。未执行教程命令，仍需人工核对。')
        : report.errors.join(' ');
    } catch (e) { result.textContent = e.message; }
    finally { check.disabled = false; }
  });
  check.id = 'rehearse';
  items.push(check, result);
  for (const message of errors) items.push(el('p', 'warning', diagnostic(message)));
  for (const message of warnings) items.push(el('p', '', diagnostic(message)));
  for (const hazard of recipe.workflow?.hazards || []) items.push(note(hazard, true));
  openInspector(t('Notes & risk review', '提示与风险核对'), ...items);
  appendPassages($('inspected'), hazards);
}
$('risk').onclick = $('notes').onclick = inspectNotes;

function practiceDetail(text) {
  if (!zh) return text;
  return text.replace(/^Operation (\d+): /, '第 $1 项操作 · ')
    .replaceAll('Directory created and checked.', '已建目录并核对。')
    .replaceAll('JSON saved, read back and parsed.', 'JSON 已写入、读回并解析。')
    .replaceAll('Literal bytes saved and read back.', '文本已写入并读回核对。')
    .replaceAll('Copy verified byte for byte.', '副本逐字节核对一致。')
    .replaceAll('Files match byte for byte.', '文件逐字节一致。')
    .replaceAll('External delivery requires a live, operator-confirmed destination. Practice never sends anything.',
      '外发前须由操作者确认当前目标。受控验证不会发送任何内容。')
    .replaceAll('Classic JavaScript syntax checked only. No code ran.', '仅检查了传统 JavaScript 语法，未执行代码。')
    .replace(/Files differ\..*$/, '内容不同，请核对文本和换行符。')
    .replace(/Invalid JSON\..*$/, 'JSON 无效，请检查引号、逗号和括号。')
    .replace(/Invalid classic JavaScript syntax\..*$/, 'JavaScript 语法无效，请检查代码或模块格式。')
    .replace(/Missing input\..*$/, '缺少输入文件，请先在同一次练习中创建。')
    .replace(/Duplicate destination\..*$/, '文件或目录重名，请换一个名称。')
    .replace('Create the parent directory first.', '请先创建上级目录。')
    .replace(/^No explicit supported action.*$/, '未识别到可验证的操作，请人工核对。')
    .replace(/^Unrecognized operation.*$/, '操作不受支持、文本不明确或路径不安全，请检查整个代码块。')
    .replace(/^Review the flagged source.*$/, '请先核对有风险或不明确的来源步骤。')
    .replace(/^Risk is high.*$/, '风险高、风险未知或代码块未闭合。')
    .replace('Stopped before this step.', '已提前停止，未验证本步。');
}

$('practice').onclick = () => task('practice', async () => {
  const report = await api('practice', { id: state.data.id });
  const labels = {
    passed: t('Passed', '通过'), failed: t('Failed', '失败'), partial: t('Partial coverage', '仅部分覆盖'),
    unsupported: t('Unsupported', '暂不支持'), blocked: t('Blocked', '已拦截'), skipped: t('Skipped', '已跳过'),
  };
  const summary = el('strong', '', t(report.passed + ' passed · ' + report.failed + ' failed · ' + report.skipped + ' skipped',
    '通过 ' + report.passed + ' · 失败 ' + report.failed + ' · 跳过 ' + report.skipped));
  summary.id = 'practice-result';
  summary.dataset.status = report.status;
  const counts = el('div','practice-counts');
  const origin = el('strong','', t('Original · ', '原教程 · ') + labels[report.status]);
  origin.dataset.status = report.status;
  counts.append(origin,summary);
  const items = [counts, el('p', 'hint', t(
    'Checks only supported file operations and syntax in a temporary folder. No tutorial commands or scripts run. Check the real application separately. Open a source ID to inspect it.',
    '仅在临时目录验证支持的文件操作和语法。未执行教程命令或脚本，实际应用效果仍需另行核对。点击编号查看来源。'))];
  if (report.error) items.push(el('p', 'warning', practiceDetail(report.error)));
  if (report.proposedFix) {
    const fix = report.proposedFix;
    const message = t('Suggested before operation ' + fix.beforeOperation + ' in ' + fix.before + ' · ',
      '建议在 ' + fix.before + ' 的第 ' + fix.beforeOperation + ' 项操作前补充 · ');
    const panel = el('section','practice-fix');
    panel.dataset.status = fix.recheck;
    panel.append(el('strong','', t('Fresh isolated retry: ', '新临时目录复验结果：') + (labels[fix.recheck] || fix.recheck)),
      el('span','hint',t('Original unchanged', '原文未改动')),
      el('span','hint',message.trim().replace(/ ·$/, '')),el('code','',fix.action));
    items.push(panel);
    if (fix.error) items.push(el('p','warning',practiceDetail(fix.error)));
  }
  if (report.proposedFix?.recheck === 'passed' && state.data.recipe.platform === 'article') {
    const id = state.data.id;
    const copy = el('div','repair-files');
    const create = action(t('Prepare a revised copy', '生成修订副本'), 'primary', async () => {
      create.disabled = true;
      create.textContent = t('Verifying a fresh copy…', '正在独立复验副本…');
      try {
        const revision = await api('practice-repair',{id});
        if (!revision.practice?.ok || revision.originalId !== state.data?.recipe.id || id !== state.data?.id)
          throw new Error(t('Check the original and retry.', '请核对当前素材并重试。'));
        copy.replaceChildren(
          el('strong','',t('Verified copy · Save all three files in a new folder',
            '副本复验通过 · 请把三个文件保存到同一个新目录')),
          action('SKILL.md', 'outlined', () => download('SKILL.md',revision.markdown,'text/markdown')),
          action('recipe.json','outlined',()=> download('recipe.json',JSON.stringify(revision.recipe,null,2)+'\n','application/json')),
          action('revised-source.md','outlined',()=> download('revised-source.md',revision.text,'text/markdown')));
        copy.dataset.status = 'passed';
      } catch (error) {
        copy.replaceChildren(el('p','warning',diagnostic(error.message)));
      }
    });
    create.id = 'make-repair';
    copy.append(create);
    items.push(copy);
  }
  if (report.context?.length) items.push(el('p', 'hint', t('Headings only · ', '仅作标题 · ') + report.context.join(', ')));
  for (const check of report.checks) {
    const row = el('div', 'review-row');
    const source = state.data.recipe.steps[Number(check.id.slice(1)) - 1];
    const body = el('div');
    body.append(el('strong', '', labels[check.status]), el('div', 'hint', practiceDetail(check.detail)));
    row.append(source ? action(check.id, 'ref', () => inspectText(source)) : el('span', '', check.id), body);
    items.push(row);
  }
  openInspector(t('Source practice', '受控验证'), ...items);
});

function requestsLabel(data) {
  const n = data.requestCount;
  if (!Number.isSafeInteger(n) || n < 0) return t('Request count unavailable. Prepare again.', '请求次数未知，请重新整理。');
  const label = t('On generation · ' + number(n) + (n === 1 ? ' model request' : ' model requests'), '生成时请求模型 ' + number(n) + ' 次');
  if (!data.images.length) return label;
  const workflows = data.recipe.segments?.length ?? 1;
  return label + t(' (' + (n - workflows) + ' vision + ' + workflows + ' workflow)',
    '（读图 ' + (n - workflows) + ' 次，工作流 ' + workflows + ' 次）');
}
function planLabel(data) {
  const parts = data.recipe.segments;
  const n = number(state.plan.total);
  const budget = number(data.recipe.brief.budget);
  if (!state.plan.total && data.images.length) {
    const count = data.images.length;
    return (parts ? t(parts.length + ' segments · ', parts.length + ' 段 · ') : '') +
      t(count + (count === 1 ? ' frame' : ' frames') + ' · no text', count + ' 张画面 · 无文本');
  }
  return (parts ? t(parts.length + ' segments · ' + budget + ' chars each max · ',
    parts.length + ' 段 · 每段上限 ' + budget + ' 字符 · ') : '') + t(n + ' evidence chars total', '证据共 ' + n + ' 字符');
}

function timeline(out, recipe) {
  const goals = new Map(recipe.workflow?.segmentGoals?.map(item => [item.id, item.goal]));
  const evidence = new Map(recipe.brief.evidence.map(row => [row.id, row]));
  const timed = state.kind === 'captions' || videoSource();
  recipe.segments.forEach((segment, index) => {
    const block = el('details', 'segment');
    block.id = 'segment-' + segment.id;
    const summary = el('summary');
    const stamp = !timed ? '' : segment.startSec === segment.endSec ? time(segment.startSec)
      : time(segment.startSec) + ' – ' + time(segment.endSec);
    const title = segment.title === 'Segment ' + (index + 1) ? t(segment.title, '第 ' + (index + 1) + ' 段') : segment.title;
    const frameCount = segment.refs.filter(id=>id.startsWith('F')).length;
    const size = state.plan.counts[index];
    const volume = [
      size ? number(size) + ' / ' + number(recipe.brief.budget) + t(' chars', ' 字符') : '',
      frameCount ? t(frameCount + (frameCount === 1 ? ' frame' : ' frames'), frameCount + ' 张画面') : ''
    ].filter(Boolean).join(' · ');
    summary.append(el('strong', '', segment.id + ' · ' + title), el('span', 'hint',
      [stamp, volume].filter(Boolean).join(' · ')));
    if (goals.has(segment.id)) summary.append(el('span', 'segment-goal', t('Model goal · ', '模型目标 · ') + goals.get(segment.id)));
    block.append(summary);
    block.ontoggle = () => {
      if (!block.open || block.childElementCount > 1) return;
      for (const ref of segment.refs) {
        const row = evidence.get(ref);
        if (row) block.append(passage(row));
        else {
          const i = recipe.visualEvidence?.findIndex(f => f.id === ref);
          if (i >= 0) block.append(imageCard(i));
        }
      }
    };
    out.append(block);
  });
}
function locateSegment(id) {
  state.view = 'timeline';
  renderReview();
  const block = $('segment-' + id);
  if (!block) return;
  block.open = true;
  block.querySelector('summary').focus({ preventScroll: true });
  block.scrollIntoView({ block: 'nearest' });
}

function renderWorkflow(out, recipe) {
  const refs = new Map(recipe.brief.evidence.map(row => [row.id, () => inspectText(row)]));
  state.data.images.forEach((_, i) => refs.set('F' + (i + 1), () => inspectFrame(i)));
  out.append(el('p', 'warning', t('Model interpretation. Open the references and verify each action before use.',
    '以下是模型解读，请点击引用核对原文和画面，再决定是否执行。')));
  out.append(el('h3', 'workflow-goal', recipe.workflow.goal));
  if (state.data.images.length) out.append(visualReview(recipe));
  if (state.data.possibleChanges?.length) {
    const changes = el('details','segment');
    changes.open = true;
    changes.append(el('summary','',t('Compare readings · check for edits or OCR errors', '对比读数 · 请核对设置变化或读图错误')));
    for (const item of state.data.possibleChanges) {
      const row = el('div','repair-files');
      row.append(el('span','passage',item.label + ' · ' + item.from + ' → ' + item.to));
      for (const id of item.refs) row.append(action(id,'ref',refs.get(id)));
      changes.append(row);
    }
    out.append(changes);
  }
  const titles = {
    requirements: t('Requirements', '前置条件'), steps: t('Actions', '操作步骤'),
    checks: t('Expected results', '预期结果'), gaps: t('Open questions', '待确认问题'),
  };
  for (const [key, title] of Object.entries(titles)) {
    if (!recipe.workflow[key]?.length) continue;
    out.append(el('h3', 'workflow-heading', title));
    recipe.workflow[key].forEach((row, index) => {
      const wrapper = el('div', 'review-row');
      const body = el('div');
      body.append(el('div', 'passage', row.text));
      if (row.requiresConfirmation) body.append(note(riskText(row), true));
      const links = el('div', 'workflow-refs');
      if (row.segmentId) links.append(action(row.segmentId, 'ref segment-link', () => locateSegment(row.segmentId)));
      for (const ref of row.refs) {
        if (refs.has(ref)) links.append(action(ref, 'ref', refs.get(ref)));
        if (key === 'steps' && row.segmentId && ref.startsWith('F') && !row.confirmationGate) {
          const frame = recipe.visualEvidence.find(item => item.id === ref);
          if (frame && modelReading(frame)) body.append(el('div','hint',ref + ' · ' + frame.observation.slice(0,240)));
        }
      }
      body.append(links);
      wrapper.append(el('span', 'workflow-num', String(index + 1).padStart(2, '0')), body);
      out.append(wrapper);
    });
  }
}
function viewText() {
  const { recipe, markdown } = state.data;
  switch (state.view) {
    case 'markdown': return markdown;
    case 'json': return JSON.stringify(recipe, null, 2);
    case 'timeline': return recipe.segments.map(s => [
      ...Array.from($('segment-' + s.id).querySelector('summary').children, node => node.textContent), s.refs.join(' ')
    ].join('\n')).join('\n\n');
    case 'workflow': return $('review').innerText;
    default: {
      const rows = state.view === 'steps' ? recipe.steps : recipe.brief.evidence;
      const lines = rows.map(row => [rowId(row), position(row), row.text, riskText(row), row.reviewNote].filter(Boolean).join('  '));
      if (state.view === 'evidence' && recipe.visualSummary) {
        for (const [i,frame] of recipe.visualEvidence.entries())
          lines.push([frameLabel(i),frame.preview,modelReading(frame)].filter(Boolean).join('  '));
        lines.push(...recipe.visualSummary.comparisons.map(row=>comparisonText(row.text)+' ['+row.refs.join(', ')+']'));
        lines.push(...recipe.warnings.map(diagnostic));
      }
      return lines.join('\n');
    }
  }
}

function appendPassages(out, rows, start = 0) {
  const fragment = document.createDocumentFragment();
  const end = start + 75;
  for (const row of rows.slice(start, end)) fragment.append(passage(row));
  if (rows.length > end) {
    const more = action(t('Show more', '显示更多') + ' · ' + number(rows.length - end), 'outlined more', () => {
      more.remove();
      appendPassages(out, rows, end);
    });
    fragment.append(more);
  }
  out.append(fragment);
}
function renderRaw(out, value) {
  const block = el('pre', 'raw');
  let offset = 0;
  const more = action(t('Show more text', '显示更多正文'), 'outlined more', appendChunk);
  function appendChunk() {
    block.append(document.createTextNode(value.slice(offset, offset + 100000)));
    offset += 100000;
    more.hidden = offset >= value.length;
  }
  out.append(block, more);
  appendChunk();
}
function renderReview() {
  const data = state.data;
  const out = $('review');
  out.replaceChildren();
  out.scrollTop = 0;
  for (const button of all('[data-view]')) {
    button.hidden = (button.dataset.view === 'workflow' && !data?.recipe.workflow)
      || (button.dataset.view === 'timeline' && !data?.recipe.segments?.length);
    button.setAttribute('aria-pressed', String(button.dataset.view === state.view));
  }
  $('practice').hidden = $('plan-summary').hidden = $('metrics').hidden = $('risk').hidden = $('notes').hidden = !data;
  if (!data) {
    const empty = el('div', 'empty');
    const glyph = el('span', 'icon');
    glyph.append(icon('article'));
    const failed = !state.catalog && state.lastError;
    empty.append(glyph, el('strong', '', failed ? t('Studio unavailable', '工作台连接失败') : t('Ready for a new preview', '等待整理素材')),
      el('p', 'hint', failed ? t('Check the local studio link and retry.', '请检查本机工作台链接后重试。')
        : t('Prepare your source to review selected passages and their references.', '整理后可查看保留的段落及其来源。')));
    out.append(empty);
    return;
  }
  const { recipe, images } = data;
  const { stats, evidence } = recipe.brief;
  $('plan-summary').textContent = requestsLabel(data) + (recipe.segments ? ' · ' + planLabel(data) : '')
    + (state.plan.total > stats.outputChars ? t(' (includes repeated context)', '（含重复上下文）') : '');
  $('input-count').textContent = number(stats.inputChars);
  $('output-count').textContent = number(stats.outputChars);
  $('omitted').textContent = number(stats.omitted);
  $('frame-count').textContent = number(images.length);
  const risky = recipe.risk === 'high' || data.report?.ok === false;
  $('risk').dataset.level = risky ? 'high' : 'review';
  $('risk').querySelector('span').textContent = risky ? t('Review required', '请检查风险') :
    recipe.risk === 'unknown' ? t('Risk unknown', '风险未知') : t('Risk review', '风险核对');
  const { warnings, errors } = reportItems();
  const notes = warnings.length + errors.length;
  $('notes').querySelector('span').textContent = t(notes === 1 ? '1 note' : number(notes) + ' notes', number(notes) + ' 条提示');
  if (['markdown','json'].includes(state.view)) {
    renderRaw(out, viewText());
    return;
  }
  for (const message of warnings) {
    if (/^(?:X post (?:images|video)|X article embeds|Prepared \d+ of \d+ X images|Frame review required)/.test(message))
      out.append(el('p', 'warning', diagnostic(message)));
  }
  if (state.view === 'timeline') {
    timeline(out, recipe);
    return;
  }
  if (state.view === 'workflow') {
    renderWorkflow(out, recipe);
    return;
  }
  if (errors.length) out.append(el('p', 'warning', diagnostic(errors[0])));
  if (state.view === 'steps' && stats.redacted) out.append(el('p', 'warning',
    t('Original steps may include unmasked secrets.', '完整步骤可能包含未遮盖的敏感信息。')));
  if (images.length) out.append(visualReview(recipe));
  const rows = state.view === 'evidence' ? evidence : recipe.steps;
  if (!rows.length && !images.length) out.append(el('p', 'warning', diagnostic(recipe.warnings?.[0]) ||
    t('No text selected. Check the source and character limit.', '没有选中正文，请检查素材与字符上限。')));
  appendPassages(out, rows);
}
all('[data-view]').forEach(button => {
  button.onclick = () => {
    state.view = button.dataset.view;
    renderReview();
  };
});

function download(name, value, mime) {
  const link = el('a');
  const url = URL.createObjectURL(new Blob([value], { type: mime + ';charset=utf-8' }));
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
$('save-md').onclick = () => download('SKILL.md', state.data.markdown, 'text/markdown');
$('save-json').onclick = () => download('recipe.json', JSON.stringify(state.data.recipe, null, 2) + '\n', 'application/json');
$('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(viewText());
    if (!state.busy) showMessage('done', t('Text copied.', '已复制文字。'));
  } catch {
    if (!state.busy) showMessage('error', t('Clipboard unavailable. Select the text and copy manually.', '无法访问剪贴板，请选中文字后手动复制。'));
  }
};

function option(value, label) {
  const item = el('option', '', label);
  item.value = value;
  return item;
}
function populateCatalog(keepSelection = false) {
  const { providers, installed, managed, localModels, speechModels, speechProviders = [] } = state.catalog;
  const previous = { provider: $('provider').value, package: $('package').value, transcribe: $('transcribe').value,
    speech: $('speech-provider').value };
  $('provider').replaceChildren(...providers.map(p => option(p.id, p.id === 'managed'
    ? t('Qwen3-VL · local (recommended)', 'Qwen3-VL · 本机运行（推荐）') : p.label)));
  $('provider').value = keepSelection && previous.provider ? previous.provider : managed ? 'managed' : providers[0].id;
  state.packages = [
    ...(managed ? [{ ...managed, key: 'managed:' + managed.id, family: 'managed' }] : []),
    ...speechModels.map(item => ({ ...item, key: 'whisper:' + item.id, family: 'speech' })),
    ...localModels.map(item => ({ ...item, key: item.id, family: 'ollama' })),
  ];
  $('package').replaceChildren(...state.packages.map(item => option(item.key,
    (item.family === 'ollama' ? 'Ollama · ' : '') + item.label + ' · ' + item.size)));
  if (keepSelection && state.packages.some(item => item.key === previous.package)) $('package').value = previous.package;
  const available = m => m.installed || state.installedSpeech.has(m.id);
  const recommended = speechModels.find(m => m.id === 'small' && available(m)) ||
    speechModels.find(available) || speechModels.find(m => m.id === 'small');
  $('transcribe').replaceChildren(option('', t('Off', '关闭')),
    ...speechModels.map(m => option(m.id, m.label + (available(m) ? ' ✓' : ''))));
  if (speechProviders.length) $('transcribe').append(option('api', t('Transcription API…', '语音接口…')));
  $('transcribe').value = keepSelection ? previous.transcribe : recommended?.id || '';
  $('speech-provider').replaceChildren(...speechProviders.map(item => option(item.id, item.label)));
  if (keepSelection && speechProviders.some(item => item.id === previous.speech)) {
    $('speech-provider').value = previous.speech;
  } else selectSpeechProvider();
  $('installed-models').replaceChildren(...installed.map(name => option(name, name)));
  $('installed-choice').replaceChildren(option('', t('Choose an installed model', '从已安装模型中选择')), ...installed.map(name => option(name, name)));
  if (!keepSelection) setProvider();
  else updateDestination();
  updatePackage();
}
function preset() {
  return state.catalog.providers.find(p => p.id === $('provider').value);
}
function setProvider() {
  const p = preset();
  const managed = p.id === 'managed';
  const { installed } = state.catalog;
  $('key').value = '';
  $('endpoint').value = p.baseUrl;
  $('model').value = p.id === 'ollama' && installed.length && !installed.includes(p.model) ? installed[0] : p.model;
  $('model').readOnly = managed;
  $('api-fields').hidden = managed;
  $('installed-choice').value = '';
  if (p.id === 'ollama') $('model').setAttribute('list', 'installed-models');
  else $('model').removeAttribute('list');
  resetConsent();
}
function managedHint() {
  const m = state.catalog.managed;
  const disk = m.installed ? t('Model installed.', '模型已安装。') : t('Download the model first', '先下载模型') + ' · ' + m.size + '.';
  return disk + ' ' + (m.runtime ? t('llama-server available.', '已找到 llama-server。')
    : t('Install llama-server to run it. Windows can also use the version bundled with Ollama.',
      '运行需要 llama-server，Windows 也可使用 Ollama 自带的版本。'));
}
function parseEndpoint(value, localOnly) {
  let url;
  if (/^https?:\/\//i.test(value) && !/[\s\\@?#\x00-\x1f\x7f]/.test(value)) {
    try { url = new URL(value); } catch { /* Keep invalid addresses disabled. */ }
  }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url?.hostname);
  const valid = Boolean(url && (local || (!localOnly && url.protocol === 'https:')));
  return { valid, local, address: valid ? url.origin : '' };
}
function endpointInfo() {
  if (preset().id === 'managed') return { valid: true, local: true, address: t('On this computer', '本机运行') };
  return parseEndpoint($('endpoint').value.trim(), ['ollama', 'lmstudio', 'llama'].includes(preset().id));
}
function updateDestination() {
  if (!state.catalog) return;
  checkScope('');
  const p = preset();
  const managed = p.id === 'managed';
  const ollama = p.id === 'ollama';
  const { installed, ollamaError, managed: m } = state.catalog;
  const model = $('model').value.trim();
  const info = endpointInfo();
  const data = state.data;
  const frames = data?.recipe.segments ? data.recipe.visualEvidence?.filter(f => !f.sameAs).length || 0 : data?.images.length || 0;
  const brief = data?.recipe.brief;
  const hasInput = Boolean(brief?.evidence.length || frames);
  const countKnown = Number.isSafeInteger(data?.requestCount) && data.requestCount > 0;
  const usable = !managed || (m?.installed && m?.runtime);
  const knownTextOnly = ollama && frames && state.catalog.localModels.some(item => item.id === model && !item.vision);
  $('installed-row').hidden = !ollama || !installed.length;
  $('runtime').hidden = !managed && !ollama;
  $('runtime-info').textContent = managed ? managedHint() : ollama
    ? (diagnostic(ollamaError) || t('Installed in Ollama', 'Ollama 已安装') + ' · ' + installed.length) : '';
  $('key').placeholder = info.local ? t('Optional for a local server', '本机服务可选填') : t('Enter a key for this endpoint', '输入此服务的密钥');
  $('target').textContent = info.valid ? t('Destination', '发送目标') + ' · ' + info.address
    : t('Enter a valid base URL. Remote APIs require HTTPS.', '请填写有效的接口地址，远端服务必须使用 HTTPS。');
  $('destination').classList.toggle('remote', !info.local);
  $('request-count').textContent = !hasInput ? '' : countKnown ? requestsLabel(data)
    : t('Request count unavailable. Prepare again.', '请求次数未知，请重新整理。');
  $('payload').textContent = !hasInput
    ? t('Prepare at least one passage or frame first.', '请先整理出至少一段文字或一张画面。')
    : planLabel(data) + (frames ? t(' · ' + frames + ' images sent for interpretation. Readings and observations may be included in workflow requests.',
      ' · 发送 ' + frames + ' 张图片供解读，读数和解读可能用于生成工作流。') : '') +
      t(' Your goal may repeat. Evidence totals include repeated passages, excluding instructions, references, goals and frame observations. Check for secrets before sending.',
        ' 需求可能重复发送。证据总字数包含重复段落，另会发送提示词、来源编号、需求及可能的画面解读。发送前请检查敏感信息。');
  $('cost').textContent = knownTextOnly ? t('Choose a vision model for frames.', '有画面时请选择视觉模型。')
    : !info.local ? t('The provider may charge for requests. Check for private text and visible credentials in frames.',
      '远端服务可能收费，请核对文字隐私和画面中可见的凭据。')
    : managed ? t('Runs locally. Review the result before using it.', '本机推理，使用前请核对结果。')
    : t('The request goes to your loopback server. Check its forwarding settings.', '请求发往本机服务，请核对其转发设置。');
  $('consent-row').hidden = info.local || !info.valid;
  $('reason').disabled = Boolean(state.busy || !usable || !hasInput || !countKnown || !model || !info.valid || knownTextOnly ||
    (!info.local && (!$('consent').checked || !$('key').value.trim())));
}
function resetConsent() {
  $('consent').checked = false;
  $('speech-consent').checked = false;
  updateControls();
}
$('provider').onchange = setProvider;
$('endpoint').onchange = $('endpoint').oninput = () => { $('key').value = ''; resetConsent(); };
$('model').oninput = () => { $('installed-choice').value = ''; resetConsent(); };
$('installed-choice').onchange = () => {
  if ($('installed-choice').value) $('model').value = $('installed-choice').value;
  resetConsent();
};
$('key').oninput = () => { keyScopes.set($('key'), keyScope('')); resetConsent(); };
$('goal').oninput = resetConsent;
$('consent').onchange = updateDestination;
$('reason').onclick = () => {
  updateDestination();
  if ($('reason').disabled) return;
  const provider = preset().id;
  const managed = provider === 'managed';
  if (!managed && !endpointInfo().local && !$('consent').checked) return;
  const payload = {
    id: state.data.id, maxRequests: state.data.requestCount, provider, model: $('model').value.trim(),
    baseUrl: managed ? '' : $('endpoint').value.trim(), apiKey: managed ? '' : $('key').value.trim(),
    goal: $('goal').value,
    ...(!managed && { approved: true }),
  };
  $('consent').checked = false;
  task('reason', async () => {
    acceptResult(await api('reason', payload));
    $('panel').close();
    showReview();
  });
};

function updatePackage() {
  const item = state.packages.find(entry => entry.key === $('package').value);
  if (!item) return;
  const { installed, ollamaError } = state.catalog;
  const managed = item.family === 'managed';
  const speech = item.family === 'speech';
  const ready = managed ? item.installed : speech ? item.installed || state.installedSpeech.has(item.id) : installed.includes(item.id);
  $('package-size').textContent = item.label + ' · ' + item.size;
  $('package-need').textContent = managed
    ? t('Local text and vision model. Requires llama-server. Windows can also use the copy bundled with Ollama.',
      '本机图文模型，需要 llama-server。Windows 也能使用 Ollama 自带的版本。')
    : speech ? t('CPU transcription. Requires uv or Python 3.12. A private environment is prepared automatically. Model files come from Hugging Face or your configured endpoint.',
      '本机 CPU 转写，需要 uv 或 Python 3.12。自动准备隔离环境，从 Hugging Face 或已配置的镜像下载模型。')
    : t('Requires a running Ollama server at 127.0.0.1:11434.', '需要运行中的 Ollama 服务（127.0.0.1:11434）。') +
      ' ' + (item.vision ? t('Supports images.', '支持图像。') : t('Text only.', '仅支持文本。'));
  $('package-state').textContent = managed ? managedHint() : ready ? t('Installed.', '已安装。') :
    speech ? t('A complete cached copy will be reused.', '若本机已有完整缓存，将直接复用。') :
      diagnostic(ollamaError) || t('Available for download.', '可下载。');
  $('install').disabled = ready || (item.family === 'ollama' && Boolean(ollamaError));
  $('install').querySelector('span').textContent = ready ? t('Installed', '已安装') : t('Download model', '下载模型');
}
$('package').onchange = updatePackage;
async function refreshCatalog() {
  state.catalog = await api('catalog');
  populateCatalog(true);
  updateSource();
}
$('refresh').onclick = () => task('refresh', async () => {
  await refreshCatalog();
  return t('Local model list refreshed.', '已更新本机模型列表。');
});
$('install').onclick = () => {
  const item = state.packages.find(entry => entry.key === $('package').value);
  if (!item || $('install').disabled) return;
  task('install', async () => {
    await api('install', { id: item.key });
    if (item.family === 'speech') {
      state.installedSpeech.add(item.id);
      $('transcribe').value = item.id;
      if (videoSource()) invalidate();
    }
    try { await refreshCatalog(); }
    catch {
      updatePackage();
      return t('Installed. Check the model list again to refresh its status.', '安装完成，请重新检查本机模型以更新状态。');
    }
    return item.label + ' · ' + t('Installation finished.', '已安装。');
  });
};
function openPanel(name, packageId = '') {
  if (!state.catalog) return;
  const downloads = name === 'downloads';
  $('reason-fields').hidden = downloads;
  $('download-fields').hidden = !downloads;
  all('[data-panel]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.panel === name)));
  if (packageId && state.packages.some(item => item.key === packageId)) $('package').value = packageId;
  updatePackage();
  updateDestination();
  if (!state.busy) showMessage();
  if (!$('panel').open) $('panel').showModal();
  document.querySelector('.drawer-body').scrollTop = 0;
}
all('[data-panel]').forEach(button => { button.onclick = () => openPanel(button.dataset.panel); });
$('settings').onclick = () => openPanel(state.busy === 'install' ? 'downloads' : 'reason');
$('build').onclick = () => openPanel('reason');
$('manage').onclick = () => openPanel('downloads', preset().id === 'managed'
  ? 'managed:' + preset().model : state.catalog.localModels.find(m => m.id === $('model').value)?.id || state.catalog.localModels[0]?.id);
$('speech-models').onclick = () => openPanel('downloads', 'whisper:' + ($('transcribe').value || 'small'));
$('close').onclick = () => $('panel').close();
$('panel').onclose = () => { $('consent').checked = false; };
window.addEventListener('pagehide', () => {
  $('key').value = $('speech-key').value = '';
  $('consent').checked = $('speech-consent').checked = false;
});
window.addEventListener('pageshow', event => { if (event.persisted) updateControls(); });

$('locale').onclick = () => {
  zh = !zh;
  document.documentElement.lang = t('en', 'zh-CN');
  document.title = t('video2skill · Workflow studio', 'video2skill · 工作流编辑台');
  $('locale').querySelector('span').textContent = t('中文', 'English');
  all('[data-zh]').forEach(item => { item.textContent = t(item.dataset.en, item.dataset.zh); });
  all('[data-label]').forEach(item => item.setAttribute('aria-label', t(item.dataset.enLabel, item.dataset.label)));
  all('[data-placeholder]').forEach(item => { item.placeholder = t(item.dataset.enPlaceholder, item.dataset.placeholder); });
  $('consent').checked = $('speech-consent').checked = false;
  if (state.catalog) populateCatalog(true);
  updateSource();
  renderReview();
  updateControls();
  if (state.busy) progress();
  else if (state.lastError) showMessage('error', state.lastError);
  else showMessage();
};

function boot() {
  task('catalog', async () => {
    state.catalog = await api('catalog');
    populateCatalog();
    useSample();
    await prepareSource();
  });
}
if (navigator.language?.toLowerCase().startsWith('zh')) $('locale').click();
boot();
