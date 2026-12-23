import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';

for (const entry of [['bin/video2skill.mjs','mcp'], ['bin/video2skill-mcp.mjs']]) {
  test('stdio ' + entry.join(' '), () => {
    const source = 'examples/demo-tutorial.vtt';
    const requests = [
      { id: 0, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
      { method: 'notifications/initialized' }, { id: 1, method: 'tools/list' },
      ...[['compile_transcript_to_skill', { text: 'sudo true' }], ['inspect_video_tutorial', { source }],
        ['video_to_skill', { source }], ['video_to_skill', { source, outDir: '../outside' }]]
        .map(([name, args], i) => ({ id: i+2, method: 'tools/call', params: { name, arguments: args } })),
      { id: 6, method: 'missing' }, { id: 7, method: 'ping' }
    ];
    const input = 'bad\n' + requests.map(r => JSON.stringify({ jsonrpc: '2.0', ...r })).join('\n') + '\n';
    const res = spawnSync(process.execPath, entry, { input, encoding: 'utf8', timeout: 10000 });
    assert.equal(res.status, 0, res.stderr);
    const [bad, ...out] = res.stdout.trim().split('\n').map(x => JSON.parse(x));
    assert.equal(bad.error.code, -32700);
    assert.deepEqual(out.map(r => r.id), [0,1,2,3,4,5,6,7]);
    assert.equal(out[0].result.protocolVersion, '2024-11-05');
    assert.equal(out[1].result.tools.length, 3);
    const payload = i => JSON.parse(out[i].result.content[0].text);
    assert.deepEqual(payload(2).highRiskCommands, ['sudo true']);
    assert.ok(payload(3).tools.includes('node'));
    assert.match(payload(4).skill, /Runbook/);
    assert.equal(out[5].result.isError, true);
    assert.equal(out[6].error.code, -32601);
    assert.deepEqual(out[7].result, {});
  });
}
