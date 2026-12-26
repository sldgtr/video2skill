const RESERVED_GITHUB_OWNERS = new Set([
  'about', 'account', 'collections', 'contact', 'customer-stories', 'enterprise', 'events', 'explore',
  'features', 'github', 'issues', 'join', 'login', 'logout', 'marketplace', 'new', 'notifications',
  'organizations', 'orgs', 'pricing', 'pulls', 'readme', 'search', 'security', 'settings', 'signup',
  'site', 'sponsors', 'stars', 'topics', 'trending', 'watching', 'codespaces', 'copilot', 'mobile',
]);

const MODEL_FILE_EXT_RE = /\.(?:safetensors|ckpt|pt|pth|bin|gguf|onnx|sft)(?:$|[?#])/i;
const MODEL_HOST_SUFFIXES = [
  'huggingface.co', 'hf.co', 'hf-mirror.com', 'modelscope.cn', 'modelscope.net', 'civitai.com', 'civitai.red',
  'pan.baidu.com', 'pan.quark.cn', 'aliyundrive.com', 'alipan.com', '115.com', '115cdn.com',
  '123pan.com', '123684.com', '123865.com', 'drive.google.com', 'mega.nz', '1drv.ms', 'onedrive.live.com',
  'liblib.art', 'liblib.xyz', 'tusiart.com', 'seaart.ai',
];
const DOC_HOST_SUFFIXES = [
  'readthedocs.io', 'gitbook.io', 'notion.so', 'notion.site', 'yuque.com', 'feishu.cn', 'docs.qq.com',
  'wolai.com', 'zhihu.com', 'juejin.cn', 'csdn.net', 'medium.com', 'dev.to', 'learn.microsoft.com',
  'developer.mozilla.org', 'docs.python.org', 'pytorch.org', 'nodejs.org', 'npmjs.com', 'pypi.org',
  'bilibili.com', 'mp.weixin.qq.com', 'stackoverflow.com', 'wikipedia.org', 'runoob.com',
  'comfy.org', 'openart.ai', 'huggingface.co',
];
const COMFY_WORKFLOW_HOSTS = ['comfyworkflows.com', 'comfy.icu', 'runcomfy.com', 'comfydeploy.com', 'comfy.org', 'openart.ai'];

function stripHost(host) {
  return String(host || '').toLowerCase().replace(/^www\./, '');
}

function hostMatches(host, suffix) {
  return host === suffix || host.endsWith(`.${suffix}`);
}

function cleanUrlToken(raw) {
  let url = String(raw ?? '').trim();
  if (!url) return null;
  url = url.replace(/^[<('"`\[]+/, '');
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
  for (let i = 0; i < 5; i += 1) {
    const before = url;
    url = url.replace(/[.,;:!?'"`>\]]+$/g, '');
    url = url.replace(/[）)】」，。；、！？]+$/g, '');
    url = url.replace(/\/+$/g, '');
    if (url === before) break;
  }
  if (!/^https?:\/\//i.test(url)) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.href.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

const BARE_URL_PREFIX = '(?:github\\.com|huggingface\\.co|hf-mirror\\.com|hf\\.co|civitai\\.com|modelscope\\.cn|pan\\.baidu\\.com|pan\\.quark\\.cn|comfyworkflows\\.com|openart\\.ai|docs\\.comfy\\.org|b23\\.tv|youtu\\.be|youtube\\.com|bilibili\\.com)';
const URL_SCAN_RE = new RegExp(`(?:https?:\\/\\/|www\\.|${BARE_URL_PREFIX}\\/)[^\\s<>"'\`\\]）)】」，。；、！？\\u4e00-\\u9fff]+`, 'gi');
const MARKDOWN_LINK_RE = /\[([^\]\n]*)\]\(\s*((?:https?:\/\/|www\.)[^)\s]+)(?:\s+["'][^"']*["'])?\s*\)/g;

export function extractUrlEntries(text) {
  const source = String(text ?? '');
  if (!source) return [];
  const labels = new Map();
  let scanText = source;
  for (const match of source.matchAll(MARKDOWN_LINK_RE)) {
    const cleaned = cleanUrlToken(match[2]);
    if (cleaned && !labels.has(cleaned)) labels.set(cleaned, (match[1] || '').trim() || null);
  }
  scanText = source.replace(MARKDOWN_LINK_RE, ' $2 ');
  const seen = new Set();
  const entries = [];
  for (const match of scanText.matchAll(URL_SCAN_RE)) {
    const url = cleanUrlToken(match[0]);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    entries.push({ url, label: labels.get(url) || null });
  }
  return entries;
}

function nameForModel(host, pathname, label) {
  const segments = pathname.split('/').filter(Boolean);
  const last = segments[segments.length - 1] || '';
  if (MODEL_FILE_EXT_RE.test(last)) return decodeURIComponentSafe(last);
  if ((hostMatches(host, 'huggingface.co') || hostMatches(host, 'hf.co') || hostMatches(host, 'hf-mirror.com') || hostMatches(host, 'modelscope.cn') || hostMatches(host, 'modelscope.net'))) {
    const modelIdx = segments.findIndex((s) => ['models', 'datasets', 'model'].includes(s.toLowerCase()));
    if (modelIdx >= 0 && segments[modelIdx + 1]) {
      return segments.slice(modelIdx + 1, modelIdx + 3).join('/');
    }
    if (segments.length >= 2 && !['resolve', 'blob', 'tree', 'main'].includes(segments[0].toLowerCase())) {
      return `${segments[0]}/${segments[1]}`;
    }
    if (segments.length >= 2) return `${segments[0]}/${segments[1]}`;
  }
  if (hostMatches(host, 'civitai.com')) {
    const idx = segments.findIndex((s) => s.toLowerCase() === 'models');
    if (idx >= 0 && segments[idx + 1]) return `civitai-model-${segments[idx + 1]}`;
  }
  return label || `${host}${segments.length ? `/${segments[segments.length - 1]}` : ''}`;
}

function decodeURIComponentSafe(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function classifyUrl(rawUrl, label = null) {
  const cleaned = cleanUrlToken(rawUrl);
  if (!cleaned) return null;
  let parsed;
  try {
    parsed = new URL(cleaned);
  } catch {
    return null;
  }
  const host = stripHost(parsed.hostname);
  const pathname = decodeURIComponentSafe(parsed.pathname || '/');
  const lowerPath = pathname.toLowerCase();

  // ---- GitHub ----
  if (host === 'github.com') {
    const segments = pathname.split('/').filter(Boolean);
    if (segments.length >= 2 && !RESERVED_GITHUB_OWNERS.has(segments[0].toLowerCase())) {
      const owner = segments[0];
      const repo = segments[1].replace(/\.git$/i, '');
      if (MODEL_FILE_EXT_RE.test(pathname)) {
        return { category: 'modelDownloads', url: cleaned, name: nameForModel(host, pathname, label) };
      }
      if (/\.json$/i.test(pathname) && /workflow|comfy|video2skill/i.test(pathname)) {
        return { category: 'comfyWorkflowUrls', url: cleaned, name: label || `${repo} 工作流` };
      }
      if (/\/releases\/download\//i.test(lowerPath) || /\/releases\/latest/i.test(lowerPath)) {
        return { category: 'otherUrls', url: cleaned, name: label || `${owner}/${repo}` };
      }
      if (/\.ipynb$/i.test(pathname) && segments.length >= 3) {
        return { category: 'docsUrls', url: cleaned, name: label || `notebook: ${owner}/${repo}` };
      }
      const canonical = `https://github.com/${owner}/${repo}`;
      if (segments.length > 2 && /(?:^|\/)(?:workflow|workflows|example_workflows|examples)(?:\/|$)/i.test(lowerPath) && /\.(?:json|png)$/i.test(pathname)) {
        return { category: 'comfyWorkflowUrls', url: cleaned, name: label || `${owner}/${repo}` };
      }
      return { category: 'githubRepos', url: canonical, name: `${owner}/${repo}` };
    }

    return { category: 'docsUrls', url: cleaned, name: label || 'GitHub' };
  }
  if (host === 'raw.githubusercontent.com' || host === 'gist.githubusercontent.com') {
    if (MODEL_FILE_EXT_RE.test(pathname)) return { category: 'modelDownloads', url: cleaned, name: nameForModel(host, pathname, label) };
    if (/\.json$/i.test(pathname) && /workflow|comfy|video2skill/i.test(pathname)) {
      return { category: 'comfyWorkflowUrls', url: cleaned, name: label || 'ComfyUI 工作流' };
    }
    if (/\.(?:md|txt|pdf)$/i.test(pathname) || /readme/i.test(pathname)) {
      return { category: 'docsUrls', url: cleaned, name: label || '文档' };
    }
    return { category: 'otherUrls', url: cleaned, name: label || host };
  }

  if (COMFY_WORKFLOW_HOSTS.some((suffix) => hostMatches(host, suffix))) {
    if (hostMatches(host, 'comfy.org') && !/workflow/i.test(lowerPath)) {
      return { category: 'docsUrls', url: cleaned, name: label || 'ComfyUI 文档' };
    }
    if (hostMatches(host, 'openart.ai') && !/workflow/i.test(lowerPath)) {
      return { category: 'docsUrls', url: cleaned, name: label || 'OpenArt' };
    }
    return { category: 'comfyWorkflowUrls', url: cleaned, name: label || `${host} 工作流` };
  }
  if (/\.json$/i.test(lowerPath) && /(?:workflow|comfy|video2skill|recipe)/i.test(lowerPath)) {
    return { category: 'comfyWorkflowUrls', url: cleaned, name: label || `${host} 工作流` };
  }

  if (MODEL_FILE_EXT_RE.test(lowerPath)) {
    return { category: 'modelDownloads', url: cleaned, name: nameForModel(host, pathname, label) };
  }
  if (MODEL_HOST_SUFFIXES.some((suffix) => hostMatches(host, suffix)) || /^lanzou[a-z]*\.com$/.test(host)) {
    if (hostMatches(host, 'huggingface.co') && /^\/(?:docs|blog|papers|learn|course)(?:\/|$)/.test(lowerPath)) {
      return { category: 'docsUrls', url: cleaned, name: label || 'HuggingFace 文档' };
    }
    return { category: 'modelDownloads', url: cleaned, name: nameForModel(host, pathname, label) };
  }

  const isDocsHost = host.startsWith('docs.') || DOC_HOST_SUFFIXES.some((suffix) => hostMatches(host, suffix));
  const isDocsPath = /(?:^|\/)(?:docs?|wiki|guide|tutorial|manual|readme)(?:\/|$)/i.test(lowerPath);
  if (isDocsHost || isDocsPath) {
    return { category: 'docsUrls', url: cleaned, name: label || host };
  }

  return { category: 'otherUrls', url: cleaned, name: label || host };
}

function addLink(bucket, seen, category, item) {
  const key = `${category}::${item.url}`;
  if (seen.has(key)) return;
  seen.add(key);
  bucket[category].push(item);
}

export function extractLinks({ primeDescription = '', chapters = [], subtitles = [] } = {}) {
  const bucket = {
    githubRepos: [],
    comfyWorkflowUrls: [],
    modelDownloads: [],
    docsUrls: [],
    otherUrls: [],
  };
  const seen = new Set();

  const consume = (text, source, timestampSec) => {
    for (const entry of extractUrlEntries(text)) {
      const classified = classifyUrl(entry.url, entry.label);
      if (!classified) continue;
      addLink(bucket, seen, classified.category, {
        url: classified.url,
        name: classified.name,
        source,
        timestampSec: timestampSec ?? null,
      });
    }
  };

  consume(primeDescription, 'description', null);
  for (const chapter of chapters) {
    if (!chapter) continue;
    const ts = Number.isFinite(Number(chapter.startSec)) ? Number(chapter.startSec) : null;
    consume(chapter.title, 'chapter', ts);
  }
  for (const cue of subtitles) {
    if (!cue || !cue.text) continue;
    consume(cue.text, 'subtitle', cue.startSec != null && Number.isFinite(Number(cue.startSec)) ? Number(cue.startSec) : null);
  }
  return bucket;
}

// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------

const COMMAND_START_SOURCE = [
  'git\\s+(?:clone|pull|checkout|submodule\\s+update)\\b',
  'python3?(?:\\.exe)?\\s+-m\\s+pip\\s+install\\b',
  '(?:pip3?|pipx|uv\\s+pip|conda|mamba)\\s+install\\b',
  '(?:npm|pnpm|yarn|bun)\\s+(?:install|i|add|create|run|exec|dlx|dev|build|start|init|global)\\b',
  'npx\\s+[A-Za-z@][\\w@./-]*',
  '(?:winget|choco|chocolatey|scoop|brew)\\s+(?:install|add|upgrade)\\b',
  '(?:apt-get|apt|dnf|pacman)\\s+(?:install|add|-S)\\b',
  '(?:powershell|pwsh)(?:\\.exe)?\\s+-[A-Za-z]',
  'Set-ExecutionPolicy\\b',
  'Start-Process\\b',
  'Set-Location\\b',
  'export\\s+[A-Za-z_][A-Za-z0-9_]*\\s*=',
  'set\\s+[A-Za-z_][A-Za-z0-9_]*\\s*=',
  'setx\\s+[A-Za-z_][A-Za-z0-9_]*\\s+',
  '\\$env:[A-Za-z_][A-Za-z0-9_]*\\s*=',
  '(?:huggingface-cli|hf|modelscope)\\s+download\\b',
  '(?:curl|wget)\\s+\\S',
  'docker\\s+[a-z-]+\\b',
  'ollama\\s+(?:pull|run|serve|create)\\b',
  'streamlit\\s+run\\b',
  'jupyter\\s+(?:notebook|lab)\\b',
  'python3?(?:\\.exe)?\\s+\\S+',
  'conda\\s+(?:create|activate|init)\\b',
  'nvidia-smi\\b',
  'schtasks(?:\\.exe)?\\s+\\S',
  'sc(?:\\.exe)?\\s+(?:create|delete|config|start|stop)\\b',
  'reg(?:\\.exe)?\\s+add\\b',
  'msiexec(?:\\.exe)?\\s+\\S',
  'netsh\\s+\\S',
  '(?:uvicorn|fastapi|flask|gradio)\\s+\\S',
  '(?:\\\\.\\\\|\\./)?[A-Za-z0-9_][A-Za-z0-9_.-]*\\.(?:bat|cmd|ps1)\\b',
  '(?:cd|mkdir|rm|cp|mv|ls|dir)\\s+\\S',
].join('|');

const COMMAND_START_RE = new RegExp(`^(?:${COMMAND_START_SOURCE})`, 'i');
const SUBTITLE_COMMAND_RE = new RegExp(`(?<![A-Za-z0-9_./-])(?:${COMMAND_START_SOURCE})`, 'gi');
const ENV_ASSIGN_LINE_RE = /^[A-Z][A-Z0-9_]{2,}\s*=\s*\S/;
const BARE_COMMAND_RE = /^(?:cd|ls|dir|rm|cp|mv|mkdir|python3?(?:\.exe)?|conda|docker|ollama|curl|wget|npx|netsh|schtasks|msiexec|Set-Location|powershell|pwsh|export|set|setx)$/i;

const CJK_CHAR_RE = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/;

function indexOfCjkOutsidePlaceholders(text, from = 0) {
  let inAngle = false;
  for (let i = from; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '<') inAngle = true;
    else if (ch === '>' && inAngle) inAngle = false;
    else if (!inAngle && CJK_CHAR_RE.test(ch)) return i;
  }
  return -1;
}

function cleanCommand(raw, { fromSubtitle }) {
  let value = String(raw ?? '').replace(/\r/g, ' ').replace(/\n/g, ' ').trim();
  if (!value) return '';
  if ((value.startsWith('"') && value.endsWith('"') && value.length > 1) || (value.startsWith("'") && value.endsWith("'") && value.length > 1)) {
    value = value.slice(1, -1).trim();
  }
  if (fromSubtitle) {
    const cjkIndex = indexOfCjkOutsidePlaceholders(value);
    if (cjkIndex >= 0) value = value.slice(0, cjkIndex);
  } else {
    value = value.replace(/\s+#\s.*$/, '');
  }
  value = value.replace(/\s+/g, ' ').trim();
  value = value.replace(/[\s,;:!?，。；：！？、]+$/g, '').trim();
  return value;
}

function isLikelyCommand(command) {
  const value = String(command || '').trim();
  if (!value || value.length < 3) return false;
  if (BARE_COMMAND_RE.test(value)) return false;
  if (ENV_ASSIGN_LINE_RE.test(value)) return true;
  if (!COMMAND_START_RE.test(value)) return false;

  if (/^python3?(?:\.exe)?$/i.test(value)) return false;
  return true;
}

function stripDescriptionPrefix(line) {
  let value = String(line ?? '').replace(/\r/g, '').trim();
  if (!value) return '';
  value = value.replace(/^[-*•·>]\s+/, '');
  value = value.replace(/^\d{1,3}[.)、]\s*/, '');
  value = value.replace(/^(?:PS(?:\s+[A-Za-z]:\\[^>]*)?>|[A-Za-z]:\\[^>]*>|\$)\s+/i, '');
  value = value.replace(/^`+|`+$/g, '').trim();
  return value;
}

function extractCommandsFromDescription(description) {
  const text = String(description ?? '');
  if (!text.trim()) return [];
  const candidates = [];

  for (const match of text.matchAll(/```[^\n]*\n([\s\S]*?)```/g)) {
    for (const line of match[1].split(/\r?\n/)) {
      const stripped = stripDescriptionPrefix(line);
      if (stripped) candidates.push(stripped);
    }
  }

  for (const match of text.matchAll(/`([^`\n]+)`/g)) {
    const stripped = stripDescriptionPrefix(match[1]);
    if (stripped) candidates.push(stripped);
  }

  for (const line of text.split(/\r?\n/)) {
    const stripped = stripDescriptionPrefix(line);
    if (stripped) candidates.push(stripped);
  }

  const results = [];
  for (const candidate of candidates) {
    const cleaned = cleanCommand(candidate, { fromSubtitle: false });
    if (isLikelyCommand(cleaned)) results.push(cleaned);
  }
  return results;
}

function extractCommandsFromSubtitleText(text) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!flat) return [];
  const results = [];
  SUBTITLE_COMMAND_RE.lastIndex = 0;
  let match;
  while ((match = SUBTITLE_COMMAND_RE.exec(flat)) !== null) {
    const start = match.index;
    const cjkIndex = indexOfCjkOutsidePlaceholders(flat, start);
    if (cjkIndex === start) {
      SUBTITLE_COMMAND_RE.lastIndex = start + Math.max(match[0].length, 1);
      continue;
    }
    const end = cjkIndex > start ? cjkIndex : flat.length;
    const tail = flat.slice(start, end);
    const cleaned = cleanCommand(tail, { fromSubtitle: true });
    if (isLikelyCommand(cleaned)) results.push(cleaned);

    SUBTITLE_COMMAND_RE.lastIndex = Math.max(start + match[0].length, end);
  }
  return results;
}

// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------

const ELEVATION_RULES = [
  {
    id: 'package-manager',
    test: /(?:^|[;&|]\s*)(?:winget\s+install|choco(?:latey)?\s+install)\b/i,
    summary: 'Review administrator privileges before proceeding.',
  },
  {
    id: 'execution-policy',
    test: /\bSet-ExecutionPolicy\b/i,
    summary: 'Review administrator privileges before proceeding.',
  },
  {
    id: 'npm-global',
    test: /\b(?:npm|pnpm|yarn|bun)\s+(?:install|i|add|global)\b[^|;&]*?(?:\s-g\b|\s--global\b)|\byarn\s+global\s+add\b/i,
    summary: 'Review administrator privileges before proceeding.',
  },
  {
    id: 'service',
    test: /\b(?:sc(?:\.exe)?\s+(?:create|delete|config|start|stop)|schtasks(?:\.exe)?\s+\/create|New-Service|Register-ScheduledTask)\b/i,
    summary: 'Review administrator privileges before proceeding.',
  },
  {
    id: 'system-dir',
    test: /(?:Program Files|C:\\Windows\\|\\Windows\\System32|HKLM:|HKEY_LOCAL_MACHINE|\breg(?:\.exe)?\s+add\s+HKLM)/i,
    summary: 'Review administrator privileges before proceeding.',
  },
  {
    id: 'firewall-network',
    test: /\b(?:netsh\s+(?:advfirewall|firewall)|New-NetFirewallRule|Set-NetFirewallRule|dism\b|bcdedit\b|takeown\b|icacls\b)/i,
    summary: 'Review administrator privileges before proceeding.',
  },
  {
    id: 'machine-env',
    test: /\[(?:System\.)?Environment\]::SetEnvironmentVariable\([^)]*["']Machine["']|(?:^|[;&|]\s*)setx\s+\S+\s+[^&|]*\/M\b/i,
    summary: 'Review administrator privileges before proceeding.',
  },
  {
    id: 'runas',
    test: /(?:^|[;&|]\s*)Start-Process\b[^|;&]*\s-Verb\s+RunAs\b/i,
    summary: 'Review administrator privileges before proceeding.',
  },
  {
    id: 'msiexec',
    test: /(?:^|[;&|]\s*)msiexec(?:\.exe)?\b/i,
    summary: 'Review administrator privileges before proceeding.',
  },
];

export function detectElevation(command) {
  const value = String(command ?? '');
  for (const rule of ELEVATION_RULES) {
    if (rule.test.test(value)) {
      return {
        requiresElevation: true,
        elevationCategory: rule.id,
        elevationSummary: rule.summary,
      };
    }
  }
  return { requiresElevation: false, elevationCategory: null, elevationSummary: null };
}

function buildCommandRecord(command, source, timestampSec) {
  const elevation = detectElevation(command);
  return {
    command,
    source,
    timestampSec: timestampSec ?? null,
    requiresElevation: elevation.requiresElevation,
    elevationCategory: elevation.elevationCategory,
    elevationSummary: elevation.elevationSummary,
  };
}

function dedupeCommands(records) {
  const seen = new Set();
  const result = [];
  for (const record of records) {
    const key = record.command.replace(/\s+/g, ' ').trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(record);
  }
  return result;
}

// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------

const SECRET_NAME_RE = /(?:API[_-]?KEY|APIKEY|TOKEN|SECRET|PASSWORD|PASSWD|ACCESS[_-]?KEY|PRIVATE[_-]?KEY|COOKIE)/i;
const SECRET_PRESETS = [
  {
    name: 'OPENAI_API_KEY',
    names: ['OPENAI_API_KEY', 'OPENAI_KEY'],
    label: 'OpenAI API 密钥',
    description: 'OpenAI 接口密钥（通常以 sk- 开头），用于让程序调用 GPT 模型。只保存在本机，不会上传。',
    placeholder: 'sk-...',
  },
  {
    name: 'HF_TOKEN',
    names: ['HF_TOKEN', 'HUGGING_FACE_HUB_TOKEN', 'HUGGINGFACE_HUB_TOKEN', 'HUGGINGFACE_TOKEN', 'HF_API_TOKEN', 'HF_KEY'],
    label: 'HuggingFace 访问令牌',
    description: 'HuggingFace 访问令牌（Access Token），用于下载需要授权的模型或数据集。只保存在本机，不会上传。',
    placeholder: 'hf_...',
  },
  {
    name: 'CIVITAI_API_KEY',
    names: ['CIVITAI_API_KEY', 'CIVITAI_TOKEN'],
    label: 'Civitai API 密钥',
    description: 'Civitai 账号的 API 密钥，用于下载模型。可在 Civitai 账号设置里生成，只保存在本机。',
    placeholder: '粘贴你的 Civitai API Key',
  },
  {
    name: 'GITHUB_TOKEN',
    names: ['GITHUB_TOKEN', 'GH_TOKEN'],
    label: 'GitHub 访问令牌',
    description: 'GitHub 个人访问令牌（Personal Access Token），用于访问私有仓库或提高 API 调用额度。',
    placeholder: 'ghp_...',
  },
  {
    name: 'DEEPSEEK_API_KEY',
    names: ['DEEPSEEK_API_KEY'],
    label: 'DeepSeek API 密钥',
    description: 'DeepSeek 开放平台的 API 密钥，用于调用 DeepSeek 模型。只保存在本机，不会上传。',
    placeholder: 'sk-...',
  },
  {
    name: 'GEMINI_API_KEY',
    names: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
    label: 'Gemini API 密钥',
    description: 'Google AI Studio 提供的 Gemini API 密钥。只保存在本机，不会上传。',
    placeholder: 'AIza...',
  },
  {
    name: 'ANTHROPIC_API_KEY',
    names: ['ANTHROPIC_API_KEY'],
    label: 'Anthropic API 密钥',
    description: 'Anthropic Claude 接口密钥。只保存在本机，不会上传。',
    placeholder: 'sk-ant-...',
  },
  {
    name: 'API_KEY',
    names: ['API_KEY', 'APIKEY'],
    label: 'API 密钥',
    description: '视频中需要填写一个 API 密钥（API Key），请使用你自己的密钥。只保存在本机，不会上传。',
    placeholder: '粘贴你的 API Key',
  },
  {
    name: 'ACCESS_TOKEN',
    names: ['ACCESS_TOKEN'],
    label: '访问令牌（Access Token）',
    description: '视频中需要填写一个访问令牌，请使用你自己的令牌。只保存在本机，不会上传。',
    placeholder: '粘贴你的 Access Token',
  },
];

function resolveSecretSlot(rawName, source) {
  let canonical = String(rawName ?? '')
    .trim()
    .replace(/^(?:your|my|the)[_\s-]+/i, '')
    .replace(/^(?:你的|你自己的)/, '')
    .replace(/[\s-]+/g, '_')
    .replace(/[^A-Za-z0-9_]/g, '')
    .toUpperCase();
  if (!canonical) canonical = 'API_KEY';
  if (canonical === 'APIKEY' || canonical === 'API' || canonical === 'KEY') canonical = 'API_KEY';
  const preset = SECRET_PRESETS.find((item) => item.names.includes(canonical));
  if (preset) {
    return {
      name: preset.name,
      label: preset.label,
      description: preset.description,
      kind: 'secret',
      sensitive: true,
      required: true,
      placeholder: preset.placeholder,
      source,
    };
  }
  return {
    name: canonical,
    label: `${canonical}（密钥/令牌）`,
    description: `视频中需要用到 ${canonical}，请填写你自己的密钥或访问令牌（只保存在本机，不会上传）。`,
    kind: 'secret',
    sensitive: true,
    required: true,
    placeholder: `粘贴你的 ${canonical}`,
    source,
  };
}

function makeComfyUiPathSlot(source) {
  return {
    name: 'comfyui_path',
    label: 'ComfyUI 安装路径',
    description: '你的电脑上 ComfyUI 的安装文件夹路径（例如 D:\\ComfyUI）。后续放置模型和启动 ComfyUI 都会用到它。',
    kind: 'path',
    sensitive: false,
    required: true,
    placeholder: '例如 D:\\ComfyUI',
    source,
  };
}

function makeModelDirSlot(source) {
  return {
    name: 'model_dir',
    label: '本地模型存放目录',
    description: '下载的模型文件要保存到哪个文件夹（通常是 ComfyUI\\models\\checkpoints，LoRA 放到 models\\loras）。',
    kind: 'path',
    sensitive: false,
    required: true,
    placeholder: '例如 D:\\ComfyUI\\models\\checkpoints',
    source,
  };
}

function makeOutputDirSlot(source) {
  return {
    name: 'output_dir',
    label: '输出 / 保存目录',
    description: '生成的结果或下载的文件要保存到哪个文件夹。',
    kind: 'path',
    sensitive: false,
    required: true,
    placeholder: '例如 D:\\video2skillOutput',
    source,
  };
}

function makeWorkDirSlot(source) {
  return {
    name: 'work_dir',
    label: '工作目录',
    description: '存放项目文件 / 下载内容的本地文件夹路径。',
    kind: 'path',
    sensitive: false,
    required: true,
    placeholder: '例如 D:\\Projects',
    source,
  };
}

function makeGenericPathSlot(labelText, source) {
  return {
    name: 'custom_path',
    label: `自定义路径（${labelText}）`,
    description: `视频里需要你自己指定路径：「${labelText}」。`,
    kind: 'path',
    sensitive: false,
    required: true,
    placeholder: labelText,
    source,
  };
}

function slugifySlotName(value) {
  const ascii = String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return ascii || 'custom_value';
}

function classifyPathEnvName(name) {
  const upper = String(name || '').toUpperCase();
  if (['PATH', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'PYTHONPATH', 'NODE_PATH', 'PWD', 'OLDPWD'].includes(upper)) {
    return null;
  }
  if (/COMFY/.test(upper) && /(?:PATH|DIR|ROOT|HOME|FOLDER)/.test(upper)) return 'comfy';
  if (/COMFYUI/.test(upper)) return 'comfy';
  if (/(?:MODEL|CKPT|CHECKPOINT|LORA|VAE|DIFFUSION|UNET|CLIP)/.test(upper) && /(?:DIR|PATH|ROOT|HOME|FOLDER)/.test(upper)) return 'model';
  if (/^(?:MODELS?_?(?:DIR|PATH|ROOT|HOME|FOLDER))$/.test(upper)) return 'model';
  if (/(?:OUTPUT|OUT|SAVE)_?(?:DIR|PATH|FOLDER|ROOT)$/.test(upper)) return 'output';
  if (/(?:WORK|PROJECT)_?(?:DIR|PATH|ROOT|FOLDER)$/.test(upper)) return 'work';
  return null;
}

function extractParameterSlots({ description = '', subtitles = [], commands = [] } = {}) {
  const slots = new Map();
  const addSlot = (slot) => {
    if (!slot || !slot.name) return;
    const key = slot.name.toLowerCase();
    if (!slots.has(key)) slots.set(key, { ...slot });
  };
  const addPathKind = (kind, source) => {
    if (kind === 'comfy') addSlot(makeComfyUiPathSlot(source));
    else if (kind === 'model') addSlot(makeModelDirSlot(source));
    else if (kind === 'output') addSlot(makeOutputDirSlot(source));
    else if (kind === 'work') addSlot(makeWorkDirSlot(source));
  };

  const descriptionText = String(description ?? '');
  const subtitleText = subtitles.map((cue) => cue?.text || '').join('\n');
  const commandsText = commands.map((cmd) => (typeof cmd === 'string' ? cmd : cmd?.command || '')).join('\n');
  const narrationText = `${descriptionText}\n${subtitleText}`;
  const allText = `${narrationText}\n${commandsText}`;

  const handlePlaceholder = (rawInner, source) => {
    const text = String(rawInner ?? '').trim();
    if (!text) return;
    if (/^\/?(?:div|span|br|p|a|img|b|i|u|strong|em|code|pre|font|color|https?|mailto)/i.test(text)) return;
    if (text.includes('://')) return;
    const normalized = text.replace(/^YOUR[_\s-]*/i, '').replace(/^(?:你的|你自己的)/, '').trim();
    if (!normalized) return;
    if (SECRET_NAME_RE.test(normalized) || /密钥|令牌/.test(normalized)) {
      addSlot(resolveSecretSlot(normalized, source));
      return;
    }
    if (/comfyui/i.test(normalized) && /(?:路径|目录|位置|文件夹|path|dir|folder)/i.test(normalized)) {
      addSlot(makeComfyUiPathSlot(source));
      return;
    }
    if (/(?:模型|model|checkpoint|lora|ckpt|vae)/i.test(normalized) && /(?:路径|目录|位置|文件夹|dir|path|folder)/i.test(normalized)) {
      addSlot(makeModelDirSlot(source));
      return;
    }
    if (/(?:输出|保存|output|save)/i.test(normalized) && /(?:路径|目录|文件夹|dir|path|folder)/i.test(normalized)) {
      addSlot(makeOutputDirSlot(source));
      return;
    }
    if (/(?:路径|目录|文件夹|path|dir|folder|位置)/i.test(normalized)) {
      addSlot(makeGenericPathSlot(text, source));
      return;
    }
    const slug = slugifySlotName(normalized);
    addSlot({
      name: slug,
      label: text,
      description: `视频里需要你自行补充「${text}」。`,
      kind: 'text',
      sensitive: false,
      required: true,
      placeholder: text,
      source,
    });
  };

  for (const match of allText.matchAll(/<([^<>\n]{1,32})>/g)) {
    handlePlaceholder(match[1], 'placeholder');
  }
  for (const match of allText.matchAll(/【([^】\n]{1,24})】/g)) {
    const inner = match[1];
    if (/(?:路径|目录|密钥|令牌|KEY|TOKEN|你的|自行|填写|替换)/i.test(inner)) handlePlaceholder(inner, 'placeholder');
  }

  for (const match of allText.matchAll(/\bYOUR_([A-Z0-9_]{2,})\b/g)) {
    const token = match[1];
    if (/(?:KEY|TOKEN|SECRET|PASSWORD|PATH|DIR|FOLDER|URL|NAME|ID|COMFY|MODEL)/.test(token)) {
      handlePlaceholder(`YOUR_${token}`, 'placeholder');
    }
  }
  const zhPlaceholderRe = /(?:你的|你自己的|替换成你的|替换为你的)((?:API[_ ]?KEY|TOKEN|密钥|令牌|访问令牌|模型(?:存放)?(?:目录|路径|位置|文件夹)|ComfyUI(?:安装)?(?:路径|目录|位置)|安装路径|安装目录|保存目录|输出目录|路径|目录|文件夹))/gi;
  for (const match of allText.matchAll(zhPlaceholderRe)) {
    handlePlaceholder(match[1], 'placeholder');
  }

  const envNames = [];
  const collectEnv = (regex, text) => {
    for (const match of String(text).matchAll(regex)) envNames.push(match[1]);
  };
  collectEnv(/\$\s*env\s*:\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/gi, allText);
  collectEnv(/\bexport\s+([A-Za-z_][A-Za-z0-9_]*)\s*=/g, allText);
  collectEnv(/(?:^|[;&|]\s*)set\s+([A-Za-z_][A-Za-z0-9_]*)\s*=/gim, allText);
  collectEnv(/\bsetx\s+"?([A-Za-z_][A-Za-z0-9_]*)"?\s+/gi, allText);
  collectEnv(/(?:^|[\s;&|"'`(])([A-Z][A-Z0-9_]{2,})\s*=/gm, allText);
  collectEnv(/\$\s*env\s*:\s*([A-Za-z_][A-Za-z0-9_]*)/gi, commandsText);
  collectEnv(/(?:process\.env\.|os\.environ(?:\.get)?\(\s*["'])([A-Za-z_][A-Za-z0-9_]*)/g, commandsText);
  collectEnv(/(?:^|[\s;&|])%([A-Za-z_][A-Za-z0-9_]*)%/g, commandsText);
  for (const rawName of envNames) {
    if (SECRET_NAME_RE.test(rawName)) {
      addSlot(resolveSecretSlot(rawName, 'env'));
    } else {
      addPathKind(classifyPathEnvName(rawName), 'env');
    }
  }

  const flagValue = '(?:\\s*=\\s*|\\s+)(?:"([^"]*)"|\'([^\']*)\'|(<[^>\\n]+>|YOUR_[A-Z0-9_]+|[^\\s"\'`]+))';
  const secretFlagRe = new RegExp(`--([A-Za-z0-9_-]*(?:api[-_]?key|token|secret|password))${flagValue}`, 'gi');
  for (const match of allText.matchAll(secretFlagRe)) {
    const flag = match[1];
    const value = match[2] || match[3] || match[4] || '';
    if (/^https?:\/\//i.test(value)) continue;

    const envRef = value.match(/^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/) || value.match(/^\$\s*env\s*:\s*([A-Za-z_][A-Za-z0-9_]*)$/i) || value.match(/^%([A-Za-z_][A-Za-z0-9_]*)%$/);
    if (envRef) {
      const refName = envRef[1];
      if (SECRET_NAME_RE.test(refName)) addSlot(resolveSecretSlot(refName, 'command'));
    } else {
      addSlot(resolveSecretSlot(flag, 'command'));
    }
  }
  const pathFlagRe = new RegExp(`--([A-Za-z0-9_-]*(?:comfyui|model|ckpt|checkpoint|lora|vae|output|out|save|local|work|project|root|dir|path|folder|home)[A-Za-z0-9_-]*)${flagValue}`, 'gi');
  for (const match of allText.matchAll(pathFlagRe)) {
    const flag = match[1].toLowerCase();
    const value = match[2] || match[3] || match[4] || '';
    if (/^https?:\/\//i.test(value)) continue;
    if (/comfy/.test(flag)) addPathKind('comfy', 'command');
    else if (/(?:model|ckpt|checkpoint|lora|vae|local)/.test(flag)) addPathKind('model', 'command');
    else if (/(?:output|out|save)/.test(flag)) addPathKind('output', 'command');
    else if (/(?:work|project|root|dir|path|folder|home)/.test(flag)) addPathKind('work', 'command');
  }

  if (/(?:comfyui)[^\n。；，,]{0,12}(?:安装路径|安装目录|安装位置|安装文件夹|路径|目录)/i.test(narrationText)
    || /(?:安装路径|安装目录|安装位置|安装文件夹|路径|目录)[^\n。；，,]{0,8}(?:comfyui)/i.test(narrationText)
    || /comfyui\s*(?:的)?\s*(?:安装)?(?:路径|目录)/i.test(narrationText)) {
    addPathKind('comfy', 'narration');
  }
  if (/(?:模型|大模型|checkpoint|lora)[^\n。；，,]{0,14}(?:存放目录|存放路径|存放位置|保存目录|保存路径|保存位置|文件夹|目录|路径)/i.test(narrationText)
    || /(?:模型目录|模型路径|模型文件夹|本地模型目录)/.test(narrationText)) {
    addPathKind('model', 'narration');
  }
  if (/(?:输出|保存)(?:目录|路径|文件夹)/.test(narrationText) && !/模型/.test(narrationText.slice(Math.max(0, narrationText.search(/(?:输出|保存)(?:目录|路径|文件夹)/) - 8), narrationText.search(/(?:输出|保存)(?:目录|路径|文件夹)/)))) {
    addPathKind('output', 'narration');
  }
  const mentionedSecretRe = /\b(OPENAI_API_KEY|DEEPSEEK_API_KEY|GEMINI_API_KEY|ANTHROPIC_API_KEY|CIVITAI_API_KEY|HF_TOKEN|HUGGING_FACE_HUB_TOKEN|HUGGINGFACE_HUB_TOKEN|GITHUB_TOKEN|API_KEY|ACCESS_TOKEN)\b|API\s*Key|API\s*密钥/g;
  for (const match of narrationText.matchAll(mentionedSecretRe)) {
    addSlot(resolveSecretSlot(match[1] || match[0], 'narration'));
  }

  return [...slots.values()];
}

// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------

function normalizeChapters(chapters) {
  if (!Array.isArray(chapters)) return [];
  return chapters
    .map((chapter) => {
      if (!chapter) return null;
      const startSec = Number(chapter.startSec ?? chapter.start_time ?? 0);
      const endSec = Number(chapter.endSec ?? chapter.end_time ?? 0);
      const title = String(chapter.title ?? chapter.name ?? '').trim();
      if (!Number.isFinite(startSec)) return null;
      return {
        title,
        startSec: Math.max(0, startSec),
        endSec: Number.isFinite(endSec) && endSec > startSec ? endSec : startSec,
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.startSec - b.startSec)
    .map((chapter, index) => ({
      ...chapter,
      title: chapter.title || `第 ${index + 1} 章`,
    }));
}

export function extractTutorialElements(input = {}) {
  const title = String(input.title ?? '');
  const description = String(input.description ?? '');
  const chapters = normalizeChapters(input.chapters);
  const subtitles = Array.isArray(input.subtitles) ? input.subtitles : [];
  const platform = input.platform || 'unknown';

  const primeDescription = title ? `${title}\n${description}` : description;
  const links = extractLinks({ primeDescription, chapters, subtitles });

  const commandRecords = [];
  for (const command of extractCommandsFromDescription(description)) {
    commandRecords.push(buildCommandRecord(command, 'description', null));
  }
  for (const chapter of chapters) {
    for (const command of extractCommandsFromDescription(chapter.title)) {
      commandRecords.push(buildCommandRecord(command, 'chapter', chapter.startSec));
    }
  }
  for (const cue of subtitles) {
    if (!cue || !cue.text) continue;
    const timestampSec = cue.startSec != null && Number.isFinite(Number(cue.startSec)) ? Number(cue.startSec) : null;
    for (const command of extractCommandsFromSubtitleText(cue.text)) {
      commandRecords.push(buildCommandRecord(command, 'subtitle', timestampSec));
    }
  }
  const commands = dedupeCommands(commandRecords);

  const parameters = extractParameterSlots({ description, subtitles, commands });

  return {
    title,
    description,
    platform,
    chapters,
    links,
    assets: {
      githubRepos: links.githubRepos,
      modelDownloads: links.modelDownloads,
      comfyWorkflowUrls: links.comfyWorkflowUrls,
    },
    commands,
    parameters,
    stats: {
      linkCount: links.githubRepos.length + links.comfyWorkflowUrls.length + links.modelDownloads.length + links.docsUrls.length + links.otherUrls.length,
      commandCount: commands.length,
      elevationCommandCount: commands.filter((cmd) => cmd.requiresElevation).length,
      parameterCount: parameters.length,
      chapterCount: chapters.length,
    },
  };
}
