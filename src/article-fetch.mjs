import { open } from 'node:fs/promises';
import path from 'node:path';
import { addAbortSignal } from 'node:stream';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import { formatXStatus, isXHost, parseXStatusUrl } from './x-status.mjs';

// Classification only. Each network hop must still pass public-address checks.
export function isDirectMediaUrl(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return false;
  try {
    const url = new URL(value);
    return !isXHost(url.hostname) && /\.(?:mp4|mkv|webm|mov)$/i.test(url.pathname);
  }
  catch { return false; }
}

const MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 4;

// Conservative subset of IANA's global unicast assignments. Deny special use,
// including transition, documentation and benchmark space, even for DNS answers.
// https://www.iana.org/assignments/iana-ipv4-special-registry/
// https://www.iana.org/assignments/ipv6-unicast-address-assignments/
const excluded = new BlockList();
for (const cidr of [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
  '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.31.196.0/24',
  '192.52.193.0/24', '192.88.99.0/24', '192.168.0.0/16', '192.175.48.0/24',
  '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/3'
]) {
  const [base, bits] = cidr.split('/');
  excluded.addSubnet(base, Number(bits));
}
excluded.addAddress('168.63.129.16'); // Azure platform virtual IP
excluded.addSubnet('2001::', 23, 'ipv6');
excluded.addSubnet('2001:db8::', 32, 'ipv6');
excluded.addSubnet('2620:4f:8000::', 48, 'ipv6');
const allocatedV6 = new BlockList();
for (const cidr of [
  '2001::/16', '2003::/18', '2400::/11', '2600::/12', '2610::/23',
  '2620::/23', '2630::/12', '2800::/12', '2a00::/11', '2c00::/12'
]) {
  const [base, bits] = cidr.split('/');
  allocatedV6.addSubnet(base, Number(bits), 'ipv6');
}

function publicAddress(address) {
  if (isIP(address) === 4) return !excluded.check(address);
  return isIP(address) === 6 && !address.includes('%')
    && allocatedV6.check(address, 'ipv6') && !excluded.check(address, 'ipv6');
}

