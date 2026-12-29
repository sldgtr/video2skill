import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { cleanOcr, mergeOcrRegions, readOcr } from '../src/ocr.mjs';

// Header fixture only. No native decoder, OCR language pack or network required.
const header = Buffer.from('ffd8ffc0000b080010000f01011100ffd9', 'hex');
const frame = {mime:'image/jpeg', data:header.toString('base64')};
const record = (...lines) => ({engine:'test', lines:lines.map(text => ({text}))});

const row = (text, top, width = 0.4) => ({text, box:[0.05,top,width,0.02]});
const region = (...lines) => ({language:'en-US',lines});

test('sparse page retries restore marginal rows in order without erasing real central numbers', () => {
  for (const middle of ['12.5%', '111.111.111.111', '88888', '11 . 11 . 11 .']) {
    const page = mergeOcrRegions({...region(row(middle,0.5)), regions:[
      region(row('End',0.9)), region(row('Heading',0.05), row('Subhead',0.1))
    ]});
    const noise = middle.includes(' . ');
    assert.equal(page.noise,noise);
    assert.equal(cleanOcr([page]).readings[0].text,
      ['Heading','Subhead',...(noise ? [] : [middle]),'End'].join('\n'));
  }
});

test('margin retries use only longer observed prefixes at matching positions and keep ambiguous glyphs', () => {
  const page = mergeOcrRegions({
    ...region(row('ID-Ø',0.81,0.2), row('25%',0.86), row('Same',0.9)),
    regions:[region(row('ID-Ø23',0.811), row('35%',0.86,0.45), row('Same',0.9), row('ID-Ø45',0.96))]
  });
  const reading = cleanOcr([page]).readings[0];
  assert.equal(reading.text,'ID-Ø23\n25%\nSame');
  assert.deepEqual(reading.lines[0].box,[0.05,0.811,0.4,0.02]);
});

test('retries cannot leak newly visible credentials or duplicate an existing line', () => {
  const page = mergeOcrRegions({...region(row('A',0.05)), regions:[
    region(row('A',0.05),row('API key',0.08),row('privateBody',0.12))
  ]});
  const result = cleanOcr([page]);
  assert.equal(result.readings[0].lines.length,3);
  assert.doesNotMatch(JSON.stringify(result),/privateBody/);
});

test('OCR preserves order, literal digits, boxes and inert text', () => {
  const page = record('界 面 语 言 简 体 中 文', 'Width 001280 px', 'Offset -1.25%', '$(exit 22)');
  page.lines[1].box = [0, 0.150001, 1, 0.3];
  const {readings, warnings} = cleanOcr([page, null, record('')]);
  assert.equal(readings[0].text, '界面语言简体中文\nWidth 001280 px\nOffset -1.25%\n$(exit 22)');
  assert.deepEqual(readings[0].lines[1].box, [0, 0.15, 1, 0.3]);
  assert.deepEqual(readings.slice(1), [{engine:'',text:'',lines:[]},{engine:'test',text:'',lines:[]}]);
  assert.deepEqual(warnings, []);
});

test('OCR masks both text and line details including adjacent and repeated credentials', () => {
  const result = cleanOcr([
    record('Top', 'previousPrivate', 'A P I _ K E Y ：', 'secretValue', 'Visible', '密 码'),
    record('nextPrivate', 'previousPrivate', '-----BEGIN RSA PRIVATE KEY-----', 'hiddenA'),
    record('hiddenB', '-----END RSA PRIVATE KEY-----', 'Cookie: sid=privateCookie', 'sid=moreCookies',
      'sk-' + 'a'.repeat(20), 'Done')
  ]);
  assert.doesNotMatch(JSON.stringify(result), /previousPrivate|secretValue|nextPrivate|hidden[AB]|privateCookie|moreCookies|aaaaa|密|PRIVATE/);
  assert.match(result.readings[0].text, /Top\n\[REDACTED\]/);
  assert.match(result.readings[2].text, /Done$/);
  assert.ok(result.warnings.length);
});

test('OCR truncates on complete lines only', () => {
  const result = cleanOcr([record('Setting', 'x'.repeat(4086) + ' 1280 px'), record(...Array(200).fill('A'))]);
  assert.equal(result.readings[0].text, 'Setting');
  assert.equal(result.readings[1].lines.length, 128);
  assert.ok(result.warnings.length);
});

