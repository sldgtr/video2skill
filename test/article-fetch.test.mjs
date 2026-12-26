import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';
import test from 'node:test';
import { fetchArticle } from '../src/article-fetch.mjs';

const source = 'https://docs.example.org/start?lang=zh#install';
const publicDNS = [{ address: '93.184.216.34', family: 4 }];
function page(body = 'Overview', headers = {}, statusCode = 200) {
  const chunks = (Array.isArray(body) ? body : [body]).map(item => Buffer.from(item));
  return Object.assign(Readable.from(chunks), {
    statusCode, headers: { 'content-type': 'text/html', ...headers }
  });
}

// Stub both protocol modules and DNS, including in negative tests. Even a
// regression in the initial URL filter must never reach the network.
function network(t, responses = [], lookup = async () => publicDNS) {
  const requests = [];
  const resolver = t.mock.method(dns, 'lookup', lookup);
  for (const transport of [http, https]) {
    t.mock.method(transport, 'get', (options, receive) => {
      requests.push({ transport, options });
      const response = responses.shift();
      if (!response) throw new Error('Unexpected network request');
      const req = new EventEmitter();
      if (typeof response === 'function') response(options, req, receive);
      else receive(response);
      return req;
    });
  }
  return { requests, resolver };
}

test('reject local, special-use and alternate IP spellings before DNS', async t => {
  const { requests, resolver } = network(t);
  const hosts = [
    'localhost', 'app.localhost.', 'dev', 'tools.local', 'site.internal', 'node.home.arpa',
    'docker.localdomain', 'metadata.google.internal', 'localhost%2e', 'bad..org',
    '0', '0.0.0.1', '0x7f000001', '127.1', '0177.0.0.1', '2130706433', '127.255.255.254',
    '10.1.2.3', '100.64.0.1', '100.100.100.200', '100.127.255.255', '169.254.169.254',
    '168.63.129.16', '172.16.0.1', '172.31.255.254', '192.168.0.2', '192.0.2.1',
    '192.0.0.170', '192.88.99.1', '198.18.0.1', '198.19.255.255', '198.51.100.1',
    '203.0.113.1', '224.0.0.1', '239.1.1.1', '240.0.0.1', '255.255.255.255',
    '[::]', '[::1]', '[::127.0.0.1]', '[::ffff:192.168.0.1]', '[::ffff:7f00:1]',
    '[64:ff9b::7f00:1]', '[fc00::1]', '[fd00::1]', '[fe80::1]', '[ff02::1]',
    '[2001::1]', '[2001:db8::1]', '[2002:7f00:1::1]', '[3fff::1]', '[5f00::1]'
  ];
  for (const host of hosts) {
    await assert.rejects(fetchArticle('http://' + host + '/'), /public|private|reserved/i, host);
  }
  assert.equal(resolver.mock.callCount(), 0);
  assert.deepEqual(requests, []);
});

test('reject credentials and nonstandard or malformed URLs without leaking secrets', async t => {
  const { requests, resolver } = network(t);
  for (const url of [
    'file:///C:/temp/readme.md', 'javascript:alert(1)', 'ftp://example.org/',
    '//example.org/', 'http://[fe80::1%25eth0]/', 'https://example.org:8443/',
    'https://alice:secret@example.org/', 'https://secret@example.org/',
    'https://example.org/?api_key=secret', 'https://example.org/?access%5Ftoken=secret',
    'https://example.org/\nfoo', 'https://example.org\\@evil.org'
  ]) {
    await assert.rejects(fetchArticle(url), err => {
      assert.doesNotMatch(err.message, /secret|Unexpected network/);
      return true;
    });
  }
  assert.equal(resolver.mock.callCount(), 0);
  assert.equal(requests.length, 0);
});

test('reject DNS sets containing even one private, invalid or mapped address', async t => {
  let answers;
  const { requests } = network(t, [], async () => answers);
  for (const address of ['10.2.3.4', 'fd12::1', '::ffff:127.0.0.1', 'fe80::1%eth0', 'not-an-ip', '']) {
    answers = address ? [...publicDNS, { address }] : [];
    await assert.rejects(fetchArticle(source), /DNS/);
  }
  assert.equal(requests.length, 0);
});

test('pin the checked IP, keep TLS and Host names, resolve again after redirect', async t => {
  const first = page('', { location: '/docs/setup.md', 'set-cookie': 'SID=ignored' }, 302);
  const final = page('中文教程', { 'content-type': 'text/plain; charset=UTF-8' });
  const addresses = [publicDNS, [{ address: '2606:4700:4700::1111', family: 6 }]];
  const { requests, resolver } = network(t, [first, final], async (host, options) => {
    assert.equal(host, 'docs.example.org');
    assert.equal(options.all, true);
    return addresses.shift();
  });
  assert.deepEqual(await fetchArticle(source), {
    text: '中文教程', format: 'markdown', url: 'https://docs.example.org/docs/setup.md'
  });
  assert.equal(resolver.mock.callCount(), 2);
  assert.deepEqual(requests.map(r => r.options.hostname), ['93.184.216.34', '2606:4700:4700::1111']);
  assert.deepEqual(requests.map(r => r.options.path), ['/start?lang=zh', '/docs/setup.md']);
  for (const { transport, options } of requests) {
    assert.equal(transport, https);
    assert.equal(options.servername, 'docs.example.org');
    assert.equal(options.headers.Host, 'docs.example.org');
    assert.equal(options.rejectUnauthorized, true);
    assert.equal(options.agent, false);
    assert.equal(options.headers['Accept-Encoding'], 'identity');
    assert.ok(!Object.keys(options.headers).some(k => /cookie|authorization|referer/i.test(k)));
  }
  assert.equal(first.destroyed, true);
  assert.equal(final.destroyed, true);
});