function articleUrl(value, base, media = false) {
  if (typeof value !== 'string' || value.length > 8192 || /[\x00-\x1f\x7f\\]/.test(value)
      || (!base && !/^https?:\/\//i.test(value))) throw new Error('Expected a public HTTP(S) article URL.');
  let url;
  try { url = new URL(value, base); }
  catch { throw new Error('Invalid article URL.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.port) {
    throw new Error('Only HTTP(S) articles on standard ports are supported.');
  }
  // Signed HTTPS CDN destinations are ephemeral. Never accept an input
  // signature, forward caller credentials or export the redirect target.
  const signedHop = media && base?.protocol === 'https:' && url.protocol === 'https:';
  if (url.username || url.password || [...url.searchParams.keys()].some(key =>
    /^(?:access[_-]?token|token|password|passwd|api[_-]?key|authorization)$/i.test(key)
    || (!signedHop && (/^x-(?:amz|goog)-signature$/i.test(key) || (media && /^(?:sig|signature|jwt)$/i.test(key)))))) {
    throw new Error('Article URLs must not contain credentials.');
  }
  if (base?.protocol === 'https:' && url.protocol !== 'https:') {
    throw new Error('Refusing an insecure article redirect.');
  }
  url.hash = '';
  return url;
}

// Explicit opt-in for systems where local DNS returns a TUN placeholder.
// Only the hostname goes to the resolver. The HTTP client still pins and
// validates every returned address and verifies TLS against the original site.
async function resolveA(host, signal) {
  const response = await fetch('https://dns.google/resolve?type=A&name=' + encodeURIComponent(host), {
    signal, redirect: 'error', credentials: 'omit', headers: {accept: 'application/dns-json'}
  });
  if (!response.ok) throw new Error('Public DNS resolution failed.');
  const data = await response.json();
  return (data.Answer || []).filter(r => r.type === 1).map(r => ({family:4, address:r.data}));
}

async function resolvePublic(url, signal, publicDns) {
  // The URL parser normalizes alternate IPv4 spellings before this check.
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (isIP(host)) {
    if (!publicAddress(host)) throw new Error('Article address is private or reserved.');
    return { address: host };
  }
  if (host.length > 253 || !host.includes('.') || host.split('.').some(part =>
    !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part))
    || /(?:^|\.)(?:localhost|local|internal|lan|home|arpa|onion|invalid|test|localdomain)$/i.test(host)) {
    throw new Error('Expected a public article hostname.');
  }
  // Recheck the operator's exact-name opt-in on every hop. A redirect
  // cannot extend it to another domain or a subdomain.
  const approved = (process.env.VIDEO2SKILL_PUBLIC_DNS_HOSTS || '').toLowerCase()
    .split(',').some(name => name.trim() === host.toLowerCase());
  const answers = publicDns || approved ? await resolveA(host, signal) : await dns.lookup(host, { all: true, verbatim: true });
  if (!answers.length || answers.some(a => !publicAddress(a.address))) {
    throw new Error('Article DNS returned a private, reserved or missing address. On a proxy network, try public DNS or paste the text.');
  }
  return { address: (answers.find(a => a.family === 4) || answers[0]).address, servername: host };
}

const X_API = 'api.fxtwitter.com';

async function request(url, signal, publicDns, media, json = false) {
  // A pasted API URL or an ordinary redirect cannot bypass provider consent.
  if (!json && url.hostname.replace(/\.$/, '') === X_API) {
    throw new Error('X post lookup requires the original public X status URL.');
  }
  const { address, servername } = await resolvePublic(url, signal, publicDns);
  signal.throwIfAborted();
  const transport = url.protocol === 'https:' ? https : http;
  // Connect to the checked IP directly. Preserve the original HTTP Host and
  // TLS name, with no second lookup, shared socket, cookie jar or proxy.
  return new Promise((resolve, reject) => {
    const req = transport.get({
      hostname: address, servername, rejectUnauthorized: true,
      path: url.pathname + url.search, agent: false, signal,
      headers: {
        Host: url.host, Accept: json ? 'application/json' :
          media?.photo ? 'image/jpeg, image/png' :
          media ? 'video/*, application/octet-stream' : 'text/html, application/xhtml+xml, text/markdown, text/plain',
        ...(media?.inspect && { Range: 'bytes=0-4095' }),
        'Accept-Encoding': 'identity', 'User-Agent': 'video2skill'
      }
    }, resolve);
    req.on('error', reject);
    req.on('upgrade', (_, socket) => {
      socket.destroy();
      reject(new Error('Article connection upgrades are unsupported.'));
    });
  });
}

// Construct the entire destination here. The gallery owns body limits and
// destroys the response without following redirects.
export function requestXPhoto(id, format, signal, publicDns) {
  if (typeof id !== 'string' || !/^[a-z0-9_-]{1,256}$/i.test(id) || !['jpg','png'].includes(format))
    throw new Error('Invalid X photo.');
  const url = new URL('https://pbs.twimg.com/media/' + id + '?format=' + format + '&name=orig');
  return request(url, signal, publicDns === true, { photo: true });
}

async function readBody(response, url, json = false) {
  const headers = response.headers;
  const contentType = headers['content-type'] || '';
  const mime = contentType.split(';', 1)[0].trim().toLowerCase();
  let format;
  if (json) {
    if (mime !== 'application/json') throw new Error('Expected JSON.');
    format = 'json';
  } else if (mime === 'text/html' || mime === 'application/xhtml+xml') format = 'html';
  else if (mime === 'text/markdown' || mime === 'text/x-markdown') format = 'markdown';
  else if (mime === 'text/plain') format = /\.(?:md|markdown)$/i.test(url.pathname) ? 'markdown' : 'text';
  else throw new Error('Expected an HTML, Markdown or plain text article.');
  if (headers['content-encoding'] && !/^identity$/i.test(headers['content-encoding'])) {
    throw new Error('Compressed articles are unsupported. Supply the article as a file.');
  }
  const tooLarge = 'Article exceeds the 2 MiB limit.';
  if (Number(headers['content-length']) > MAX_BYTES) throw new Error(tooLarge);
  // Bound memory even when a peer streams a great many tiny chunks.
  const body = Buffer.alloc(MAX_BYTES);
  let bytes = 0;
  for await (const chunk of response) {
    if (bytes + chunk.length > MAX_BYTES) throw new Error(tooLarge);
    body.set(chunk, bytes);
    bytes += chunk.length;
  }
  const charset = /;\s*charset\s*=\s*["']?([^;"'\s]+)/i.exec(contentType)?.[1] || 'utf-8';
  if (json && (!/^utf-?8$/i.test(charset) ||
      (headers['content-length'] != null && Number(headers['content-length']) !== bytes))) {
    throw new Error('Invalid JSON response.');
  }
  let text;
  try { text = new TextDecoder(charset, { fatal: true }).decode(body.subarray(0, bytes)); }
  catch { throw new Error('Invalid article encoding. Supply a UTF-8 text file.'); }
  if (!text.trim() || text.includes('\0')) throw new Error('Expected a non-empty text article.');
  return { text, format, url: url.href };
}

async function download(value, signal, publicDns, media) {
  let url = articleUrl(value, undefined, !!media);
  for (let redirects = 0; ; redirects++) {
    const pending = request(url, signal, publicDns, media);
    const response = await (media ? Promise.race([pending, media.deadline]) : pending);
    try {
      if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
        if (redirects >= MAX_REDIRECTS) throw new Error('Too many article redirects.');
        if (!response.headers.location) throw new Error('Missing article redirect URL.');
        url = articleUrl(response.headers.location, url, !!media);
        continue;
      }
      if (media) return await readMedia(response, media, signal);
      if (response.statusCode !== 200) throw new Error('Article HTTP ' + response.statusCode);
      return await readBody(response, url);
    } finally {
      response.destroy();
    }
  }
}

async function withDeadline(timeoutMs, operation) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > TIMEOUT_MS) {
    throw new RangeError('Article timeout must be between 1 and 15000 ms.');
  }
  // A single deadline covers DNS, all hops and the entire body, even when
  // a resolver cannot be cancelled or the server keeps sending small chunks.
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error('Article request timed out.');
      reject(error);
      controller.abort(error);
    }, timeoutMs);
  });
  try { return await Promise.race([operation(controller.signal), deadline]); }
  finally { clearTimeout(timer); }
}

