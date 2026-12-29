import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';

async function session(t,args) {
  const child=spawn(process.execPath,args,{shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']});
  const closed=once(child,'close');
  const input=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  let id=0, stderr='';
  child.stderr.on('data',part=>{stderr+=part;});
  const timer=setTimeout(()=>child.kill(),15000);
  t.after(async()=>{
    child.stdin.end();
    const [code]=await closed;
    clearTimeout(timer);
    assert.equal(code,0,stderr);
  });
  async function rpc(method,params) {
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++id,method,params})+'\n');
    const row=await input.next();
    assert.equal(row.done,false);
    const result=JSON.parse(row.value);
    assert.equal(result.id,id);
    return result;
  }
  const init=await rpc('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'offline',version:'1'}});
  assert.equal(init.result.serverInfo.version,'1.6.0');
  const list=(await rpc('tools/list',{})).result.tools;
  for (const [name,key] of [['prepare_action','actionId'],['validate_action','requestId'],['consume_authorization','requestId']]) {
    const schema=list.find(tool=>tool.name===name).inputSchema;
    assert.deepEqual(Object.keys(schema.properties),[key]);
    assert.deepEqual(schema.required,[key]);
    assert.equal(schema.additionalProperties,false);
  }
  return async (name,params,expected)=>{
    const response=await rpc('tools/call',{name,arguments:params});
    if(expected==='unknown') return assert.equal(response.error.code,-32602);
    const {isError,content}=response.result;
    const text=content[0].text;
    assert.doesNotMatch(text,/Report A|Message received|PRIVATE_VALUE/);
    if(expected==='error') return assert.equal(isError,true);
    assert.ok(!isError,text);
    const result=JSON.parse(text);
    assert.equal(result.status,expected);
    return result;
  };
}

test('standard stdio has no sender, operator verbs or caller-supplied authorization',async t=>{
  const call=await session(t,['bin/video2skill-mcp.mjs']);
  const action=await call('prepare_action',{actionId:'demo:reply'},'blocked');
  assert.equal(action.reason,'adapter_unavailable');
  assert.equal(action.requestId,undefined);
  for(const name of ['inspect','approve','revoke','approve_action','register_action']) {
    await call(name,{requestId:'PRIVATE_VALUE'},'unknown');
  }
  for(const key of ['confirmed','actor','destinationId','payload','adapter','sessionId','replyBound','simulation'])
    await call('prepare_action',{actionId:'a',[key]:'PRIVATE_VALUE'},'error');
  await call('validate_action',{requestId:'unknown'},'blocked');
  await call('consume_authorization',{requestId:'unknown'},'blocked');
});

test('demo stdio keeps tutorial approval private and consumes an already bound reply exactly once',async t=>{
  const call=await session(t,['bin/video2skill.mjs','mcp','--demo-actions']);
  const report=await call('prepare_action',{actionId:'demo:report'},'pending');
  assert.ok(report.simulation);
  const pending={requestId:report.requestId};
  await call('validate_action',pending,'pending');
  await call('consume_authorization',{...pending,confirmed:true},'error');
  await call('consume_authorization',pending,'blocked');
  const reply=await call('prepare_action',{actionId:'demo:reply'},'ready');
  assert.ok(reply.simulation);
  const input={requestId:reply.requestId};
  await call('validate_action',input,'ready');
  await call('consume_authorization',{...input,replyTo:'PRIVATE_VALUE'},'error');
  await call('consume_authorization',input,'consumed');
  await call('consume_authorization',input,'blocked');
  await call('prepare_action',{actionId:'demo:reply'},'blocked');
});

test('a separate trusted host can wire its own tools to the same stdio boundary',async t=>{
  const script=[
    "import {serveMcp,createActionSimulator} from './src/index.mjs';",
    "const {runtime}=createActionSimulator();",
    "await serveMcp({actionTools:runtime.tools});"
  ].join('\n');
  const call=await session(t,['--input-type=module','-e',script]);
  const prepared=await call('prepare_action',{actionId:'demo:report'},'pending');
  await call('consume_authorization',{requestId:prepared.requestId},'blocked');
  await call('approve',{requestId:prepared.requestId},'unknown');
});
