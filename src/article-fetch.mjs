import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';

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

function articleUrl(value, base) {
  if (typeof value !== 'string' || value.length > 8192 || /[\x00-\x1f\x7f\\]/.test(value)
      || (!base && !/^https?:\/\//i.test(value))) throw new Error('Expected a public HTTP(S) article URL.');
  let url;
  try { url = new URL(value, base); }
  catch { throw new Error('Invalid article URL.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.port) {
    throw new Error('Only HTTP(S) articles on standard ports are supported.');
  }
  if (url.username || url.password || [...url.searchParams.keys()].some(key =>
    /^(?:access[_-]?token|token|password|passwd|api[_-]?key|authorization|x-amz-signature|x-goog-signature)$/i.test(key))) {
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
  const answers = publicDns ? await resolveA(host, signal) : await dns.lookup(host, { all: true, verbatim: true });
  if (!answers.length || answers.some(a => !publicAddress(a.address))) {
    throw new Error('Article DNS returned a private, reserved or missing address. On a proxy network, try public DNS or paste the text.');
  }
  return { address: (answers.find(a => a.family === 4) || answers[0]).address, servername: host };
}

async function request(url, signal, publicDns) {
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
        Host: url.host, Accept: 'text/html, application/xhtml+xml, text/markdown, text/plain',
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

async function readBody(response, url) {
  const headers = response.headers;
  const contentType = headers['content-type'] || '';
  const mime = contentType.split(';', 1)[0].trim().toLowerCase();
  let format;
  if (mime === 'text/html' || mime === 'application/xhtml+xml') format = 'html';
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
  let text;
  try { text = new TextDecoder(charset, { fatal: true }).decode(body.subarray(0, bytes)); }
  catch { throw new Error('Invalid article encoding. Supply a UTF-8 text file.'); }
  if (!text.trim() || text.includes('\0')) throw new Error('Expected a non-empty text article.');
  return { text, format, url: url.href };
}

async function download(value, signal, publicDns) {
  let url = articleUrl(value);
  for (let redirects = 0; ; redirects++) {
    const response = await request(url, signal, publicDns);
    try {
      if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
        if (redirects >= MAX_REDIRECTS) throw new Error('Too many article redirects.');
        if (!response.headers.location) throw new Error('Missing article redirect URL.');
        url = articleUrl(response.headers.location, url);
        continue;
      }
      if (response.statusCode !== 200) throw new Error('Article HTTP ' + response.statusCode);
      return await readBody(response, url);
    } finally {
      response.destroy();
    }
  }
}

export async function fetchArticle(url, { timeoutMs = TIMEOUT_MS, publicDns = false } = {}) {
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
  try { return await Promise.race([download(url, controller.signal, publicDns === true), deadline]); }
  finally { clearTimeout(timer); }
}