export async function fetchXStatus(value, { timeoutMs = TIMEOUT_MS, publicDns = false, xPosts } = {}) {
  const status = parseXStatusUrl(value);
  if (!status) throw new Error('X post URL must be a public status link without credentials.');
  const enabled = xPosts === undefined ? process.env.VIDEO2SKILL_X_POSTS === '1' : xPosts === true;
  if (!enabled) {
    throw new Error('X post lookup is disabled. To share a public author and post ID with FxTwitter use --x-posts (CLI) or VIDEO2SKILL_X_POSTS=1 (MCP), or paste the text.');
  }
  const url = new URL('https://' + X_API + '/' + status.user + '/status/' + status.id);
  let result, requestSignal;
  try {
    result = await withDeadline(timeoutMs, async signal => {
      requestSignal = signal;
      const response = await request(url, signal, publicDns === true, null, true);
      try {
        if (response.statusCode !== 200) return null;
        const { text } = await readBody(response, url, true);
        return formatXStatus(JSON.parse(text), status);
      } finally {
        response.destroy();
      }
    });
  } catch {
    // Do not surface resolver, TLS, parser or body errors to MCP clients.
    if (!requestSignal) throw new Error('X post timeout must be between 1 and 15000 ms.');
    if (requestSignal.aborted) throw new Error('X post lookup timed out. Retry or paste the text.');
    throw new Error('X post lookup failed or returned invalid data. Check DNS and connectivity or paste the text.');
  }
  if (!result) throw new Error('X post unavailable or empty. Check the public link or paste the text.');
  return result;
}

export async function fetchArticle(url, options = {}) {
  let hostname;
  if (typeof url === 'string' && url.length <= 8192) {
    try { hostname = new URL(url).hostname; } catch { /* Validated by articleUrl below. */ }
  }
  if (isXHost(hostname)) {
    const result = await fetchXStatus(url, options);
    if (!result.text) throw new Error('X post contains only video. Use the video link instead of article mode.');
    return result;
  }
  const { timeoutMs = TIMEOUT_MS, publicDns = false } = options;
  return withDeadline(timeoutMs, signal => download(url, signal, publicDns === true));
}

const MAX_MEDIA_BYTES = 512 * 1024 * 1024;
const MEDIA_TIMEOUT_MS = 120_000;
class MediaError extends Error {}