test('reject redirects to private addresses, credentials, downgrades and protocol changes', async t => {
  const targets = ['https://127.0.0.1', '//[::1]/', '//user:pass@example.org',
    'http://example.org/', 'file:///etc/passwd', 'https://example.org:3000', ''];
  const { requests } = network(t, targets.map(location => page('', { location }, 307)));
  for (let i = 0; i < targets.length; i++) {
    await assert.rejects(fetchArticle(source), /private|credentials|redirect|HTTP/i);
    assert.equal(requests.length, i + 1);
  }
});

test('refuse a domain whose DNS answer changes to a private IP on a second hop', async t => {
  const answers = [publicDNS, [{ address: '127.0.0.1', family: 4 }]];
  const { requests } = network(t, [page('', { location: '/next' }, 301)], async () => answers.shift());
  await assert.rejects(fetchArticle(source), /DNS/);
  assert.equal(requests.length, 1);
});

test('stop redirect loops and release every response', async t => {
  const pages = Array.from({ length: 5 }, () => page('', { location: '/loop' }, 308));
  const { requests } = network(t, [...pages]);
  await assert.rejects(fetchArticle(source), /Too many/);
  assert.equal(requests.length, 5);
  assert.ok(pages.every(r => r.destroyed));
});

test('allow public literal hosts and supported text MIME types without a DNS lookup', async t => {
  const types = [
    ['text/html; charset="utf-8"', 'html'], ['Application/XHTML+XML', 'html'],
    ['text/markdown', 'markdown'], ['text/x-markdown', 'markdown'], ['text/plain', 'text']
  ];
  const { resolver, requests } = network(t, types.map(([type]) => page(['a', 'b'], { 'content-type': type })));
  for (const [, format] of types) {
    const url = 'http://[2001:4860:4860::8888]/';
    assert.deepEqual(await fetchArticle(url), { text: 'ab', format, url });
  }
  assert.equal(resolver.mock.callCount(), 0);
  assert.equal(requests[0].transport, http);
  assert.equal(requests[0].options.hostname, '2001:4860:4860::8888');
  assert.equal(requests[0].options.headers.Host, '[2001:4860:4860::8888]');
});

test('reject non-text, empty, partial, compressed and oversized bodies including streamed bytes', async t => {
  const cases = [
    [page('denied', {}, 403), /403/], [page('partial', {}, 206), /206/],
    [page('binary', { 'content-type': 'application/pdf' }), /plain text/],
    [page('binary', { 'content-encoding': 'gzip' }), /Compressed/],
    [page('a', { 'content-length': '2097153' }), /2 MiB/],
    [page([Buffer.alloc(2 ** 21, 65), 'x']), /2 MiB/],
    [page(Buffer.from([255, 255])), /encoding/],
    [page('\0'), /non-empty/], [page('  \n'), /non-empty/]
  ];
  network(t, cases.map(([response]) => response));
  for (const [response, pattern] of cases) {
    await assert.rejects(fetchArticle(source), pattern);
    assert.equal(response.destroyed, true);
  }
});

test('deadline covers stalled DNS and prevents a late request', async t => {
  let release;
  const { requests } = network(t, [], () => new Promise(resolve => { release = resolve; }));
  await assert.rejects(fetchArticle(source, { timeoutMs: 10 }), /timed out/);
  release(publicDNS);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 0);
  await assert.rejects(fetchArticle(source, { timeoutMs: 15001 }), /timeout/);
});

test('deadline aborts a stalled connection', async t => {
  let signal;
  network(t, [options => { signal = options.signal; }]);
  await assert.rejects(fetchArticle(source, { timeoutMs: 10 }), /timed out/);
  assert.equal(signal.aborted, true);
});

test('deadline applies after response headers and partial body delivery', async t => {
  const response = Object.assign(new Readable({ read() {} }), {
    statusCode: 200, headers: { 'content-type': 'text/plain' }
  });
  network(t, [(options, req, receive) => {
    options.signal.addEventListener('abort', () => response.destroy());
    receive(response);
    response.push('Only a partial article');
  }]);
  await assert.rejects(fetchArticle(source, { timeoutMs: 10 }), /timed out/);
  assert.equal(response.destroyed, true);
});

test('opt-in public DNS receives only the hostname and cannot return internal addresses', async t => {
  const {resolver,requests} = network(t,[page('Hello')]);
  const addresses = ['93.184.216.34','127.0.0.1'];
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    assert.equal(url,'https://dns.google/resolve?type=A&name=docs.example.org');
    assert.equal(options.redirect,'error');
    return Response.json({Answer:[{type:1,data:addresses.shift()}]});
  });
  assert.equal((await fetchArticle(source,{publicDns:true})).text,'Hello');
  await assert.rejects(fetchArticle(source,{publicDns:true}), /private|reserved/);
  assert.equal(requests.length,1);
  assert.equal(resolver.mock.callCount(),0);
});