test('invalid OCR inputs cannot launch tools or supply paths, code or extra arguments', async t => {
  const spawn = t.mock.method(childProcess, 'spawn', () => { throw new Error('unexpected'); });
  assert.deepEqual(await readOcr([]), {readings:[],warnings:[]});
  await assert.rejects(readOcr(Array(37).fill(frame)), /36/);
  for (const language of ['../eng', 'en;exit', '-file', 'en\nzh', 'en+$x', 42])
    await assert.rejects(readOcr([frame], {language}), /language/);
  await assert.rejects(readOcr([frame], {timeoutMs:0}), /timeout/);
  const big = Buffer.alloc(2 * 1024 * 1024);
  header.copy(big);
  big.writeUInt16BE(0xffd9, big.length - 2);
  await assert.rejects(readOcr(Array(13).fill({...frame,data:big.toString('base64')})), /24 MiB/);
  const huge = Buffer.from(header);
  huge.writeUInt16BE(4097, 7);
  const result = await readOcr([null, {...frame, mime:'image/png'}, {...frame,data:frame.data+'\n'},
    {...frame,data:huge.toString('base64')}, {...frame,data:'file:///secret'}, {...frame,data:'A'.repeat(3000000)}]);
  assert.equal(result.readings.length, 6);
  assert.ok(result.readings.every(r => !r.engine && !r.text));
  assert.ok(result.warnings.length);
  assert.equal(spawn.mock.calls.length, 0);
});

function worker(t, reply) {
  return t.mock.method(childProcess, 'spawn', (exe, args) => {
    const proc = new EventEmitter();
    proc.stdin = new PassThrough();
    proc.stdout = new PassThrough();
    proc.kill = () => proc.emit('close', null);
    proc.stdin.on('data', data => { proc.input = data; });
    proc.stdin.on('finish', () => {
      const output = reply(args);
      if (output == null) return;
      proc.stdout.end(output);
      proc.emit('close', 0);
    });
    return proc;
  });
}

test('local OCR uses a bounded private pipe and preserves skipped positions', async t => {
  const win = process.platform === 'win32';
  const rows = ['Width 1280 px', ''];
  const spawn = worker(t, args => {
    if (win) return rows.map(text => JSON.stringify({language:'en-US', lines:[{text}]})).join('\r\n');
    return args[0] === '--list-langs' ? 'eng\nchi_sim\n' : rows.shift();
  });
  const {readings,warnings} = await readOcr([frame,null,frame]);
  assert.deepEqual(readings.map(r => r.text), ['Width 1280 px','','']);
  assert.equal(readings[1].engine,'');
  assert.ok(readings[2].engine);
  assert.match(warnings.join(' '), /no readable text/);
  assert.equal(spawn.mock.calls.length, win ? 1 : 3);
  for (const call of spawn.mock.calls) {
    const [,args,options] = call.arguments;
    assert.equal(options.windowsHide, true);
    assert.equal(options.shell, false);
    assert.deepEqual(options.stdio, ['pipe','pipe','ignore']);
    assert.ok(!args.join(' ').includes(frame.data));
    if (win) assert.equal(call.result.input.toString(), ['auto',frame.data,frame.data,''].join('\n'));
    else if (args[0] !== '--list-langs') {
      assert.deepEqual(args, ['stdin','stdout','-l','chi_sim+eng']);
      assert.deepEqual(call.result.input,header);
    }
  }
});

test('a timed out worker never produces claimed readings', async t => {
  worker(t, () => null);
  const result = await readOcr([frame], {timeoutMs:20});
  assert.match(result.warnings.join(' '), /timed out/);
  assert.deepEqual(result.readings, [{engine:'',text:'',lines:[]}]);
});

test('a worker error cannot echo private content into warnings', async t => {
  t.mock.method(childProcess, 'spawn', () => { throw new Error('sensitive log'); });
  const result = await readOcr([frame]);
  assert.ok(result.warnings.length);
  assert.doesNotMatch(JSON.stringify(result), /sensitive log/);
});