function checkContainer(header, extension) {
  const iso = extension === 'mp4' || extension === 'mov';
  if (iso) {
    const size = header.length >= 16 ? header.readUInt32BE() : 0;
    if (size >= 16 && size <= (header.length < 4096 ? header.length : MAX_MEDIA_BYTES) && header.toString('latin1',4,8) === 'ftyp' &&
        /^(?:isom|iso[2-9]|mp4[12]|avc1|qt  |M4V |dash|MSNV|3gp[4-9]|cmf[cs])$/.test(header.toString('latin1',8,12))) return;
  } else if (header.length >= 12 && header.readUInt32BE() === 0x1a45dfa3) {
    const type = extension === 'webm' ? 'webm' : 'matroska';
    if (header.includes(Buffer.from([0x42,0x82,0x80+type.length,...Buffer.from(type)]))) return;
  }
  throw new MediaError('Media container does not match the requested video format.');
}

async function readMedia(response, { inspect, dir, extension, maxBytes }, signal) {
  const { headers, statusCode } = response;
  if (statusCode !== 200 && !(inspect && statusCode === 206))
    throw new MediaError('Media HTTP ' + Number(statusCode));
  const mime = (headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const types = {mp4:'video/mp4',mov:'video/quicktime',webm:'video/webm',mkv:'video/x-matroska'};
  if (mime !== 'application/octet-stream' && mime !== types[extension])
    throw new MediaError('Expected a supported video MIME type.');
  if (headers['content-encoding'] && !/^identity$/i.test(headers['content-encoding']))
    throw new MediaError('Compressed media is unsupported.');
  let length = headers['content-length'] == null ? null : Number(headers['content-length']);
  const tooLarge = 'Video exceeds the media download limit (maximum 512 MiB).';
  if (length !== null && (!Number.isSafeInteger(length) || length < 0 || length > maxBytes)) throw new MediaError(tooLarge);
  if (statusCode === 206) {
    const range = /^bytes 0-(\d+)\/(\d+)$/i.exec(headers['content-range'] || '');
    if (!range || Number(range[1]) >= 4096 || Number(range[2]) <= Number(range[1]))
      throw new MediaError('Invalid media range.');
    if (Number(range[2]) > maxBytes) throw new MediaError(tooLarge);
    if (length !== null && length !== Number(range[1]) + 1) throw new MediaError('Invalid media range.');
    length = Number(range[1]) + 1;
  }
  const dest = inspect ? undefined : path.join(dir, 'media.' + extension);
  const header = Buffer.alloc(4096);
  let bytes = 0, checked = false;
  // Await each write for backpressure. Never buffer an entire remote video.
  const file = inspect ? null : await open(dest, 'wx', 0o600);
  try {
    for await (const chunk of addAbortSignal(signal, response)) {
      if (bytes + chunk.length > maxBytes) throw new MediaError(tooLarge);
      if (bytes < header.length) header.set(chunk.subarray(0,header.length - bytes), bytes);
      bytes += chunk.length;
      if (!checked && bytes >= header.length) {
        checkContainer(header, extension);
        checked = true;
        if (inspect) return;
      }
      if (file) await file.writeFile(chunk);
    }
    if (length !== null && bytes !== length) throw new MediaError('Incomplete media response.');
    if (!checked) checkContainer(header.subarray(0,bytes), extension);
    return dest;
  } finally {
    await file?.close();
  }
}

// The caller owns a fresh private directory and removes it on success or error.
export async function fetchDirectMedia(value, { dir, inspect = false, publicDns = false,
  maxBytes = MAX_MEDIA_BYTES, timeoutMs = MEDIA_TIMEOUT_MS } = {}) {
  if (!isDirectMediaUrl(value)) throw new MediaError('Expected a direct video URL.');
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_MEDIA_BYTES ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MEDIA_TIMEOUT_MS)
    throw new MediaError('Invalid media limits.');
  const initial = new URL(value);
  const extension = initial.pathname.split('.').at(-1).toLowerCase();
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_,reject) => {
    timer = setTimeout(() => {
      const error = new MediaError('Media download timed out.');
      controller.abort(error);
      reject(error);
    },timeoutMs);
  });
  try {
    const videoPath = await download(value, controller.signal, publicDns === true,
      { dir, inspect, extension, maxBytes, deadline });
    return { videoPath, sourceUrl: initial.origin + initial.pathname };
  } catch (error) {
    if (controller.signal.aborted) throw controller.signal.reason;
    if (error instanceof MediaError) throw error;
    // Resolver, TLS, filesystem and stream errors can contain paths or secrets.
    throw new MediaError('Unable to read public video. Check the URL, DNS and redirects.');
  } finally {
    clearTimeout(timer);
  }
}
