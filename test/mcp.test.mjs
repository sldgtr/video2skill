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
    assert.deepEqual(out[1].result.tools.map(t=>t.name).sort(),
      ['compile_transcript_to_skill','inspect_video_tutorial','learn_result','learn_tutorial','video_to_skill']);
    const payload = i => JSON.parse(out[i].result.content[0].text);
    assert.deepEqual(payload(2).highRiskCommands, ['sudo true']);
    assert.ok(payload(3).tools.includes('node'));
    assert.match(payload(4).skill, /Runbook/);
    assert.equal(out[5].result.isError, true);
    assert.equal(out[6].error.code, -32601);
    assert.deepEqual(out[7].result, {});
  });
}

test('MCP prepares an article for the host and refuses tool-supplied credentials or server overrides', () => {
  const article = {article:true,text:'# Recipe\nA short story.\nOpen the working directory.\nNever run an unknown script.',briefOnly:true,focus:'focused'};
  const requests = [
    article, {...article,apiKey:'FAKE-KEY'}, {...article,baseUrl:'https://invalid.test'},
    {...article,briefOnly:false,useModel:true}, {...article,briefOnly:false,vision:true,useModel:true},
    {source:'../outside.txt'}, {source:'file:///tmp/movie.mp4'}, {source:'examples/workflow-article.md',briefOnly:true}
  ].map((args,i)=> JSON.stringify({jsonrpc:'2.0',id:i,method:'tools/call',params:{
    name:i>=5?'video_to_skill':'compile_transcript_to_skill',arguments:args}}));
  const res=spawnSync(process.execPath,['bin/video2skill-mcp.mjs'],{encoding:'utf8',input:requests.join('\n')+'\n',
    env:{...process.env,VIDEO2SKILL_PROVIDER:'',VIDEO2SKILL_ALLOW_VISION:''}});
  assert.equal(res.status,0);
  assert.doesNotMatch(res.stdout,/FAKE-KEY/);
  const results=res.stdout.trim().split('\n').map(x=>JSON.parse(x).result);
  const first=JSON.parse(results[0].content[0].text);
  assert.equal(first.skill,undefined);
  assert.equal(first.brief.stats.omitted,1);
  assert.match(first.brief.evidence.at(-1).text,/Never run/);
  for(const result of results.slice(1,7)) assert.ok(result.isError);
  assert.ok(JSON.parse(results[7].content[0].text).brief.evidence.length);
});

test('learning time budget accepts common waits and explains invalid schema fields privately',()=>{
  const requests=[{waitSeconds:30},{waitSeconds:200},{focus:'private-value'},{'private-key':'private-value'}].map((extra,i)=>
    JSON.stringify({jsonrpc:'2.0',method:'tools/call',id:i,params:{name:'learn_tutorial',
      arguments:{source:'Click Save.',kind:'text',mode:'host',...extra}}}));
  const res=spawnSync(process.execPath,['bin/video2skill-mcp.mjs'],{encoding:'utf8',input:requests.join('\n')+'\n'});
  assert.equal(res.status,0);
  assert.doesNotMatch(res.stdout,/private-value|private-key/);
  const values=res.stdout.trim().split('\n').map(s=>JSON.parse(s).result.content[0].text);
  assert.equal(JSON.parse(values[0]).status,'ready');
  assert.match(values[1],/waitSeconds.*0 to 60/);
  assert.match(values[2],/focus.*balanced/);
  assert.match(values[3],/Unsupported argument/);
});

function paste(source) {
  const input = JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{
    name:'learn_tutorial',arguments:{kind:'text',source,mode:'host',segmentSeconds:300}
  }}) + '\n';
  const res = spawnSync(process.execPath,['bin/video2skill-mcp.mjs'],{
    input,encoding:'utf8',timeout:10000,windowsHide:true
  });
  assert.equal(res.status,0,res.stderr);
  return JSON.parse(res.stdout.trim()).result;
}

const actions = [[1,'Open Settings.'],[302,'Click Save.']];
const events = actions.map(([start,utf8])=>({tStartMs:start*1000,dDurationMs:1000,segs:[{utf8}]}));
const body = actions.map(([from,content])=>({from,to:from+1,content}));
for (const [format,source] of [
  ['JSON3',JSON.stringify({events})],
  ['BCC','\uFEFF'+JSON.stringify({body},null,2)],
  ['BCC array',JSON.stringify(body)],
  ['VTT','WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nOpen Settings.\n\n00:05:02.000 --> 00:05:03.000\nClick Save.'],
  ['SRT','1\n00:00:01,000 --> 00:00:02,000\nOpen Settings.\n\n2\n00:05:02,000 --> 00:05:03,000\nClick Save.']
]) {
  test('learn_tutorial preserves pasted '+format+' timing and chapter references',()=>{
    const result=paste(source);
    assert.ok(!result.isError,result.content[0].text);
    const output=JSON.parse(result.content[0].text);
    assert.equal(output.totalSegments,2);
    assert.deepEqual(output.segments.map(s=>s.refs),[['S1'],['S2']]);
    assert.deepEqual(output.segments.flatMap(s=>s.evidence.map(e=>[e.time,e.text])),actions);
    assert.equal(output.modelRequests,0);
    assert.equal(output.saved,false);
  });
}

test('plain JSON notes and articles quoting caption data remain articles',()=>{
  for (const source of [
    JSON.stringify({title:'Settings',body:[{content:'Click Save.'}]}),
    JSON.stringify({body:[{from:'Alice',to:'Bob',content:'Check the settings.'}]}),
    JSON.stringify({example:{events}}),
    JSON.stringify({title:'Segment tutorial',events:[{segs:['left','right']}],instructions:'Click Save.'}),
    '[Caption example](#example)\n\n~~~json\n'+JSON.stringify({events})+'\n~~~\n\nClick Save.',
    '# Test captions\n\n~~~json\n'+JSON.stringify({events})+'\n~~~\n\nCheck the timestamps.'
  ]) {
    const output=JSON.parse(paste(source).content[0].text);
    assert.match(output.sourceId,/^video-article-/);
  }
});

test('malformed timed JSON fails without echoing private caption text',()=>{
  const result=paste('{"events":[{"tStartMs":0,"segs":[{"utf8":"PRIVATE_CAPTION"}]');
  assert.equal(result.isError,true);
  assert.equal(result.content[0].text,'Invalid caption JSON.');
});
